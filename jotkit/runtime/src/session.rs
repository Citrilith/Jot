use crate::{
    forms::{Drafts, Input, Submission},
    frame::{Frame, Invocation},
    json,
    resource::{Continuation, Mutation, WriteReply},
    wire::{valid_id, valid_resource},
    Fault, Model, Mount, Value, WireStatus,
};
use serde::Deserialize;
use std::sync::{Arc, Weak};

#[path = "group.rs"]
mod group;
pub use group::SessionGroup;

// Check the protocol envelope here. Only a trusted host knows the allowed
// resource, draft schema and queue policy for this particular application.
fn valid_wire(intent: &Value) -> bool {
    let Some(fields) = intent.as_object() else {
        return false;
    };
    if !intent["resource"].as_str().is_some_and(valid_resource) {
        return false;
    }
    match intent["action"].as_str() {
        Some("draft" | "enqueue") => fields.len() == 3 && valid_id(&intent["draft"]["id"]),
        Some("discard") => fields.len() == 3 && valid_id(&intent["id"]),
        Some("leave") => fields.len() == 2,
        _ => false,
    }
}

#[derive(Clone)]
struct Owner {
    id: Arc<()>,
    generation: u64,
}

/// A weak reference to a live authenticated owner. It conveys no credentials.
/// It expires on logout, replacement, reset or destruction of the root.
#[derive(Clone)]
pub struct SessionScope(Weak<()>);

impl SessionScope {
    pub fn is_active(&self) -> bool {
        self.0.strong_count() > 0
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BrowserDraft {
    field: usize,
    value: Value,
}

// Only an omitted props field means "leave inputs untouched". A supplied
// null, scalar or positional array must not commit a partial status update.
fn wire_props<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Value>, D::Error> {
    let props = Value::deserialize(d)?;
    if !props.is_object() {
        return Err(serde::de::Error::custom("Expected a props object."));
    }
    Ok(Some(props))
}

#[derive(Deserialize)]
// Empty struct variants enforce deny_unknown_fields even on payload-free operations.
#[serde(tag = "op", rename_all = "lowercase", deny_unknown_fields)]
enum Request {
    View {},
    Session {
        revision: u64,
        active: bool,
    },
    Props {
        revision: u64,
        values: Value,
    },
    #[serde(rename = "wireStatus")]
    WireStatus {
        revision: u64,
        generation: u64,
        resource: String,
        values: Value,
        #[serde(default, deserialize_with = "wire_props")]
        props: Option<Value>,
    },
    Press {
        revision: u64,
        event: usize,
    },
    Page {
        revision: u64,
        pager: usize,
        page: i32,
    },
    Drop {
        revision: u64,
        source: usize,
        target: usize,
    },
    Adopt {
        revision: u64,
        fields: Vec<BrowserDraft>,
    },
    Edit {
        revision: u64,
        field: usize,
        value: Value,
    },
    Blur {
        revision: u64,
        field: usize,
    },
    Focus {
        revision: u64,
        field: usize,
    },
    Submit {
        revision: u64,
        form: usize,
    },
    Resolve {
        request: String,
        value: Value,
    },
    Reject {
        request: String,
        error: Value,
    },
    Confirm {
        request: String,
        value: Value,
    },
    Decline {
        request: String,
        error: Value,
    },
    Uncertain {
        request: String,
    },
    Refresh {
        revision: u64,
        resource: String,
    },
    Save {},
    Restore {
        saved: Value,
    },
    Remount {},
    Reset {},
}

/// A failed action, invalid draft or incompatible save cannot replace the mounted frame.
pub struct Session<M> {
    model: M,
    frame: Frame,
    revision: u64,
    owner: Option<Owner>,
    can_adopt: bool,
}

/// A validated host transaction. The exclusive borrow keeps its revision current.
/// Prepare every participating screen before committing any of them. Dropping an
/// uncommitted transaction leaves that screen untouched.
#[must_use = "commit only after all participating screens pass validation"]
pub struct PreparedUpdate<'a, M> {
    session: &'a mut Session<M>,
    model: M,
    frame: Frame,
}

impl<M: Model> PreparedUpdate<'_, M> {
    pub fn commit(self) -> Value {
        self.session.publish(self.model, self.frame, None)
    }
}

impl<M: Model> Session<M> {
    pub fn new() -> Result<Self, Fault> {
        Self::mount(M::default())
    }

    /// Private roots stay unrendered until the host establishes a session.
    pub fn mount(mut model: M) -> Result<Self, Fault> {
        let frame = if M::REQUIRES_SESSION {
            Frame::signed_out()
        } else {
            Frame::build(&mut model, &Drafts::default(), Default::default())?
        };
        Ok(Self {
            model,
            frame,
            revision: 0,
            owner: None,
            can_adopt: !M::REQUIRES_SESSION,
        })
    }

    /// Apply a trusted host change to a working copy. The same frame validation and
    /// revision checks apply as for actions. No new command is added to the app protocol.
    pub fn update(
        &mut self,
        revision: u64,
        edit: impl FnOnce(&mut M) -> Result<(), Fault>,
    ) -> Result<Value, Fault> {
        Ok(self.prepare_update(revision, edit)?.commit())
    }

    /// Replace a screen's typed input record, preserving local state and drafts.
    /// Keep the revision captured by the caller, even for delayed host replies.
    pub fn replace_props(&mut self, revision: u64, values: Value) -> Result<Value, Fault> {
        // A prop-driven screen has no controls until its first inputs arrive.
        // Only that first complete frame can accept pre-hydration drafts.
        let first = revision == 0 && self.model.waiting_for_props();
        let frame = self.update(revision, |model| model.replace_props(values))?;
        self.can_adopt = first && !self.model.waiting_for_props();
        Ok(frame)
    }

    /// Prepare a trusted change without publishing a partial group of frames.
    /// Run effects only after all commits. Keep this borrow inside a synchronous batch.
    pub fn prepare_update(
        &mut self,
        revision: u64,
        edit: impl FnOnce(&mut M) -> Result<(), Fault>,
    ) -> Result<PreparedUpdate<'_, M>, Fault> {
        self.current(revision)?;
        self.require_owner()?;
        let mut next = self.model.clone();
        edit(&mut next)?;
        let frame = Frame::build(
            &mut next,
            &self.frame.controls.drafts,
            self.frame.reads.clone(),
        )?;
        Ok(PreparedUpdate {
            session: self,
            model: next,
            frame,
        })
    }

    /// Current frame generation for trusted hosts. Resource responses also need an
    /// independent operation token. A view revision alone cannot identify a request.
    pub fn revision(&self) -> u64 {
        self.revision
    }

    /// Capture this when starting owner-specific work. A screen remount keeps it live.
    pub fn session_scope(&self) -> Option<SessionScope> {
        self.owner
            .as_ref()
            .map(|owner| SessionScope(Arc::downgrade(&owner.id)))
    }

    /// Numeric generations can coincide between roots. Match the actual owner.
    pub fn owns_session(&self, scope: &SessionScope) -> bool {
        self.owner
            .as_ref()
            .is_some_and(|owner| scope.0.ptr_eq(&Arc::downgrade(&owner.id)))
    }

    pub fn request(&mut self, message: Value) -> Value {
        let result = serde_json::from_value(message)
            .map_err(|e| Fault::new("bad-request", e.to_string()))
            .and_then(|req| self.handle(req, self.owner.as_ref().map(|owner| owner.generation)));
        result.unwrap_or_else(|error| json!({"ok":false, "error":error, "revision":self.revision}))
    }

    fn view(&self) -> Value {
        let mut response = json!({"ok":true,"revision":self.revision,"view":self.frame.view});
        if let Some(reads) = self.frame.reads.pending() {
            response["reads"] = reads;
        }
        if let Some(writes) = self.frame.reads.writes() {
            response["writes"] = writes;
        }
        if self.model.waiting_for_props() && (!M::REQUIRES_SESSION || self.owner.is_some()) {
            response["needsProps"] = json!(true);
        }
        if M::REQUIRES_SESSION {
            let generation = self.owner.as_ref().map(|owner| owner.generation);
            response["session"] = json!({"active":self.owner.is_some(),"generation":generation});
        }
        response
    }

    fn require_owner(&self) -> Result<(), Fault> {
        if M::REQUIRES_SESSION && self.owner.is_none() {
            return Err(Fault::new("session-required", "Sign in to continue."));
        }
        Ok(())
    }

    /// Host lifecycle notification, never an authentication decision or a markup action.
    /// Repeating active=true starts a fresh owner, even for the same account.
    fn change_session(&mut self, active: bool, keep_app: bool) -> Value {
        // Discard private data and drafts before touching the replacement frame.
        // Failure to mount the next account must never restore the previous account.
        self.owner = None;
        let mut reads = std::mem::take(&mut self.frame.reads);
        if keep_app {
            reads.retain(Mount::Identity);
        } else {
            reads = Default::default();
        }
        self.frame = Frame::signed_out();
        self.can_adopt = false;
        self.revision += 1;
        let mut next = M::default();
        if keep_app {
            next.retain(&self.model, Mount::Identity);
        }
        self.model = next;
        if active {
            match Frame::build(&mut self.model, &Drafts::default(), reads) {
                Ok(frame) => {
                    self.owner = Some(Owner {
                        id: Arc::new(()),
                        generation: self.revision,
                    });
                    self.frame = frame;
                }
                Err(_) => {
                    let mut out = self.view();
                    out["ok"] = json!(false);
                    out["error"] = json!(Fault::new(
                        "session-start-failed",
                        "Could not open this session."
                    ));
                    return out;
                }
            }
        } else {
            reads.begin();
            if reads.finish(false).is_ok() {
                self.frame.reads = reads;
            }
        }
        self.view()
    }

    fn current(&self, revision: u64) -> Result<(), Fault> {
        if revision != self.revision {
            return Err(Fault::new("stale-event", revision));
        }
        Ok(())
    }

    fn commit_action(
        &mut self,
        mut next: M,
        drafts: &Drafts,
        effect: Option<Value>,
    ) -> Result<Value, Fault> {
        let mut intents = next.take_wire();
        let intent = intents.pop();
        if !intents.is_empty()
            || intent
                .as_ref()
                .is_some_and(|v| effect.is_some() || !valid_wire(v))
        {
            return Err(Fault::new(
                "invalid-wire-intent",
                "An action can issue one valid JotWire intent or one host effect.",
            ));
        }
        let mut out = self.commit_local(next, drafts, effect)?;
        if let Some(intent) = intent {
            out["wire"] = intent;
        }
        Ok(out)
    }

    fn commit_local(
        &mut self,
        mut next: M,
        drafts: &Drafts,
        effect: Option<Value>,
    ) -> Result<Value, Fault> {
        let frame = Frame::build(&mut next, drafts, self.frame.reads.clone())?;
        Ok(self.publish(next, frame, effect))
    }

    fn begin_write(
        &mut self,
        mut next: M,
        drafts: &Drafts,
        mutation: Mutation,
    ) -> Result<Value, Fault> {
        let mut reads = self.frame.reads.clone();
        reads.start_write(mutation)?;
        let frame = Frame::build(&mut next, drafts, reads)?;
        Ok(self.publish(next, frame, None))
    }

    fn finish_write(&mut self, request: &str, reply: WriteReply) -> Result<Value, Fault> {
        let mut reads = self.frame.reads.clone();
        let mut next = self.model.clone();
        let target = reads.finish_write(request, &reply)?;
        let mut issue = None;
        if matches!(reply, WriteReply::Uncertain) && !matches!(target, Continuation::Detached) {
            issue = Some(Fault::new(
                "write-uncertain",
                "Could not confirm the save. Check the latest data before trying again.",
            ));
        }
        match target {
            Continuation::Control => {
                if let WriteReply::Rejected(error) = reply {
                    issue = Some(Fault::application(error));
                }
            }
            Continuation::Resume { name, locals } => next.resume(name, &locals, reply)?,
            Continuation::Detached => {}
        }
        let frame = Frame::build(&mut next, &self.frame.controls.drafts, reads)?;
        let mut out = self.publish(next, frame, None);
        if let Some(issue) = issue {
            out["actionError"] = json!(issue);
        }
        Ok(out)
    }

    // A read is tied to its own operation, not to the revision when it started.
    // Preserve edits made while the host was waiting for the reply.
    fn reload(&mut self, reads: crate::resource::Reads) -> Result<Value, Fault> {
        let mut next = self.model.clone();
        let frame = Frame::build(&mut next, &self.frame.controls.drafts, reads)?;
        Ok(self.publish(next, frame, None))
    }

    fn restart(&mut self, mut next: M, mount: Option<Mount>) -> Result<Value, Fault> {
        let mut reads = crate::resource::Reads::default();
        if let Some(mount) = mount {
            reads = self.frame.reads.clone();
            reads.retain(mount);
        }
        let frame = Frame::build(&mut next, &Drafts::default(), reads)?;
        Ok(self.publish(next, frame, None))
    }

    fn publish(&mut self, next: M, frame: Frame, effect: Option<Value>) -> Value {
        self.model = next;
        self.frame = frame;
        self.can_adopt = false;
        self.revision += 1;
        let mut out = self.view();
        if let Some(value) = effect {
            out["effect"] = value;
        }
        out
    }

    fn interact(
        &mut self,
        revision: u64,
        id: usize,
        op: Input,
        value: Value,
    ) -> Result<Value, Fault> {
        self.current(revision)?;
        let editor = self.frame.controls.drafts.editor(id)?;
        if editor.feedback_only(op) {
            editor.interact(&mut self.model, op, value)?;
            let issue = editor.issue();
            self.frame.feedback(id, issue);
            return Ok(self.view());
        }
        let mut drafts = self.frame.controls.drafts.clone();
        let mut next = self.model.clone();
        let effect = drafts.editor(id)?.interact(&mut next, op, value)?;
        self.commit_action(next, &drafts, effect)
    }

    fn form_command(&mut self, id: usize, action: &str) -> Result<Value, Fault> {
        let form = self.frame.controls.form(id)?;
        let mut next = self.model.clone();
        let mut drafts = self.frame.controls.drafts.clone();
        let effect = match action {
            "form.submit" => match drafts.submit(&next, id, form) {
                Submission::Invalid { errors, focus } => {
                    // Only the field feedback changes. The submit handler has not run.
                    let mut out = self.commit_local(next, &drafts, None)?;
                    out["ok"] = json!(false);
                    out["error"] = json!({"code":"validation","detail":errors});
                    if let Some(field) = focus {
                        out["focus"] = json!(field);
                    }
                    return Ok(out);
                }
                Submission::Valid(values) => match &form.submit {
                    Some(handler) => match handler.launch(&mut next, Some(&values))? {
                        Invocation::Complete => None,
                        Invocation::Effect(effect) => Some(effect),
                        Invocation::Write(mutation) => {
                            return self.begin_write(next, &drafts, mutation)
                        }
                    },
                    None => Some(json!({"action":"form.submit","args":[values]})),
                },
            },
            "form.reset" => {
                drafts.reset(&mut next, id)?;
                return self.commit_local(next, &drafts, None);
            }
            "form.cancel" => match &form.cancel {
                Some(handler) => handler.run(&mut next, None)?,
                None => Some(json!({"action":"form.cancel","args":[]})),
            },
            _ => return Err(Fault::unknown(action)),
        };
        self.commit_action(next, &drafts, effect)
    }

    // A late-mounted screen can have a different generation from its group.
    // Match the generation of the session endpoint that received the input.
    fn handle(&mut self, request: Request, generation: Option<u64>) -> Result<Value, Fault> {
        if !matches!(
            &request,
            Request::Session { .. } | Request::View {} | Request::Reset {}
        ) {
            self.require_owner()?;
        }
        match request {
            Request::View {} => Ok(self.view()),
            Request::Session { revision, active } => {
                self.current(revision)?;
                if !M::REQUIRES_SESSION {
                    return Err(Fault::new(
                        "no-session-store",
                        "This screen does not use a session.",
                    ));
                }
                Ok(self.change_session(active, true))
            }
            Request::Reset {} if M::REQUIRES_SESSION => Ok(self.change_session(false, false)),
            Request::Save {} | Request::Restore { .. } if M::REQUIRES_SESSION => Err(Fault::new(
                "private-snapshot",
                "Session screens need account-specific storage.",
            )),
            Request::Save {} | Request::Restore { .. } if self.frame.reads.writing() => {
                Err(Fault::new(
                    "pending-write",
                    "Wait for the current save before taking or restoring a snapshot.",
                ))
            }
            Request::Props { revision, values } => self.replace_props(revision, values),
            Request::WireStatus {
                revision,
                generation: expected,
                resource,
                values,
                props,
            } => {
                if generation != Some(expected) {
                    return Err(Fault::new("stale-wire-status", "This session has ended."));
                }
                if !valid_resource(&resource) {
                    return Err(Fault::new(
                        "invalid-wire-status",
                        "Expected store.resource.",
                    ));
                }
                self.update(revision, |model| {
                    model.replace_wire_status(&resource, WireStatus::parse(values)?)?;
                    if let Some(values) = props {
                        model.replace_props(values)?;
                    }
                    Ok(())
                })
            }
            Request::Resolve { request, value } => {
                let mut reads = self.frame.reads.clone();
                reads.complete(&request, Ok(value))?;
                self.reload(reads)
            }
            Request::Reject { request, error } => {
                let mut reads = self.frame.reads.clone();
                reads.complete(&request, Err(error))?;
                self.reload(reads)
            }
            Request::Confirm { request, value } => {
                self.finish_write(&request, WriteReply::Confirmed(value))
            }
            Request::Decline { request, error } => {
                self.finish_write(&request, WriteReply::Rejected(error))
            }
            Request::Uncertain { request } => self.finish_write(&request, WriteReply::Uncertain),
            Request::Refresh { revision, resource } => {
                self.current(revision)?;
                let mut reads = self.frame.reads.clone();
                if reads.refresh(&resource, false)? {
                    self.reload(reads)
                } else {
                    Ok(self.view())
                }
            }
            Request::Press { revision, event } => {
                self.current(revision)?;
                let press = self
                    .frame
                    .events
                    .get(event)
                    .ok_or_else(|| Fault::new("unknown-event", event))?;
                if press.disabled {
                    return Err(Fault::new("disabled", event));
                }
                if press.command.name == "$retry" {
                    let mut reads = self.frame.reads.clone();
                    let mut started = false;
                    for arg in &press.command.args {
                        let name = arg
                            .as_str()
                            .ok_or_else(|| Fault::new("bad-retry", "Invalid retry target."))?;
                        started |= reads.refresh(name, true)?;
                    }
                    return if started {
                        self.reload(reads)
                    } else {
                        Ok(self.view())
                    };
                }
                if press.command.name.starts_with("form.") {
                    let id = press
                        .owner
                        .ok_or_else(|| Fault::new("form-context", event))?;
                    return self.form_command(id, &press.command.name.clone());
                }
                let mut next = self.model.clone();
                match press.command.launch(&mut next, None)? {
                    Invocation::Effect(effect) => {
                        let mut response = self.view();
                        response["effect"] = effect;
                        Ok(response)
                    }
                    Invocation::Complete => {
                        self.commit_action(next, &self.frame.controls.drafts.clone(), None)
                    }
                    Invocation::Write(mutation) => {
                        self.begin_write(next, &self.frame.controls.drafts.clone(), mutation)
                    }
                }
            }
            Request::Page {
                revision,
                pager,
                page,
            } => {
                self.current(revision)?;
                let controller = self
                    .frame
                    .pagers
                    .get(pager)
                    .ok_or_else(|| Fault::new("unknown-pager", pager))?;
                let mut next = self.model.clone();
                controller.select(&mut next, page)?;
                self.commit_action(next, &self.frame.controls.drafts.clone(), None)
            }
            Request::Drop {
                revision,
                source,
                target,
            } => {
                self.current(revision)?;
                let mut next = self.model.clone();
                self.frame.transfers.dispatch(&mut next, source, target)?;
                self.commit_action(next, &self.frame.controls.drafts.clone(), None)
            }
            Request::Adopt { revision, fields } => {
                self.current(revision)?;
                if !self.can_adopt || fields.is_empty() {
                    return Err(Fault::new("invalid-adoption", revision));
                }
                // Handles refer to the same checked first frame. Stage every binding
                // before re-rendering, so one invalid field rejects the entire batch.
                let mut drafts = self.frame.controls.drafts.clone();
                let mut next = self.model.clone();
                let mut seen = std::collections::HashSet::new();
                for item in fields {
                    if !seen.insert(item.field) {
                        return Err(Fault::new("duplicate-field", item.field));
                    }
                    drafts.editor(item.field)?.adopt(&mut next, item.value)?;
                }
                self.commit_local(next, &drafts, None)
            }
            Request::Edit {
                revision,
                field,
                value,
            } => self.interact(revision, field, Input::Edit, value),
            Request::Focus { revision, field } => {
                self.interact(revision, field, Input::Focus, Value::Null)
            }
            Request::Blur { revision, field } => {
                self.interact(revision, field, Input::Blur, Value::Null)
            }
            Request::Submit { revision, form } => {
                self.current(revision)?;
                self.form_command(form, "form.submit")
            }
            Request::Save {} => {
                let state = serde_json::to_value(&self.model)
                    .map_err(|e| Fault::new("invalid-save", e.to_string()))?;
                Ok(
                    json!({"ok":true,"revision":self.revision,"saved":{"schema":M::SCHEMA, "model":state}}),
                )
            }
            Request::Restore { saved } => {
                if saved["schema"] != M::SCHEMA {
                    return Err(Fault::new(
                        "incompatible-save",
                        "The save belongs to another model version.",
                    ));
                }
                let mut next: M = serde_json::from_value(saved["model"].clone())
                    .map_err(|e| Fault::new("invalid-save", e.to_string()))?;
                next.retain(&self.model, Mount::Restore);
                self.restart(next, Some(Mount::Restore))
            }
            Request::Remount {} => {
                let mut next = M::default();
                next.retain(&self.model, Mount::Screen);
                self.restart(next, Some(Mount::Screen))
            }
            Request::Reset {} => self.restart(M::default(), None),
        }
    }
}
