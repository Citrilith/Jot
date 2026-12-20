//! Typed, demand-driven reads for compiled, local screens. One current argument
//! tuple per declaration. A frame owns a transactional copy of the metadata and
//! shares immutable decoded values. No transport runs until that frame commits.
use super::{Entry, Identity};
use crate::{json, Fault, Mount, Value};
use serde::de::DeserializeOwned;
use std::{
    any::{Any, TypeId},
    collections::BTreeMap,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc,
    },
};

#[path = "sharing.rs"]
mod sharing;
pub(crate) use sharing::SessionResources;

#[path = "mutations.rs"]
mod mutations;
pub(crate) use mutations::Continuation;
pub use mutations::{Mutation, WriteReply};

fn next_request() -> String {
    // A handle may reset or be replaced while its transport is still active.
    static NEXT: AtomicU64 = AtomicU64::new(1);
    NEXT.fetch_add(1, Ordering::Relaxed).to_string()
}

type Shared = Arc<dyn Any + Send + Sync>;
type Decode = fn(Value) -> Result<Shared, Fault>;

fn decode<T: DeserializeOwned + Send + Sync + 'static>(value: Value) -> Result<Shared, Fault> {
    // Keep the raw payload out of diagnostics. A rejected frame has no catch arm.
    serde_json::from_value::<T>(value)
        .map(|v| Arc::new(v) as Shared)
        .map_err(|_| invalid_reply())
}

fn invalid_reply() -> Fault {
    Fault::new(
        "invalid-reply",
        "The reply does not match the declared service type.",
    )
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Lifetime {
    App,
    Session,
    Screen,
}

/// Constructed only by the compiler or a trusted Rust model. A method name
/// identifies a host adapter and carries no network address or credentials.
#[derive(Clone)]
pub struct Loader {
    name: &'static str,
    method: &'static str,
    args: Arc<Value>,
    lifetime: Lifetime,
    success: fn(&Value) -> bool,
    failure: fn(&Value) -> bool,
}

impl Loader {
    pub fn new(name: &'static str, method: &'static str, args: Value, lifetime: Lifetime) -> Self {
        Self {
            name,
            method,
            lifetime,
            args: Arc::new(args),
            success: |_| true,
            failure: |_| true,
        }
    }

    /// Disallow positional JSON arrays where a named record is required, including
    /// nested records. Deserialization still enforces keys, nullability and types.
    pub fn shapes(mut self, success: fn(&Value) -> bool, failure: fn(&Value) -> bool) -> Self {
        self.success = success;
        self.failure = failure;
        self
    }
}

#[derive(Clone)]
struct Slot {
    spec: Loader,
    types: TypeId,
    ok: Decode,
    error: Decode,
    entry: Entry<Shared, Shared>,
    flight: Option<(String, Identity)>,
    write: Option<mutations::Pending>,
    subject: Option<Value>,
    active: bool,
    // Only group members retain a wire copy for independently compiled peers.
    shared: Option<sharing::Published>,
}

impl Slot {
    fn observe(&mut self) {
        self.active = true;
        if let Some(token) = self.entry.start_read() {
            // Strings survive hosts with signed or floating point JSON numbers.
            // Never reuse a request after reset, remount or another handle opening.
            self.flight = Some((next_request(), token));
        }
    }

    fn complete(&mut self, reply: Result<Value, Value>) -> Result<(), Fault> {
        let Some((_, token)) = self.flight.as_ref() else {
            return Err(stale());
        };
        let wire = self.shared.as_ref().map(|_| reply.clone());
        let result = match reply {
            Ok(v) if (self.spec.success)(&v) => {
                let subject = v.get("id").cloned();
                let value = (self.ok)(v)?;
                self.subject = subject;
                Ok(value)
            }
            Err(e) if (self.spec.failure)(&e) => Err((self.error)(e)?),
            _ => return Err(invalid_reply()),
        };
        if !self.entry.finish(token, result) {
            return Err(stale());
        }
        self.flight = None;
        if let (Some(shared), Some(wire)) = (&mut self.shared, wire) {
            shared.complete(wire);
        }
        Ok(())
    }
}

fn stale() -> Fault {
    Fault::new("stale-read", "This request is no longer active.")
}

/// Render-time dependency set for one root. A store keeps a single current
/// argument tuple per declaration. Unobserved ready values live until rekey or
/// owner disposal. In-flight work loses its token on the last unsubscribe.
#[derive(Clone, Default)]
pub struct Reads {
    slots: BTreeMap<&'static str, Slot>,
    order: Vec<&'static str>,
    fault: Option<Fault>,
    displaced: Vec<Continuation>,
    grouped: bool,
}

impl Reads {
    pub(crate) fn begin(&mut self) {
        self.order.clear();
        for slot in self.slots.values_mut() {
            slot.active = false;
        }
    }

    pub(crate) fn finish(&mut self, private: bool) -> Result<(), Fault> {
        if let Some(fault) = self.fault.take() {
            return Err(fault);
        }
        for slot in self.slots.values_mut() {
            if !private && slot.spec.lifetime == Lifetime::Session {
                return Err(Fault::new(
                    "session-required",
                    "A session resource needs an authenticated root.",
                ));
            }
            if !slot.active {
                slot.entry.reading = None;
                slot.flight = None;
            }
        }
        Ok(())
    }

    pub(crate) fn displaced(&mut self) -> Vec<Continuation> {
        std::mem::take(&mut self.displaced)
    }

    pub(crate) fn retain(&mut self, mount: Mount) {
        // An app or session write can still update its store after a remount.
        // The old editor's continuation cannot run against the new screen.
        for slot in self.slots.values_mut() {
            if mount == Mount::Identity {
                // Never expose arguments or callbacks from the old identity
                // in a signed-out frame. Revalidate interrupted app work.
                slot.flight = None;
                slot.entry.reading = None;
                if slot.write.take().is_some() {
                    slot.entry.writing = None;
                    slot.entry.uncertain = true;
                    slot.entry.stale = true;
                }
            } else if let Some(write) = slot.write.as_mut() {
                write.detach();
            }
        }
        self.slots.retain(|_, slot| match slot.spec.lifetime {
            Lifetime::App => true,
            Lifetime::Session => mount != Mount::Identity,
            Lifetime::Screen => mount == Mount::Restore,
        });
    }

    /// One declaration can be demanded by multiple sibling or nested boundaries.
    /// An absent value contributes a wait or typed failure and stops a dependent
    /// loader. A refresh supplies the last accepted value for this exact key.
    pub fn read<T, E>(&mut self, boundary: &mut Boundary, spec: Loader) -> Option<T>
    where
        T: DeserializeOwned + Clone + Send + Sync + 'static,
        E: DeserializeOwned + Send + Sync + 'static,
    {
        let name = spec.name;
        if !spec.args.is_array() || spec.args.to_string().len() > 16 * 1024 {
            self.fault = Some(Fault::new("invalid-resource-key", name));
            return None;
        }
        let types = TypeId::of::<(T, E)>();
        let fresh = || Slot {
            spec: spec.clone(),
            types,
            ok: decode::<T>,
            error: decode::<E>,
            entry: Entry::new(),
            flight: None,
            write: None,
            subject: None,
            active: false,
            shared: (self.grouped && spec.lifetime == Lifetime::Session).then(Default::default),
        };
        let slot = self.slots.entry(name).or_insert_with(fresh);
        if slot.types != types
            || slot.spec.method != spec.method
            || slot.spec.lifetime != spec.lifetime
        {
            self.fault = Some(Fault::new("incompatible-loader", name));
            return None;
        }
        if slot.spec.args != spec.args {
            if slot.active {
                self.fault = Some(Fault::new("conflicting-resource-keys", name));
                return None;
            }
            if let Some(pending) = slot.write.take() {
                if let target @ Continuation::Resume { .. } = pending.into_continuation() {
                    self.displaced.push(target);
                }
            }
            *slot = fresh();
        }
        if !slot.active {
            self.order.push(name);
            slot.observe();
        }
        if slot.flight.is_some() {
            if slot.entry.value.is_some() {
                boundary.refreshing = true;
            } else {
                boundary.pending = true;
            }
        }
        if let Some(error) = slot.entry.error.as_ref() {
            boundary.record(Failure {
                resource: name,
                error: error.clone(),
                blocking: slot.entry.value.is_none(),
            });
        }
        slot.entry.value.as_ref()?.downcast_ref::<T>().cloned()
    }

    pub(crate) fn pending(&self) -> Option<Value> {
        if self.slots.is_empty() {
            return None;
        }
        Some(Value::Array(self.order.iter().filter_map(|name| {
            let slot = self.slots.get(name)?;
            let (request, _) = slot.flight.as_ref()?;
            Some(json!({ "request": request, "resource": name, "method": slot.spec.method, "args": *slot.spec.args }))
        }).collect()))
    }

    pub(crate) fn complete(
        &mut self,
        request: &str,
        result: Result<Value, Value>,
    ) -> Result<(), Fault> {
        self.slots
            .values_mut()
            .find(|s| s.flight.as_ref().is_some_and(|(id, _)| id == request))
            .ok_or_else(stale)?
            .complete(result)
    }

    pub(crate) fn refresh(&mut self, name: &str, retry: bool) -> Result<bool, Fault> {
        let slot = self
            .slots
            .get_mut(name)
            .filter(|s| s.active)
            .ok_or_else(stale)?;
        if slot.flight.is_some() || slot.entry.writing.is_some() {
            return Ok(false);
        }
        if retry && slot.entry.error.is_none() {
            return Err(stale());
        }
        slot.entry.stale = true;
        Ok(true)
    }
}

struct Failure {
    resource: &'static str,
    error: Shared,
    blocking: bool,
}

/// Conditions discovered in a single active body. Fallbacks render against
/// their parent boundary so a failure there cannot catch itself recursively.
#[derive(Default)]
pub struct Boundary {
    pending: bool,
    refreshing: bool,
    failures: Vec<Failure>,
}

impl Boundary {
    fn record(&mut self, failure: Failure) {
        if !self.failures.iter().any(|f| f.resource == failure.resource) {
            self.failures.push(failure);
        }
    }

    pub fn visible(&self) -> bool {
        !self.pending && !self.failures.iter().any(|f| f.blocking)
    }

    pub fn loading(&self) -> bool {
        self.pending && !self.failures.iter().any(|f| f.blocking)
    }

    pub fn refreshing(&self) -> bool {
        self.visible() && self.refreshing && self.failures.is_empty()
    }

    fn first(&self) -> Option<&Failure> {
        self.failures.iter().find(|f| f.blocking).or_else(|| {
            if self.pending {
                None
            } else {
                self.failures.first()
            }
        })
    }

    pub fn failed(&self) -> bool {
        self.first().is_some()
    }

    pub fn error<E: 'static>(&self) -> Option<&E> {
        self.first()?.error.downcast_ref()
    }

    /// Only generated catch controls can offer this command. A host presses
    /// the frame's event handle rather than supplying arbitrary resource names.
    pub fn retry(&self) -> Value {
        let Some(first) = self.first() else {
            return Value::Null;
        };
        let args: Vec<_> = self
            .failures
            .iter()
            .filter(|f| (*f.error).type_id() == (*first.error).type_id())
            .map(|f| f.resource)
            .collect();
        json!({"action":"$retry", "args":args})
    }

    pub fn bubble(&mut self, other: Self) {
        self.pending |= other.pending;
        self.refreshing |= other.refreshing;
        for failure in other.failures {
            self.record(failure)
        }
    }

    /// Safe root fallback. Never print a loader argument or unhandled service error.
    pub fn finish(self, mut view: Value) -> Value {
        if self.failed() || self.loading() {
            let message = if self.loading() {
                "Loading…"
            } else if self.visible() {
                "Couldn’t refresh this data."
            } else {
                "Couldn’t load this data."
            };
            let node = json!({"tag":"text","aria":{"live":"polite"},"content":[message]});
            if !self.visible() {
                view["children"] = json!([node]);
            } else if let Some(children) = view["children"].as_array_mut() {
                children.push(node);
            }
        }
        view
    }
}
