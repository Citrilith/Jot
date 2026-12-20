//! Small interpreter for **checked**, single-file playground programs. The published
//! document IR remains data-only. An ordinary app still compiles directly to Rust.
mod eval;
mod methods;
mod render;
mod snapshot;
mod wasm;

use jotkit::{Fault, Model, Session};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::{collections::BTreeMap, rc::Rc};

type State = Map<String, Value>;

#[derive(Default, Clone)]
struct Program {
    items: BTreeMap<String, Value>,
    document: Value,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(transparent)]
struct Example {
    state: State,
    #[serde(skip)]
    program: Rc<Program>,
}

enum Flow {
    Return(Value),
    Fault(Fault),
}

impl From<Fault> for Flow {
    fn from(error: Fault) -> Self {
        Self::Fault(error)
    }
}

impl Flow {
    fn fault(self) -> Fault {
        match self {
            Flow::Return(_) => Fault::new("invalid-return", "Return outside a function."),
            Flow::Fault(fault) => fault,
        }
    }
}

type Eval<T = Value> = Result<T, Flow>;

fn invalid() -> Flow {
    Fault::new(
        "preview-program",
        "This expression needs a local Jot build.",
    )
    .into()
}

fn limit() -> Flow {
    Fault::new(
        "preview-limit",
        "This example exceeded the playground limit. Simplify it or build it locally.",
    )
    .into()
}

fn string(v: &Value) -> Eval<&str> {
    v.as_str().ok_or_else(invalid)
}
fn array(v: &Value) -> Eval<&[Value]> {
    v.as_array().map(Vec::as_slice).ok_or_else(invalid)
}
fn boolean(v: &Value) -> Eval<bool> {
    v.as_bool().ok_or_else(invalid)
}
fn int(v: &Value) -> Eval<i32> {
    v.as_i64()
        .and_then(|x| x.try_into().ok())
        .ok_or_else(invalid)
}
fn kind(v: &Value) -> Eval<&str> {
    string(&v["kind"])
}
fn name(v: &Value) -> Eval<&str> {
    string(&v["name"])
}

/// Limits also apply to data produced by the program, including values copied
/// by collection methods and recursive expressions that do not produce a view.
const MAX_INPUT: usize = 1_048_576;
const MAX_LIST: usize = 1024;
const MAX_STRING: usize = 65_536;
const MAX_DEPTH: u32 = 64;

struct Vm<'a> {
    program: &'a Program,
    state: &'a mut State,
    locals: Vec<(String, Value)>,
    start: usize,
    steps: usize,
    bytes: usize,
    depth: u32,
    nodes: usize,
}

impl<'a> Vm<'a> {
    fn new(program: &'a Program, state: &'a mut State) -> Self {
        Self {
            program,
            state,
            locals: vec![],
            start: 0,
            steps: 50_000,
            bytes: 4_194_304,
            depth: 0,
            nodes: 0,
        }
    }
    fn spend(&mut self, cost: usize) -> Eval<()> {
        self.bytes = self.bytes.checked_sub(cost).ok_or_else(limit)?;
        Ok(())
    }
    fn track(&mut self, v: &Value) -> Eval<()> {
        self.spend(24)?;
        match v {
            Value::String(text) if text.len() <= MAX_STRING => self.spend(text.len())?,
            Value::String(_) => return Err(limit()),
            Value::Array(xs) if xs.len() > MAX_LIST => return Err(limit()),
            Value::Array(xs) => {
                for x in xs {
                    self.track(x)?;
                }
            }
            Value::Object(obj) => {
                for (key, x) in obj {
                    self.spend(key.len() + 24)?;
                    self.track(x)?;
                }
            }
            _ => (),
        }
        Ok(())
    }
    fn descend<T>(&mut self, f: impl FnOnce(&mut Self) -> Eval<T>) -> Eval<T> {
        self.steps = self.steps.checked_sub(1).ok_or_else(limit)?;
        if self.depth >= MAX_DEPTH {
            return Err(limit());
        }
        self.depth += 1;
        let result = f(self);
        self.depth -= 1;
        result
    }
    fn scope<T>(&mut self, isolated: bool, f: impl FnOnce(&mut Self) -> Eval<T>) -> Eval<T> {
        let size = self.locals.len();
        let saved = self.start;
        if isolated {
            self.start = size;
        }
        let result = f(self);
        self.start = saved;
        self.locals.truncate(size);
        result
    }
    fn local(&mut self, id: &str, v: Value) {
        self.locals.push((id.to_owned(), v))
    }
}

impl Example {
    fn new(mut plan: Value) -> Eval<Self> {
        if plan["format"] != 1 {
            return Err(invalid());
        }
        let mut program = Program {
            document: plan["document"].take(),
            ..Program::default()
        };
        let mut init = vec![];
        for item in array(&plan["declarations"])? {
            let id = name(item)?.to_owned();
            if kind(item)? == "state" {
                init.push(id.clone());
            }
            if kind(item)? != "record" {
                program.items.insert(id, item.clone());
            }
        }
        let mut state = State::new();
        let mut vm = Vm::new(&program, &mut state);
        for id in init {
            let value = vm.eval(&program.items[&id]["value"])?;
            vm.state.insert(id, value);
        }
        Ok(Self {
            state,
            program: Rc::new(program),
        })
    }
    fn invoke(&mut self, id: &str, args: &[Value], expected: &str) -> Result<(), Fault> {
        let def = self
            .program
            .items
            .get(id)
            .filter(|d| d["kind"] == expected)
            .ok_or_else(|| Fault::unknown(id))?;
        let result = Vm::new(&self.program, &mut self.state)
            .call(def, args)
            .map_err(Flow::fault)?;
        match result.get("$err") {
            Some(detail) => Err(if expected == "action" {
                Fault::application(detail)
            } else {
                Fault::new("custom", detail.clone())
            }),
            None => Ok(()),
        }
    }
}

impl Model for Example {
    const SCHEMA: &'static str = "jot-play-1";
    fn retain(&mut self, previous: &Self, _: jotkit::Mount) {
        // Only the data is deserialized. Keep the currently loaded code.
        self.program = previous.program.clone();
    }
    fn render(&self) -> Result<Value, Fault> {
        Vm::new(&self.program, &mut self.state.clone())
            .document()
            .map_err(Flow::fault)
    }
    fn call(&mut self, id: &str, args: &[Value]) -> Result<(), Fault> {
        self.invoke(id, args, "action")
    }
    fn validate_field(&self, id: &str, value: Value) -> Result<(), Fault> {
        let mut current = self.clone();
        if let Some((function, input)) = id.split_once('@') {
            // Read the dependency at validation time, after the incoming
            // edit. No context value is serialized into a browser frame.
            let context = Vm::new(&current.program, &mut current.state)
                .eval(&json!({"kind":"name","name":input,"sigil":"&"}))
                .map_err(Flow::fault)?;
            return current.invoke(function, &[value, context], "fn");
        }
        current.invoke(id, &[value], "fn")
    }
    fn bind(&mut self, id: &str, value: Value) -> Result<(), Fault> {
        let slot = self.state.get_mut(id).ok_or_else(|| Fault::unknown(id))?;
        let valid = match (&*slot, &value) {
            (Value::String(_), Value::String(s)) => s.len() <= MAX_STRING,
            (Value::Bool(_), Value::Bool(_)) => true,
            (Value::Number(n), Value::Number(_)) if n.is_i64() => int(&value).is_ok(),
            (Value::Number(_), Value::Number(_)) | (Value::Null, _) => true,
            (_, Value::Null) => self.program.items[id]["type"]["name"] == "Option",
            _ => false,
        };
        if !valid {
            return Err(Fault::new(
                "type-mismatch",
                "The input does not match this state.",
            ));
        }
        *slot = value;
        Ok(())
    }
}

/// Compare the executable structure with the presentation fields removed.
/// Only checked static decorations may vary. Never drop record fields from expressions.
fn without_styles(mut document: Value) -> Value {
    fn decoration(value: &Value) -> bool {
        match value {
            Value::String(_) | Value::Number(_) => true,
            Value::Array(list) => list.iter().all(decoration),
            Value::Object(fields) => fields
                .iter()
                .all(|(k, v)| !k.starts_with('$') && decoration(v)),
            _ => false,
        }
    }
    fn visit(item: &mut Value) {
        if let Some(list) = item.as_array_mut() {
            for node in list {
                visit(node);
            }
        } else if let Some(node) = item.as_object_mut() {
            if node.contains_key("_slot") && node.contains_key("tag") {
                if node.get("parts").is_some_and(decoration) {
                    node.remove("parts");
                }
                // Only interchangeable host layouts can change in place. A
                // different node kind, binding, action or dynamic expression
                // still goes through a full load. Frame validates the result.
                let group = matches!(
                    node["tag"].as_str(),
                    Some("tabs" | "accordion" | "pagination" | "carousel")
                );
                if group && node.get("variant").is_some_and(Value::is_string) {
                    node.remove("variant");
                }
                let drawer = node["tag"] == "drawer";
                let pager = node["tag"] == "pagination";
                let carousel = node["tag"] == "carousel";
                for field in ["attrs", "responsive"] {
                    if let Some(attrs) = node.get_mut(field).and_then(Value::as_object_mut) {
                        if field == "attrs" && carousel {
                            if attrs.get("fullscreen").is_some_and(Value::is_boolean) {
                                attrs.remove("fullscreen");
                            }
                            if attrs.get("viewer").is_some_and(Value::is_string) {
                                attrs.remove("viewer");
                            }
                        }
                        if field == "attrs" && drawer {
                            for key in ["edge", "presentation", "width", "cancel"] {
                                if attrs
                                    .get(key)
                                    .is_some_and(|v| v.is_string() || v.is_number())
                                {
                                    attrs.remove(key);
                                }
                            }
                            if attrs.get("keepOpen").is_some_and(Value::is_boolean) {
                                attrs.remove("keepOpen");
                            }
                        }
                        if field == "attrs"
                            && pager
                            && attrs.get("window").is_some_and(Value::is_number)
                        {
                            attrs.remove("window");
                        }
                        for key in [
                            "bg",
                            "color",
                            "borderColor",
                            "fontSize",
                            "fontWeight",
                            "radius",
                            "pad",
                            "gap",
                        ] {
                            if attrs.get(key).is_some_and(decoration) {
                                attrs.remove(key);
                            }
                        }
                        if attrs.is_empty() {
                            node.remove(field);
                        }
                    }
                }
            }
            for key in ["children", "content", "$if"] {
                if let Some(children) = node.get_mut(key) {
                    visit(children);
                }
            }
        }
    }
    // A named palette is decoration. No other metadata, expressions or
    // executable content may change in a live restyle.
    if let Some(meta) = document.get_mut("meta").and_then(Value::as_object_mut) {
        if meta.get("theme").is_some_and(Value::is_string) {
            meta.remove("theme");
            if meta.is_empty() {
                document.as_object_mut().unwrap().remove("meta");
            }
        }
    }
    visit(&mut document);
    document
}

/// Each instance owns one example. Loading starts a fresh session. An editor may
/// refresh presentation alone without replaying initializers or replacing drafts.
#[derive(Default)]
pub struct Playground {
    session: Option<Session<Example>>,
    layout: Option<snapshot::Layout>,
}

impl Playground {
    // This command is local to the editor. It has no script, state or snapshot input.
    fn restyle(&mut self, mut message: Value) -> Result<Value, Fault> {
        let session = self
            .session
            .as_mut()
            .ok_or_else(|| Fault::new("no-example", "Load a checked example first."))?;
        let revision = message["revision"]
            .as_u64()
            .ok_or_else(|| Fault::new("bad-request", "Missing revision."))?;
        let document = message["document"].take();
        session.update(revision, |candidate| {
            if without_styles(document.clone())
                != without_styles(candidate.program.document.clone())
            {
                return Err(Fault::new(
                    "different-program",
                    "Only presentation can change in a style edit.",
                ));
            }
            Rc::make_mut(&mut candidate.program).document = document;
            Ok(())
        })
    }

    fn load(&mut self, mut program: Value) -> Result<Value, Fault> {
        let layout = snapshot::Layout::read(&mut program).map_err(Flow::fault)?;
        let mut session = Session::mount(Example::new(program).map_err(Flow::fault)?)?;
        let view = session.request(json!({"op":"view"}));
        self.session = Some(session);
        self.layout = layout;
        Ok(view)
    }

    fn dispatch(&mut self, message: Value) -> Result<Value, Fault> {
        let session = self
            .session
            .as_mut()
            .ok_or_else(|| Fault::new("no-example", "Load a checked example first."))?;
        if message["op"] == "restore" {
            self.layout
                .as_ref()
                .ok_or_else(|| {
                    Fault::new(
                        "incompatible-save",
                        "This preview has no checked state layout.",
                    )
                })?
                .check(&message["saved"])?;
        }
        let save = message["op"] == "save";
        let mut out = session.request(message);
        if save && out["ok"] == true {
            if let Some(layout) = &self.layout {
                layout.attach(&mut out["saved"])?;
            }
        }
        Ok(out)
    }

    pub fn request(&mut self, mut message: Value) -> Value {
        let result = match message["op"].as_str() {
            Some("restyle") => self.restyle(message),
            Some("load") => self.load(message["program"].take()),
            Some(
                "view" | "press" | "drop" | "page" | "edit" | "focus" | "blur" | "submit" | "save"
                | "restore",
            ) => self.dispatch(message),
            _ => Err(Fault::new(
                "unsupported",
                "Reload the example to start over.",
            )),
        };
        result.unwrap_or_else(|e| json!({"ok":false,"error":e}))
    }
}
