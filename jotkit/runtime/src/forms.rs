//! Form-local drafts and field participation. Drafts are never part of a model snapshot.
use crate::{
    frame::Command,
    json,
    validation::{Rules, Timing},
    Fault, Model, Value,
};
use std::collections::HashMap;
use std::sync::Arc;

/// Keys survive a reorder. A static slot distinguishes branches that render in the same position.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(crate) enum Part {
    Key(Value),
    Id(String),
    Slot(u64),
    Index(usize),
    Name(String),
    Kind(String),
}
pub(crate) type Path = Vec<Part>;

struct Name {
    raw: String,
    group: bool,
}

fn split_name(text: &str) -> Result<Name, Fault> {
    let raw = text.strip_suffix("[]").unwrap_or(text);
    if raw.trim().is_empty() || raw.trim() != raw || raw.contains(['[', ']']) {
        return Err(Fault::new("invalid-field-name", text));
    }
    Ok(Name {
        raw: raw.to_owned(),
        group: raw.len() != text.len(),
    })
}

#[derive(Clone)]
pub(crate) struct Form {
    path: Path,
    disabled: bool,
    timing: Timing,
    pub submit: Option<Command>,
    pub cancel: Option<Command>,
    collections: Vec<String>,
    names: HashMap<String, bool>,
}

impl Form {
    fn declare(&mut self, name: &Name) -> Result<(), Fault> {
        let prior = self.names.insert(name.raw.clone(), name.group);
        if prior.is_some_and(|group| !group || !name.group) {
            return Err(Fault::new("duplicate-field", name.raw.clone()));
        }
        Ok(())
    }
}

#[derive(Clone)]
pub(crate) struct Field {
    identity: Path,
    owner: Option<usize>,
    name: Option<Arc<Name>>,
    rules: Arc<Rules>,
    binding: Option<String>,
    disabled: bool,
    readonly: bool,
    persist: bool,
    initial: Value,
    value: Value,
    dirty: bool,
    pending_change: bool,
    error: Option<Fault>,
    on: Value,
}

#[derive(Clone, Copy)]
pub(crate) enum Input {
    Edit,
    Blur,
    Focus,
}

impl Field {
    /// Widget focus changes can arrive together with a keystroke at another editor.
    /// Feedback without a callback cannot change the model or invalidate any handles.
    pub fn feedback_only(&self, input: Input) -> bool {
        match input {
            Input::Edit => false,
            Input::Focus => self.on["focus"].is_null(),
            Input::Blur => {
                self.on["blur"].is_null() && (!self.pending_change || self.on["change"].is_null())
            }
        }
    }

    pub fn issue(&self) -> Option<Fault> {
        self.error.clone()
    }

    /// Adopt browser drafts without replaying input/change actions or validation.
    /// Ordinary user edits after attachment go through interact().
    pub fn adopt<M: Model>(&mut self, model: &mut M, value: Value) -> Result<(), Fault> {
        if self.disabled || self.readonly {
            return Err(Fault::new("locked-field", "This field cannot be edited."));
        }
        self.rules.check_type(&value)?;
        if let Some(name) = self.binding.as_deref() {
            model.bind(name, value.clone())?;
        }
        self.dirty = true;
        self.value = value;
        Ok(())
    }

    pub fn interact<M: Model>(
        &mut self,
        model: &mut M,
        kind: Input,
        value: Value,
    ) -> Result<Option<Value>, Fault> {
        if self.disabled || (matches!(kind, Input::Edit) && self.readonly) {
            return Err(Fault::new("locked-field", "This field cannot be edited."));
        }
        let mut effect = None;
        let mut emit = |name: &str, model: &mut M, value: &Value| -> Result<(), Fault> {
            if let Some(command) = Command::read(&self.on[name], false)? {
                let next = command.run(model, Some(value))?;
                if next.is_some() {
                    if effect.is_some() {
                        return Err(Fault::new("multiple-effects", name.to_owned()));
                    }
                    effect = next;
                }
            }
            Ok(())
        };
        let validate = match kind {
            Input::Edit => {
                self.rules.check_type(&value)?;
                if let Some(name) = self.binding.as_deref() {
                    model.bind(name, value.clone())?;
                }
                self.dirty = true;
                self.value = value;
                emit("input", model, &self.value)?;
                if matches!(
                    self.rules.kind.as_str(),
                    "checkbox" | "radio" | "select" | "date"
                ) {
                    emit("change", model, &self.value)?;
                } else {
                    self.pending_change = true;
                }
                self.rules.timing == Timing::Input
                    || (self.rules.timing == Timing::Adaptive && self.error.is_some())
            }
            Input::Blur => {
                if self.pending_change {
                    self.pending_change = false;
                    emit("change", model, &self.value)?;
                }
                emit("blur", model, &self.value)?;
                self.rules.timing == Timing::Blur
                    || (self.rules.timing == Timing::Adaptive && self.dirty)
            }
            Input::Focus => {
                emit("focus", model, &self.value)?;
                false
            }
        };
        if validate {
            self.error = self.rules.check(&self.value, model).err();
        }
        Ok(effect)
    }
}

#[derive(Default, Clone)]
pub(crate) struct Drafts {
    // The visible prefix is ordered by the current frame. Hidden retained values follow it.
    fields: Vec<Field>,
    visible: usize,
    by_identity: HashMap<Path, usize>,
    owners: HashMap<Path, usize>,
}

impl Drafts {
    fn add(&mut self, field: Field) -> Result<(), Fault> {
        if self
            .by_identity
            .insert(field.identity.clone(), self.fields.len())
            .is_some()
        {
            return Err(Fault::new(
                "duplicate-field",
                "Two editors have the same identity.",
            ));
        }
        self.fields.push(field);
        Ok(())
    }

    pub fn editor(&mut self, id: usize) -> Result<&mut Field, Fault> {
        self.fields
            .get_mut(..self.visible)
            .and_then(|fields| fields.get_mut(id))
            .ok_or_else(|| Fault::new("unknown-field", id))
    }

    pub fn reset<M: Model>(&mut self, model: &mut M, form: usize) -> Result<(), Fault> {
        for field in self.fields.iter_mut().filter(|f| f.owner == Some(form)) {
            if let Some(name) = field.binding.as_deref() {
                model.bind(name, field.initial.clone())?;
            }
            self.by_identity.remove(&field.identity);
            // A reset releases hidden names. Mounted fields are initialized from the next view.
            field.persist = false;
        }
        Ok(())
    }

    pub fn submit<M: Model>(&mut self, model: &M, index: usize, form: &Form) -> Submission {
        let mut payload = json!({});
        for group in &form.collections {
            payload[group] = json!([]);
        }
        let mut errors = vec![];
        let mut focus = None;
        for (id, field) in self.fields.iter_mut().enumerate() {
            if field.disabled || field.owner != Some(index) {
                continue;
            }
            // The name controls payload membership. A bound editor without a
            // name still has to pass every constraint before the action runs.
            field.error = field.rules.check(&field.value, model).err();
            if let Some(error) = &field.error {
                let active = id < self.visible;
                if focus.is_none() && active && !field.readonly {
                    focus = Some(id);
                }
                let key = field.name.as_ref().map(|name| name.raw.as_str());
                errors.push(json!({"name":key,"field":active.then_some(id),"error":error}));
            }
            let Some(name) = &field.name else { continue };
            if name.group {
                if payload[&name.raw].is_null() {
                    payload[&name.raw] = json!([]);
                }
                if let Some(items) = payload[&name.raw].as_array_mut() {
                    items.push(field.value.clone());
                }
            } else {
                payload[&name.raw] = field.value.clone();
            }
        }
        if errors.is_empty() {
            Submission::Valid(payload)
        } else {
            Submission::Invalid { errors, focus }
        }
    }
}

pub(crate) enum Submission {
    Valid(Value),
    Invalid {
        errors: Vec<Value>,
        focus: Option<usize>,
    },
}

#[derive(Clone, Default)]
pub(crate) struct Controls {
    pub drafts: Drafts,
    forms: Vec<Form>,
}

impl Controls {
    pub fn form(&self, id: usize) -> Result<&Form, Fault> {
        let form = self
            .forms
            .get(id)
            .ok_or_else(|| Fault::new("unknown-form", id))?;
        if form.disabled {
            return Err(Fault::new("disabled", id));
        }
        Ok(form)
    }

    pub fn begin(&mut self, node: &mut Value, path: &Path, disabled: bool) -> Result<usize, Fault> {
        let index = self.forms.len();
        if self.drafts.owners.insert(path.clone(), index).is_some() {
            return Err(Fault::new(
                "duplicate-form",
                "Two forms have the same identity.",
            ));
        }
        let attrs = &node["attrs"];
        let mut form = Form {
            path: path.clone(),
            disabled,
            timing: Timing::read(&attrs["validateOn"], Timing::Adaptive)?,
            submit: Command::read(&node["on"]["submit"], true)?,
            cancel: Command::read(&node["on"]["cancel"], false)?,
            collections: vec![],
            names: HashMap::new(),
        };
        if let Some(groups) = attrs.get("collections") {
            for value in groups
                .as_array()
                .ok_or_else(|| Fault::new("invalid-collections", "Expected an array."))?
            {
                let text = value
                    .as_str()
                    .ok_or_else(|| Fault::new("invalid-field-name", value.clone()))?;
                let name = split_name(&format!("{text}[]"))?;
                form.declare(&name)?;
                if !form.collections.contains(&name.raw) {
                    form.collections.push(name.raw);
                }
            }
        }
        self.forms.push(form);
        node["form"] = json!(index);
        Ok(index)
    }

    pub fn add_field(
        &mut self,
        node: &mut Value,
        path: &Path,
        owner: Option<usize>,
        disabled: bool,
        prior: &Drafts,
    ) -> Result<(), Fault> {
        let attrs = &node["attrs"];
        let name = attrs
            .get("name")
            .map(|v| {
                split_name(
                    v.as_str()
                        .ok_or_else(|| Fault::new("invalid-field-name", v.clone()))?,
                )
            })
            .transpose()?;
        let persist = attrs["persist"] == true;
        if persist && (owner.is_none() || name.is_none()) {
            return Err(Fault::new(
                "form-context",
                "Only named fields inside a form may persist.",
            ));
        }
        let mut identity = path.clone();
        let mut timing = Timing::Adaptive;
        if let Some(i) = owner {
            let form = &mut self.forms[i];
            timing = form.timing;
            if let Some(n) = &name {
                form.declare(n)?;
                if persist && !n.group {
                    identity = form.path.clone();
                }
            }
        }
        let rules = Arc::new(Rules::read(attrs, timing)?);
        if let Some(n) = &name {
            identity.push(Part::Name(n.raw.clone()));
        }
        identity.push(Part::Kind(rules.kind.clone()));
        let binding = attrs["bind"].as_str().map(str::to_owned);
        let value = rules.initial()?;
        let mut field = Field {
            identity,
            owner,
            name: name.map(Arc::new),
            rules,
            binding,
            disabled,
            readonly: attrs["readonly"] == true,
            persist,
            initial: value.clone(),
            value,
            dirty: false,
            pending_change: false,
            error: None,
            on: node["on"].clone(),
        };
        if let Some(index) = prior.by_identity.get(&field.identity) {
            let old = &prior.fields[*index];
            if old.binding == field.binding {
                field.initial = old.initial.clone();
                if field.binding.is_none() {
                    field.value = old.value.clone();
                    field.rules.check_type(&field.value)?;
                }
                field.dirty = old.dirty;
                field.pending_change = old.pending_change && !disabled;
                if !disabled {
                    field.error = old.error.clone();
                }
            }
        }
        node["field"] = json!(self.drafts.fields.len());
        node["attrs"]["value"] = field.value.clone();
        if let Some(error) = &field.error {
            node["error"] = json!(error);
        }
        if let Some(i) = owner {
            let timing = &node["attrs"]["validateOn"];
            if timing.is_null() {
                let inherited = self.forms[i].timing;
                if inherited != Timing::Adaptive {
                    node["attrs"]["validateOn"] = json!(match inherited {
                        Timing::Input => "input",
                        Timing::Blur => "blur",
                        _ => "submit",
                    });
                }
            }
        }
        self.drafts.add(field)
    }

    pub fn finish(&mut self, prior: &Drafts) -> Result<(), Fault> {
        self.drafts.visible = self.drafts.fields.len();
        if prior.owners.is_empty() || self.drafts.owners.is_empty() {
            return Ok(());
        }
        let ids: HashMap<usize, usize> = prior
            .owners
            .iter()
            .filter_map(|(key, old)| self.drafts.owners.get(key).map(|new| (*old, *new)))
            .collect();
        for field in &prior.fields {
            if !field.persist
                || field.disabled
                || self.drafts.by_identity.contains_key(&field.identity)
            {
                continue;
            }
            let Some(id) = field.owner.and_then(|i| ids.get(&i).copied()) else {
                continue;
            };
            let form = &mut self.forms[id];
            if let Some(name) = &field.name {
                if !name.group && form.names.get(&name.raw) == Some(&false) {
                    continue;
                }
                form.declare(name)?;
            }
            let mut saved = field.clone();
            saved.owner = Some(id);
            saved.pending_change = false;
            self.drafts.add(saved)?;
        }
        Ok(())
    }
}
