//! Transactional session resources across independently mounted Rust models.
//! The host owns one group per signed-in workspace. No cross-group identity,
//! clock, or application credential is inferred from a resource's name.
use super::{Frame, Request, Session, WriteReply};
use crate::{
    json,
    resource::{Reads, SessionResources},
    Fault, Model, Value,
};
use serde::Deserialize;
use std::{collections::BTreeMap, sync::Arc};

type Root = Arc<dyn Mounted>;

trait Mounted: Send + Sync {
    fn reads(&self) -> &Reads;
    fn view(&self) -> Value;
    fn revision(&self) -> u64;
    fn owner(&self, active: bool, reset: bool) -> Result<Root, Fault>;
    fn dispatch(&self, input: Request, generation: Option<u64>) -> Result<(Root, Value), Fault>;
    fn project(&self, pool: &mut SessionResources) -> Result<Option<Root>, Fault>;
}

impl<M: Model> Session<M> {
    // Kept private so two independently advanced handles cannot accidentally
    // claim the same outstanding operation or authenticated scope.
    fn candidate(&self) -> Self {
        Self {
            model: self.model.clone(),
            frame: self.frame.clone(),
            revision: self.revision,
            can_adopt: self.can_adopt,
            owner: self.owner.clone(),
        }
    }
}

impl<M: Model + Send + Sync + 'static> Mounted for Session<M> {
    fn reads(&self) -> &Reads {
        &self.frame.reads
    }
    fn view(&self) -> Value {
        self.view()
    }
    fn revision(&self) -> u64 {
        self.revision
    }

    fn owner(&self, active: bool, reset: bool) -> Result<Root, Fault> {
        let mut next = self.candidate();
        next.frame.reads.join_group();
        if next.change_session(active, !reset)["ok"] != true {
            return Err(Fault::new(
                "session-start-failed",
                "Could not open this session.",
            ));
        }
        Ok(Arc::new(next))
    }

    fn dispatch(&self, input: Request, generation: Option<u64>) -> Result<(Root, Value), Fault> {
        let mut next = self.candidate();
        let out = next.handle(input, generation)?;
        Ok((Arc::new(next), out))
    }

    fn project(&self, pool: &mut SessionResources) -> Result<Option<Root>, Fault> {
        let mut reads = self.frame.reads.clone();
        if !pool.align(&mut reads)? {
            return Ok(None);
        }
        let mut model = self.model.clone();
        let mut frame = Frame::build(&mut model, &self.frame.controls.drafts, reads)?;
        // A hit can reveal a second already cached dependency. There must be
        // no intermediate loading frame or service call for either of them.
        while pool.align(&mut frame.reads)? {
            frame = Frame::build(&mut model, &self.frame.controls.drafts, frame.reads)?;
        }
        Ok(Some(Arc::new(Session {
            can_adopt: false,
            model,
            frame,
            revision: self.revision + 1,
            owner: self.owner.clone(),
        })))
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Target {
    op: String,
    screen: String,
    message: Request,
}

/// A trusted host registers the session screens that belong to one app.
/// All roots share only their session resources. Private fields, props,
/// drafts, events and continuations continue to belong to the individual root.
#[derive(Default)]
pub struct SessionGroup {
    screens: BTreeMap<String, Root>,
    pool: SessionResources,
    active: bool,
    revision: u64,
    generation: Option<u64>,
}

impl SessionGroup {
    pub fn new() -> Self {
        Self::default()
    }

    fn stage(&self) -> Self {
        Self {
            screens: self.screens.clone(),
            pool: self.pool.clone(),
            revision: self.revision,
            generation: self.generation,
            active: self.active,
        }
    }

    /// Mount a compiled root once. A late joiner uses the current value or
    /// pending operation without publishing an intermediate empty screen.
    pub fn mount<M: Model + Send + Sync + 'static>(&mut self, id: &str) -> Result<Value, Fault> {
        if !M::REQUIRES_SESSION {
            return Err(Fault::new("no-session-store", id));
        }
        if id.is_empty() || self.screens.contains_key(id) {
            return Err(Fault::new("invalid-screen", id));
        }
        let mut screen = Session::<M>::new()?;
        screen.revision = self.revision + 1;
        screen.frame.reads.join_group();
        let root: Root = if self.active {
            screen.owner(true, false)?
        } else {
            Arc::new(screen)
        };
        let mut next = self.stage();
        next.screens.insert(id.into(), root);
        self.commit(next, None)
    }

    /// A submitted store write can finish after its view is removed.
    pub fn unmount(&mut self, id: &str) -> Result<Value, Fault> {
        let mut next = self.stage();
        next.screens
            .remove(id)
            .ok_or_else(|| Fault::new("unknown-screen", id))?;
        self.commit(next, None)
    }

    fn commit(
        &mut self,
        mut next: Self,
        response: Option<(String, Value)>,
    ) -> Result<Value, Fault> {
        // Validate every affected root against one working copy. A failure in
        // a receiver discards all staged models and emits no transport work.
        if next.active {
            for root in next.screens.values_mut() {
                if let Some(projected) = root.project(&mut next.pool)? {
                    *root = projected;
                }
            }
            next.pool.prune(next.screens.values().map(|s| s.reads()));
        }
        next.revision = (self.revision + 1).max(
            next.screens
                .values()
                .map(|s| s.revision())
                .max()
                .unwrap_or(0),
        );
        *self = next;
        let mut out = self.view();
        if let Some((id, body)) = response {
            for key in ["effect", "wire", "actionError", "error", "focus", "ok"] {
                if let Some(v) = body.get(key) {
                    out["screens"][&id][key] = v.clone();
                }
            }
        }
        Ok(out)
    }

    fn change_session(&mut self, active: bool, reset: bool) -> Result<Value, Fault> {
        // Identity changes fail closed. Even if the next login cannot mount,
        // no previous owner, private draft or in-flight work can be revived.
        self.active = false;
        self.generation = None;
        self.pool = SessionResources::default();
        for screen in self.screens.values_mut() {
            *screen = screen.owner(false, reset)?;
        }
        self.revision += 1;
        if !active {
            return Ok(self.view());
        }
        let mut next = self.stage();
        next.active = true;
        next.generation = Some(next.revision);
        for screen in next.screens.values_mut() {
            *screen = screen.owner(true, false)?;
        }
        self.commit(next, None)
    }

    fn view(&self) -> Value {
        let mut screens = json!({});
        let mut reads = BTreeMap::new();
        let mut writes = BTreeMap::new();
        for (id, root) in &self.screens {
            let mut frame = root.view();
            if let Some(body) = frame.as_object_mut() {
                for (key, calls) in [("reads", &mut reads), ("writes", &mut writes)] {
                    if let Some(Value::Array(list)) = body.remove(key) {
                        for call in list {
                            calls.insert(
                                call["request"].as_str().unwrap_or_default().to_owned(),
                                call,
                            );
                        }
                    }
                }
            }
            screens[id] = frame;
        }
        for call in self.pool.extra_writes() {
            writes
                .entry(call["request"].as_str().unwrap_or_default().to_owned())
                .or_insert(call);
        }
        json!({"ok":true,"revision":self.revision,
          "session":{"active":self.active,"generation":self.generation},
          "screens":screens,
          "reads":reads.into_values().collect::<Vec<_>>(),
          "writes":writes.into_values().collect::<Vec<_>>()})
    }

    fn send(&mut self, id: String, message: Request) -> Result<Value, Fault> {
        let current = self
            .screens
            .get(&id)
            .ok_or_else(|| Fault::new("unknown-screen", id.clone()))?;
        // A read-only inspection or coalesced refresh must not invalidate
        // an unrelated in-flight login. Focus changes may still update
        // private draft state without changing the event revision.
        let inspection = matches!(message, Request::View {} | Request::Refresh { .. });
        let (screen, response) = current.dispatch(message, self.generation)?;
        if inspection && screen.revision() == current.revision() {
            return Ok(self.view());
        }
        let mut next = self.stage();
        next.pool.changed(current.reads(), screen.reads());
        next.screens.insert(id.clone(), screen);
        self.commit(next, Some((id, response)))
    }

    fn handle(&mut self, value: Value) -> Result<Value, Fault> {
        let bad =
            |_: serde_json::Error| Fault::new("bad-request", "Invalid session group message.");
        if value["op"] == "screen" {
            let Target {
                op,
                screen,
                message,
            } = serde_json::from_value(value).map_err(bad)?;
            if op != "screen"
                || matches!(
                    message,
                    Request::Session { .. }
                        | Request::Reset {}
                        | Request::Resolve { .. }
                        | Request::Reject { .. }
                        | Request::Confirm { .. }
                        | Request::Decline { .. }
                        | Request::Uncertain { .. }
                )
            {
                return Err(Fault::new(
                    "group-operation",
                    "Submit service replies and account changes to the group.",
                ));
            }
            return self.send(screen, message);
        }
        let message: Request = serde_json::from_value(value).map_err(bad)?;
        let (token, write) = match &message {
            Request::View {} => return Ok(self.view()),
            Request::Session { revision, active } => {
                if *revision != self.revision {
                    return Err(Fault::new("stale-event", *revision));
                }
                return self.change_session(*active, false);
            }
            Request::Reset {} => return self.change_session(false, true),
            Request::Resolve { request, .. } | Request::Reject { request, .. } => (request, false),
            Request::Confirm { request, .. }
            | Request::Decline { request, .. }
            | Request::Uncertain { request } => (request, true),
            _ => {
                return Err(Fault::new(
                    "screen-required",
                    "Choose the screen that issued this event.",
                ))
            }
        };
        if let Some((id, _)) = self
            .screens
            .iter()
            .find(|(_, s)| s.reads().owns_reply(token, write))
        {
            return self.send(id.clone(), message);
        }
        let (id, reply) = match message {
            Request::Confirm { request, value } => (request, WriteReply::Confirmed(value)),
            Request::Decline { request, error } => (request, WriteReply::Rejected(error)),
            Request::Uncertain { request } => (request, WriteReply::Uncertain),
            _ => {
                return Err(Fault::new(
                    "stale-read",
                    "This request is no longer active.",
                ))
            }
        };
        let mut next = self.stage();
        next.pool.settle_detached(&id, &reply)?;
        self.commit(next, None)
    }

    /// Experimental host entry point for already authorized service results.
    /// Only this entry point accepts observations. Network input must never
    /// select arbitrary group operations, session identities or local events.
    #[cfg(feature = "observe-preview")]
    pub fn request_observed(&mut self, input: Value) -> Value {
        let mut out = if matches!(
            input["op"].as_str(),
            Some("observe" | "update" | "patch" | "check" | "release")
        ) {
            let mut next = self.stage();
            match next.pool.apply_observation(next.generation, input) {
                Ok(true) => self.commit(next, None),
                Ok(false) => Ok(self.view()),
                Err(error) => Err(error),
            }
            .unwrap_or_else(|error| self.failed(error))
        } else {
            self.request(input)
        };
        out["observations"] = self.pool.observations();
        out
    }

    fn failed(&self, error: Fault) -> Value {
        let mut out = self.view();
        out["ok"] = json!(false);
        out["error"] = json!(error);
        out
    }

    /// Group frames list physical requests once. Check the per-screen result
    /// for form feedback, focus, effects and recoverable application errors.
    pub fn request(&mut self, input: Value) -> Value {
        self.handle(input)
            .unwrap_or_else(|error| self.failed(error))
    }
}
