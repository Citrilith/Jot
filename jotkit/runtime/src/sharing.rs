//! A group is an explicit trust boundary. Only session declarations in that
//! group can share data. The resource name, read method and typed arguments
//! all participate in identity. No global registry or transport credentials.
use super::{invalid_reply, Identity, Reads, Slot, WriteReply};
use crate::{Fault, Value};
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
};

#[derive(Clone, Default)]
pub(super) struct Published {
    value: Option<Arc<Value>>,
    error: Option<Arc<Value>>,
}

impl Published {
    pub(super) fn complete(&mut self, result: Result<Value, Value>) {
        match result {
            Ok(value) => {
                self.value = Some(Arc::new(value));
                self.error = None;
            }
            Err(error) => self.error = Some(Arc::new(error)),
        }
    }
}

#[derive(Clone, Hash, PartialEq, Eq)]
struct Key(&'static str, &'static str, Arc<Value>);

fn same<T>(a: &Option<Arc<T>>, b: &Option<Arc<T>>) -> bool {
    match (a, b) {
        (Some(a), Some(b)) => Arc::ptr_eq(a, b),
        (None, None) => true,
        _ => false,
    }
}

fn same_writer(a: &Option<Identity>, b: &Option<Identity>) -> bool {
    match (a, b) {
        (Some(a), Some(b)) => a.matches(b),
        (None, None) => true,
        _ => false,
    }
}

impl Slot {
    fn key(&self) -> Key {
        Key(self.spec.name, self.spec.method, self.spec.args.clone())
    }

    fn published(&self) -> Self {
        let mut slot = self.clone();
        // A store can outlive the editor. Never retain its private locals.
        if let Some(write) = &mut slot.write {
            write.detach();
        }
        slot
    }

    fn adopt(&mut self, current: &Slot) -> Result<bool, Fault> {
        let Some(wire) = &current.shared else {
            return Err(invalid_reply());
        };
        let Some(old) = &self.shared else {
            return Err(invalid_reply());
        };
        if same(&old.value, &wire.value)
            && same(&old.error, &wire.error)
            && self.flight.as_ref().map(|r| &r.0) == current.flight.as_ref().map(|r| &r.0)
            && same_writer(&self.entry.writing, &current.entry.writing)
            && self.entry.stale == current.entry.stale
            && self.entry.uncertain == current.entry.uncertain
            && self.entry.error.is_some() == current.entry.error.is_some()
        {
            return Ok(false);
        }
        // Separate generated Rust modules have distinct record TypeIds.
        // Validate the receiving declaration as well as the original one.
        // A private continuation always stays on the originating screen.
        let mut entry = current.entry.clone();
        if entry.value.is_some() {
            let raw = wire
                .value
                .as_ref()
                .filter(|v| (self.spec.success)(v))
                .ok_or_else(invalid_reply)?;
            if self.types != current.types {
                entry.value = Some(if same(&old.value, &wire.value) {
                    self.entry.value.clone().ok_or_else(invalid_reply)?
                } else {
                    (self.ok)((**raw).clone())?
                });
            }
        }
        if entry.error.is_some() {
            let raw = wire
                .error
                .as_ref()
                .filter(|v| (self.spec.failure)(v))
                .ok_or_else(invalid_reply)?;
            if self.types != current.types {
                entry.error = Some((self.error)((**raw).clone())?);
            }
        }
        self.entry = entry;
        self.flight = current.flight.clone();
        self.subject = current.subject.clone();
        self.shared = Some(wire.clone());
        Ok(true)
    }
}

#[cfg(feature = "observe-preview")]
#[path = "observations.rs"]
mod observations;

#[derive(Clone, Default)]
pub(crate) struct SessionResources {
    slots: HashMap<Key, Slot>,
    #[cfg(feature = "observe-preview")]
    watches: observations::Index,
}

impl Reads {
    pub(crate) fn join_group(&mut self) {
        self.grouped = true;
    }

    pub(crate) fn owns_reply(&self, request: &str, write: bool) -> bool {
        self.slots.values().any(|slot| {
            if write {
                slot.write.as_ref().is_some_and(|p| p.matches(request))
            } else {
                slot.flight.as_ref().is_some_and(|(id, _)| id == request)
            }
        })
    }
}

impl SessionResources {
    // A new subscriber must adopt the current state. Only a previous
    // subscriber or the owner of a write may replace that state.
    pub(crate) fn changed(&mut self, before: &Reads, after: &Reads) {
        for (name, slot) in &after.slots {
            if slot.shared.is_none() {
                continue;
            }
            let Some(old) = before.slots.get(name) else {
                continue;
            };
            if old.key() != slot.key() {
                continue;
            }
            // A sibling's local edit cannot take over another screen's
            // write, detach its callback or drop an orphaned request.
            if old.entry.writing.is_some() && old.write.is_none() {
                continue;
            }
            if old.write.is_some() || (old.active && (slot.active || slot.write.is_some())) {
                self.slots.insert(slot.key(), slot.published());
            }
        }
    }

    pub(crate) fn align(&mut self, reads: &mut Reads) -> Result<bool, Fault> {
        let mut changed = false;
        for slot in reads
            .slots
            .values_mut()
            .filter(|s| s.active && s.shared.is_some())
        {
            let current = self
                .slots
                .entry(slot.key())
                .or_insert_with(|| slot.published());
            current.observe();
            changed |= slot.adopt(current)?;
        }
        Ok(changed)
    }

    // Keep an idle value only for a declaration still owned by a root.
    // End the physical request only after the final consumer releases it.
    pub(crate) fn prune<'a>(&mut self, roots: impl Iterator<Item = &'a Reads>) {
        let mut active = HashSet::new();
        let mut held = HashSet::new();
        for slot in roots
            .flat_map(|reads| reads.slots.values())
            .filter(|s| s.shared.is_some())
        {
            held.insert(slot.key());
            if slot.active {
                active.insert(slot.key());
            }
        }
        self.slots.retain(|key, slot| {
            if !active.contains(key) {
                slot.flight = None;
                slot.entry.reading = None;
            }
            held.contains(key) || slot.write.is_some()
        });
        #[cfg(feature = "observe-preview")]
        self.watches.prune(&self.slots, &active);
    }

    pub(crate) fn extra_writes(&self) -> Vec<Value> {
        self.slots
            .values()
            .filter_map(|slot| slot.write.as_ref().map(|p| p.message()))
            .collect()
    }

    // A request may outlive the originating root. Settle the store without
    // running that editor's local continuation against any other screen.
    pub(crate) fn settle_detached(
        &mut self,
        request: &str,
        result: &WriteReply,
    ) -> Result<(), Fault> {
        let target = self
            .slots
            .values_mut()
            .find(|s| s.write.as_ref().is_some_and(|p| p.matches(request)))
            .ok_or_else(|| Fault::new("stale-write", "This write is no longer active."))?;
        let mut reads = Reads::default();
        let name = target.spec.name;
        reads.slots.insert(name, target.clone());
        reads.finish_write(request, result)?;
        *target = reads.slots.remove(name).ok_or_else(invalid_reply)?;
        Ok(())
    }
}
