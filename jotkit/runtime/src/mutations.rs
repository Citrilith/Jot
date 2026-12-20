//! A compiled store can replace its own resource with a single confirmed
//! service response. The operation and its continuation live in memory only.
use super::{invalid_reply, Identity, Reads};
use crate::{json, Fault, Value};
use std::{any::TypeId, sync::Arc};

/// Created by a trusted model during action dispatch. A host receives the
/// public method and argument list, never the continuation or its captures.
#[derive(Clone)]
pub struct Mutation {
    resource: &'static str,
    method: &'static str,
    arguments: Arc<Value>,
    types: TypeId,
    continuation: Continuation,
}

impl Mutation {
    pub fn replace<T: 'static, E: 'static>(
        resource: &'static str,
        method: &'static str,
        arguments: Value,
    ) -> Self {
        Self {
            resource,
            method,
            arguments: Arc::new(arguments),
            types: TypeId::of::<(T, E)>(),
            continuation: Continuation::Control,
        }
    }

    /// Resume the screen action only if this screen still owns its local state.
    pub fn then(mut self, name: &'static str, locals: Value) -> Self {
        self.continuation = Continuation::Resume {
            name,
            locals: Arc::new(locals),
        };
        self
    }
}

#[derive(Clone)]
pub(crate) enum Continuation {
    Control,
    Resume {
        name: &'static str,
        locals: Arc<Value>,
    },
    Detached,
}

#[derive(Clone)]
pub(super) struct Pending {
    request: String,
    token: Identity,
    change: Mutation,
}

impl Pending {
    pub(super) fn matches(&self, request: &str) -> bool {
        self.request == request
    }

    pub(super) fn message(&self) -> Value {
        json!({
            "request":self.request, "resource":self.change.resource,
            "method":self.change.method, "args":*self.change.arguments
        })
    }

    pub(super) fn into_continuation(self) -> Continuation {
        self.change.continuation
    }

    pub(super) fn detach(&mut self) {
        self.change.continuation = Continuation::Detached;
    }
}

/// Only a known rejection is safe to present as a failed write. An uncertain
/// response must be reconciled before this resource can be changed again.
pub enum WriteReply {
    Confirmed(Value),
    Rejected(Value),
    Uncertain,
    /// The loader now refers to another argument tuple. Release staged
    /// local state without accepting data or an error for the previous key.
    Superseded,
}

fn obsolete() -> Fault {
    Fault::new("stale-write", "This write is no longer active.")
}

impl Reads {
    pub(crate) fn writing(&self) -> bool {
        self.slots.values().any(|slot| slot.write.is_some())
    }

    pub(crate) fn writes(&self) -> Option<Value> {
        let calls: Vec<_> = self
            .slots
            .values()
            .filter_map(|slot| slot.write.as_ref().map(Pending::message))
            .collect();
        (!calls.is_empty()).then_some(Value::Array(calls))
    }

    pub(crate) fn start_write(&mut self, change: Mutation) -> Result<(), Fault> {
        let slot = self
            .slots
            .get_mut(change.resource)
            .filter(|s| s.active && s.entry.value.is_some())
            .ok_or_else(|| Fault::new("resource-not-ready", change.resource))?;
        if !change.arguments.is_array() || change.types != slot.types {
            return Err(Fault::new("incompatible-write", change.resource));
        }
        let (token, _) = slot.entry.reserve().map_err(|error| match error {
            super::super::AccessError::Reconcile => Fault::new("reconcile", change.resource),
            _ => Fault::new("write-busy", change.resource),
        })?;
        slot.flight = None;
        slot.write = Some(Pending {
            request: super::next_request(),
            token,
            change,
        });
        Ok(())
    }

    pub(crate) fn finish_write(
        &mut self,
        request: &str,
        result: &WriteReply,
    ) -> Result<Continuation, Fault> {
        use super::super::Outcome;
        let slot = self
            .slots
            .values_mut()
            .find(|s| {
                s.write
                    .as_ref()
                    .is_some_and(|pending| pending.request == request)
            })
            .ok_or_else(obsolete)?;
        let pending = slot.write.as_ref().ok_or_else(obsolete)?;
        let outcome = match result {
            WriteReply::Confirmed(value) => {
                if !(slot.spec.success)(value) || value.get("id") != slot.subject.as_ref() {
                    return Err(invalid_reply());
                }
                Outcome::Confirmed((slot.ok)(value.clone())?)
            }
            WriteReply::Rejected(error) => {
                if !(slot.spec.failure)(error) {
                    return Err(invalid_reply());
                }
                (slot.error)(error.clone())?;
                Outcome::Rejected
            }
            WriteReply::Uncertain => Outcome::Uncertain,
            WriteReply::Superseded => return Err(obsolete()),
        };
        if !slot.entry.settle(&pending.token, outcome) {
            return Err(obsolete());
        }
        if let (Some(shared), WriteReply::Confirmed(value)) = (&mut slot.shared, result) {
            shared.complete(Ok(value.clone()));
        }
        Ok(slot.write.take().ok_or_else(obsolete)?.change.continuation)
    }
}
