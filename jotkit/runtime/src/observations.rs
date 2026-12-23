//! Optional continuation for an existing, authorized session read. The index
//! travels with the staged pool. Only committed roots can advance its cursor.
use super::{invalid_reply, Key, SessionResources, Slot};
use crate::{json, Fault, Value};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    sync::{Arc, Weak},
};

const MAX_LIVE: usize = 16;
const MAX_BYTES: usize = 64 * 1024;
const MAX_CURSOR: u64 = (1 << 53) - 1;

#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Ticket {
    id: String,
    generation: u64,
    scope: String,
    layout: String,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "lowercase", deny_unknown_fields)]
enum Message {
    Observe {
        request: String,
        generation: u64,
        scope: String,
        layout: String,
        cursor: u64,
        value: Value,
    },
    Update {
        watch: Ticket,
        cursor: u64,
        value: Value,
    },
    Patch {
        watch: Ticket,
        base: u64,
        cursor: u64,
        set: BTreeMap<String, Value>,
    },
    Check {
        watch: Ticket,
        head: u64,
    },
    Release {
        watch: Ticket,
    },
}

enum Change {
    Snapshot(Value),
    Fields(u64, BTreeMap<String, Value>),
}

#[derive(Clone)]
struct Record {
    ticket: Ticket,
    key: Key,
    cursor: u64,
    installed: Weak<Value>,
}

fn stale() -> Fault {
    Fault::new("stale-watch", "This observation is no longer active.")
}

fn gap() -> Fault {
    Fault::new(
        "snapshot-required",
        "Request a complete snapshot for this observation.",
    )
}

fn bad() -> Fault {
    Fault::new("bad-observation", "Invalid observation message.")
}

fn label(value: &str) -> bool {
    (1..=96).contains(&value.len())
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".-_:/".contains(&b))
}

fn wire(slot: &Slot) -> Result<&Arc<Value>, Fault> {
    slot.shared
        .as_ref()
        .and_then(|s| s.value.as_ref())
        .ok_or_else(stale)
}

fn install(slot: &mut Slot, value: Value) -> Result<Weak<Value>, Fault> {
    if slot.entry.value.is_some() && slot.subject.as_ref() != value.get("id") {
        return Err(invalid_reply());
    }
    if serde_json::to_vec(&value).map_err(|_| bad())?.len() > MAX_BYTES {
        return Err(Fault::new("observation-limit", "Use a smaller projection."));
    }
    // Reuse the existing typed completion. A continuation only creates a
    // local read in the staged copy, never a physical transport request.
    if slot.flight.is_none() {
        slot.entry.stale = true;
        slot.observe();
    }
    slot.complete(Ok(value))?;
    Ok(Arc::downgrade(wire(slot)?))
}

#[derive(Clone, Default)]
pub(super) struct Index(BTreeMap<String, Record>);

impl Index {
    pub(super) fn prune(&mut self, slots: &HashMap<Key, Slot>, active: &HashSet<Key>) {
        self.0.retain(|_, row| {
            active.contains(&row.key)
                && slots.get(&row.key).is_some_and(|slot| {
                    slot.flight.is_none()
                        && slot.entry.writing.is_none()
                        && wire(slot).is_ok_and(|v| row.installed.ptr_eq(&Arc::downgrade(v)))
                })
        });
    }

    fn current(&mut self, watch: &Ticket) -> Result<&mut Record, Fault> {
        self.0
            .get_mut(&watch.id)
            .filter(|row| row.ticket == *watch)
            .ok_or_else(stale)
    }
}

impl SessionResources {
    pub(crate) fn observations(&self) -> Value {
        Value::Array(
            self.watches
                .0
                .values()
                .map(|row| {
                    json!({
                        "watch":row.ticket, "resource":row.key.0, "cursor":row.cursor
                    })
                })
                .collect(),
        )
    }

    pub(crate) fn apply_observation(
        &mut self,
        owner: Option<u64>,
        input: Value,
    ) -> Result<bool, Fault> {
        let message: Message = serde_json::from_value(input).map_err(|_| bad())?;
        let (watch, cursor, change) = match message {
            Message::Observe {
                request,
                generation,
                scope,
                layout,
                cursor,
                value,
            } => {
                if owner != Some(generation) {
                    return Err(stale());
                }
                if !label(&scope) || !label(&layout) || cursor > MAX_CURSOR {
                    return Err(bad());
                }
                let (key, slot) = self
                    .slots
                    .iter_mut()
                    .find(|(_, s)| s.flight.as_ref().is_some_and(|(id, _)| id == &request))
                    .ok_or_else(super::super::stale)?;
                if self.watches.0.len() >= MAX_LIVE {
                    return Err(Fault::new(
                        "observation-limit",
                        "Use an ordinary read or release an observation.",
                    ));
                }
                let installed = install(slot, value)?;
                let ticket = Ticket {
                    id: format!("w:{request}"),
                    generation,
                    scope,
                    layout,
                };
                self.watches.0.insert(
                    ticket.id.clone(),
                    Record {
                        ticket,
                        key: key.clone(),
                        cursor,
                        installed,
                    },
                );
                return Ok(true);
            }
            Message::Release { watch } => {
                self.watches.current(&watch)?;
                self.watches.0.remove(&watch.id);
                return Ok(true);
            }
            Message::Check { watch, head } => {
                if head > MAX_CURSOR {
                    return Err(bad());
                }
                let cursor = self.watches.current(&watch)?.cursor;
                if head < cursor {
                    return Err(Fault::new(
                        "stale-cursor",
                        "The reported head predates this revision.",
                    ));
                }
                if head > cursor {
                    return Err(gap());
                }
                return Ok(false);
            }
            Message::Update {
                watch,
                cursor,
                value,
            } => (watch, cursor, Change::Snapshot(value)),
            Message::Patch {
                watch,
                base,
                cursor,
                set,
            } => (watch, cursor, Change::Fields(base, set)),
        };
        let row = self.watches.current(&watch)?;
        if cursor > MAX_CURSOR {
            return Err(bad());
        }
        if cursor <= row.cursor {
            return Err(Fault::new(
                "stale-cursor",
                "This revision is already installed or obsolete.",
            ));
        }
        let slot = self.slots.get_mut(&row.key).ok_or_else(stale)?;
        let value = match change {
            Change::Snapshot(value) => value,
            Change::Fields(base, set) => {
                if base != row.cursor {
                    return Err(gap());
                }
                if set.is_empty() || set.len() > 64 {
                    return Err(bad());
                }
                let mut next = wire(slot)?.as_object().ok_or_else(gap)?.clone();
                for (key, value) in set {
                    *next.get_mut(&key).ok_or_else(invalid_reply)? = value;
                }
                Value::Object(next)
            }
        };
        row.installed = install(slot, value)?;
        row.cursor = cursor;
        Ok(true)
    }
}
