use crate::{
    forms::{Controls, Drafts, Part, Path},
    interactions::{validate_group, Pager, Transfers},
    json, Fault, Model, Value,
};
use std::collections::HashSet;

pub(crate) enum Invocation {
    Complete,
    Effect(Value),
    Write(crate::resource::Mutation),
}

#[derive(Clone)]
pub(crate) struct Command {
    pub name: String,
    pub args: Vec<Value>,
    append: bool,
}

impl Command {
    pub fn read(action: &Value, append: bool) -> Result<Option<Self>, Fault> {
        if action.is_null() {
            return Ok(None);
        }
        let name = action["action"]
            .as_str()
            .ok_or_else(|| Fault::new("invalid-action", "Expected a handler name."))?
            .to_owned();
        let args = match action.get("args") {
            None => vec![],
            Some(Value::Array(values)) => values.clone(),
            _ => return Err(Fault::new("invalid-action", "Expected an argument list.")),
        };
        let append = action["payload"].as_bool().unwrap_or(append);
        Ok(Some(Self { name, args, append }))
    }

    pub fn run<M: Model>(
        &self,
        model: &mut M,
        value: Option<&Value>,
    ) -> Result<Option<Value>, Fault> {
        match self.invoke(model, value, false)? {
            Invocation::Complete => Ok(None),
            Invocation::Effect(effect) => Ok(Some(effect)),
            Invocation::Write(_) => Err(Fault::new("async-event", self.name.clone())),
        }
    }

    pub fn launch<M: Model>(
        &self,
        model: &mut M,
        value: Option<&Value>,
    ) -> Result<Invocation, Fault> {
        self.invoke(model, value, true)
    }

    fn invoke<M: Model>(
        &self,
        model: &mut M,
        value: Option<&Value>,
        allow_write: bool,
    ) -> Result<Invocation, Fault> {
        let mut args = self.args.clone();
        if self.append {
            args.push(
                value
                    .ok_or_else(|| Fault::new("missing-payload", self.name.clone()))?
                    .clone(),
            );
        }
        match self.name.as_str() {
            "nav.push" | "nav.back" | "system.open" | "screen.refresh" | "server.post" => {
                Ok(Invocation::Effect(json!({"action":self.name,"args":args})))
            }
            n if n.starts_with("form.") => Err(Fault::new(
                "form-context",
                "A form command needs an active control.",
            )),
            _ if allow_write => Ok(model
                .launch(&self.name, &args)?
                .map_or(Invocation::Complete, Invocation::Write)),
            _ => {
                model.call(&self.name, &args)?;
                Ok(Invocation::Complete)
            }
        }
    }
}

#[derive(Clone)]
pub(crate) struct Event {
    pub command: Command,
    pub disabled: bool,
    pub owner: Option<usize>,
}

#[derive(Clone, Default)]
pub(crate) struct Frame {
    pub view: Value,
    pub reads: crate::resource::Reads,
    pub events: Vec<Event>,
    pub controls: Controls,
    pub transfers: Transfers,
    pub pagers: Vec<Pager>,
}

// Conditionals and loops can change the row set after the source was
// checked. Validate the expanded table while the candidate is reversible.
fn validate_table(node: &Value) -> Result<(), Fault> {
    fn children(node: &Value) -> Result<&[Value], Fault> {
        match node.get("children").or_else(|| node.get("content")) {
            Some(Value::Array(nodes)) => Ok(nodes),
            None => Ok(&[]),
            _ => Err(Fault::new(
                "invalid-child",
                "Expected a list of table children.",
            )),
        }
    }

    let mut width = None;
    for (index, row) in children(node)?.iter().enumerate() {
        if row["tag"] != "entry" && !(index == 0 && row["tag"] == "headers") {
            return Err(Fault::new(
                "invalid-child",
                "A table accepts optional headers first, then entry rows.",
            ));
        }
        let cells = children(row)?;
        if cells.iter().any(|cell| cell["tag"] != "item") {
            return Err(Fault::new(
                "invalid-child",
                "Table rows accept only item cells.",
            ));
        }
        let expected = *width.get_or_insert(cells.len());
        if cells.len() != expected {
            return Err(Fault::new(
                "cell-count",
                format!(
                    "Table row {} has the wrong cell count. Expected {expected}, found {}.",
                    index + 1,
                    cells.len()
                ),
            ));
        }
    }
    Ok(())
}

impl Frame {
    pub fn signed_out() -> Self {
        Self {
            view: json!({"jotl":"0.6", "children":[{"tag":"text", "content":["Sign in to continue."]}]}),
            ..Self::default()
        }
    }

    pub fn build<M: Model>(
        model: &mut M,
        prior: &Drafts,
        mut reads: crate::resource::Reads,
    ) -> Result<Self, Fault> {
        let mut view = loop {
            model.validate()?;
            reads.begin();
            let candidate = model.render_frame(&mut reads)?;
            reads.finish(M::REQUIRES_SESSION)?;
            let displaced = reads.displaced();
            if displaced.is_empty() {
                break candidate;
            }
            // Each pass retires at least one pending continuation. Rendering
            // cannot start a write, so this loop is bounded by the prior frame.
            for old in displaced {
                if let crate::resource::Continuation::Resume { name, locals } = old {
                    model.resume(name, &locals, crate::resource::WriteReply::Superseded)?;
                }
            }
        };
        // A completed local action drains its intent before building the
        // frame. Never retain one from rendering, a continuation or a host
        // update for a later event to consume.
        if !model.take_wire().is_empty() {
            return Err(Fault::new(
                "invalid-wire-intent",
                "Only a completed local action can issue a JotWire intent.",
            ));
        }
        if view["jotl"] != "0.6" {
            return Err(Fault::new("unsupported-version", "Expected IR 0.6."));
        }
        if let Some(theme) = view["meta"].get("theme") {
            if !matches!(
                theme.as_str(),
                Some("luma" | "ocean" | "juniper" | "sunset" | "iris" | "graphite")
            ) {
                return Err(Fault::new("invalid-theme", "Unknown screen theme."));
            }
        }
        let mut frame = Self {
            reads,
            ..Self::default()
        };
        let children = view
            .get_mut("children")
            .and_then(Value::as_array_mut)
            .ok_or_else(|| Fault::new("invalid-view", "Missing children."))?;
        frame.siblings(
            children,
            false,
            None,
            &mut vec![],
            prior,
            &mut HashSet::new(),
        )?;
        frame.controls.finish(prior)?;
        frame.view = view;
        Ok(frame)
    }

    /// Apply a validation result to an existing control, keeping all event handles intact.
    pub fn feedback(&mut self, field: usize, issue: Option<Fault>) {
        fn visit(node: &mut Value, id: usize, issue: &Option<Fault>) -> bool {
            if node["field"].as_u64() == Some(id as u64) {
                if let Some(e) = issue {
                    node["error"] = json!(e);
                } else if let Some(object) = node.as_object_mut() {
                    object.remove("error");
                }
                return true;
            }
            for key in ["children", "content"] {
                if let Some(items) = node.get_mut(key).and_then(Value::as_array_mut) {
                    if items.iter_mut().any(|n| visit(n, id, issue)) {
                        return true;
                    }
                }
            }
            false
        }
        visit(&mut self.view, field, &issue);
    }

    fn siblings(
        &mut self,
        nodes: &mut [Value],
        disabled: bool,
        form: Option<usize>,
        path: &mut Path,
        prior: &Drafts,
        ids: &mut HashSet<String>,
    ) -> Result<(), Fault> {
        let mut keys = HashSet::new();
        let mut numeric = None;
        for (index, n) in nodes.iter_mut().enumerate() {
            if n.is_string() {
                continue;
            }
            let slot = n
                .as_object_mut()
                .and_then(|o| o.remove("_slot"))
                .and_then(|s| s.as_u64());
            let component =
                n.as_object_mut().and_then(|o| o.remove("_scope")) == Some(Value::Bool(true));
            let tag = n["tag"]
                .as_str()
                .ok_or_else(|| Fault::new("invalid-node", "Expected a tag."))?;
            let attrs = &n["attrs"];
            let blocked = disabled || attrs["disabled"] == true;
            // Each component instance and each keyed row owns a fresh id scope.
            // A plain layout container or inline child inherits its parent's set.
            let mut local = HashSet::new();
            let scope = if component || attrs.get("key").is_some() {
                &mut local
            } else {
                &mut *ids
            };
            let id = attrs.get("id");
            if let Some(value) = id {
                let name = value
                    .as_str()
                    .filter(|s| !s.trim().is_empty())
                    .ok_or_else(|| Fault::new("invalid-id", value.clone()))?;
                if !scope.insert(name.to_owned()) {
                    return Err(Fault::new("duplicate-id", name));
                }
            }
            let part = if let Some(key) = attrs.get("key") {
                let int = key
                    .as_i64()
                    .is_some_and(|v| v.unsigned_abs() <= 9_007_199_254_740_991);
                if !int && !key.as_str().is_some_and(|s| !s.is_empty()) {
                    return Err(Fault::new("invalid-key", key.clone()));
                }
                if *numeric.get_or_insert(int) != int {
                    return Err(Fault::new("mixed-keys", key.clone()));
                }
                if !keys.insert(key.clone()) {
                    return Err(Fault::new("duplicate-key", key.clone()));
                }
                Part::Key(key.clone())
            } else if let Some(id) = id.and_then(Value::as_str).filter(|_| !component) {
                Part::Id(id.to_owned())
            } else {
                slot.map(Part::Slot).unwrap_or(Part::Index(index))
            };
            path.push(part);
            let current = match tag {
                "table" => {
                    validate_table(n)?;
                    form
                }
                "progress" => {
                    let valid_range = matches!(
                        (attrs["value"].as_f64(), attrs["max"].as_f64()),
                        (Some(value), Some(max)) if max > 0.0 && value >= 0.0 && value <= max
                    );
                    if !valid_range {
                        return Err(Fault::new(
                            "invalid-progress",
                            "Use 0 <= value <= max and a positive max.",
                        ));
                    }
                    if !n["aria"]["label"]
                        .as_str()
                        .is_some_and(|s| !s.trim().is_empty())
                    {
                        return Err(Fault::new(
                            "missing-label",
                            "Describe the progress indicator.",
                        ));
                    }
                    form
                }
                "form" if form.is_some() => {
                    return Err(Fault::new("nested-form", "Forms cannot be nested."))
                }
                "form" => Some(self.controls.begin(n, path, blocked)?),
                "field" => {
                    self.controls.add_field(n, path, form, blocked, prior)?;
                    form
                }
                _ => form,
            };
            if n["tag"] == "pagination" {
                let pager = Pager::read(n, blocked)?;
                n["pager"] = json!(self.pagers.len());
                self.pagers.push(pager);
            }
            if n["tag"] == "toast" {
                if let Some(dismiss) = n.get_mut("on").and_then(|on| on.get_mut("dismiss")) {
                    let command = Command::read(dismiss, false)?
                        .ok_or_else(|| Fault::new("invalid-action", "Missing dismiss action."))?;
                    dismiss["event"] = json!(self.events.len());
                    self.events.push(Event {
                        command,
                        disabled: blocked,
                        owner: current,
                    });
                }
            }
            validate_group(n)?;
            self.transfers.register(n, blocked)?;
            if let Some(press) = n.get_mut("on").and_then(|on| on.get_mut("press")) {
                let command = Command::read(press, false)?
                    .ok_or_else(|| Fault::new("invalid-action", "Missing press action."))?;
                if command.name.starts_with("form.") && current.is_none() {
                    return Err(Fault::new("form-context", "Missing enclosing form."));
                }
                press["event"] = json!(self.events.len());
                self.events.push(Event {
                    command,
                    disabled: blocked,
                    owner: current,
                });
            }
            for key in ["children", "content"] {
                if let Some(items) = n.get_mut(key).and_then(Value::as_array_mut) {
                    self.siblings(items, blocked, current, path, prior, scope)?;
                }
            }
            path.pop();
        }
        Ok(())
    }
}
