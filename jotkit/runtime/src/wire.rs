//! Host-projected delivery metadata. This never contains commands, credentials,
//! or drafts, and replacing it cannot acknowledge or retry a write.
use crate::{Fault, Value};
use serde::Deserialize;
use std::collections::HashMap;

pub(crate) fn valid_resource(name: &str) -> bool {
    fn ident(s: &str) -> bool {
        let mut bytes = s.bytes();
        bytes
            .next()
            .is_some_and(|b| b.is_ascii_alphabetic() || b == b'_')
            && bytes.all(|b| b.is_ascii_alphanumeric() || b == b'_')
    }
    name.split_once('.')
        .is_some_and(|(store, key)| ident(store) && ident(key))
}

pub(crate) fn valid_id(id: &Value) -> bool {
    id.as_i64().is_some_and(|n| i32::try_from(n).is_ok())
        || id.as_str().is_some_and(|s| !s.is_empty())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Snapshot {
    status: String,
    error: String,
    changes: Vec<Change>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    id: Value,
    state: String,
    reason: String,
}

#[derive(Clone, Debug, PartialEq)]
enum Delivery {
    Queued,
    Blocked(String),
    Confirming,
}

/// A read-only status projection for one JotScript resource. Omit it from
/// serialized models and start each new owner offline until verified.
#[derive(Clone, Debug, PartialEq)]
pub struct WireStatus {
    status: String,
    error: Option<String>,
    changes: HashMap<Value, Delivery>,
}

impl Default for WireStatus {
    fn default() -> Self {
        Self {
            status: "offline".into(),
            error: None,
            changes: HashMap::new(),
        }
    }
}

fn invalid() -> Fault {
    Fault::new(
        "invalid-wire-status",
        "Expected delivery status for one session resource.",
    )
}

impl WireStatus {
    pub(crate) fn parse(values: Value) -> Result<Self, Fault> {
        // Match the durable queue plus one foreground receipt. Require map
        // shapes explicitly since serde also accepts positional structs.
        const QUEUE_LIMIT: usize = 64;
        if !values["changes"]
            .as_array()
            .is_some_and(|rows| rows.len() <= QUEUE_LIMIT + 1 && rows.iter().all(Value::is_object))
        {
            return Err(invalid());
        }
        let Snapshot {
            status,
            error,
            changes,
        } = serde_json::from_value(values).map_err(|_| invalid())?;
        let message = |s: &str| !s.trim().is_empty() && s.encode_utf16().count() <= 1024;
        if !matches!(
            status.as_str(),
            "offline" | "connecting" | "live" | "saving" | "error"
        ) || (!error.is_empty() && !message(&error))
        {
            return Err(invalid());
        }
        let mut entries = HashMap::with_capacity(changes.len());
        let mut confirming = false;
        let strings = changes.first().is_some_and(|row| row.id.is_string());
        for Change { id, state, reason } in changes {
            if !valid_id(&id)
                || id.is_string() != strings
                || id.as_str().is_some_and(|s| s.len() > 128)
            {
                return Err(invalid());
            }
            let entry = match state.as_str() {
                "queued" if reason.is_empty() => Delivery::Queued,
                "blocked" if message(&reason) => Delivery::Blocked(reason),
                "confirming" if !confirming && reason.is_empty() => {
                    confirming = true;
                    Delivery::Confirming
                }
                _ => return Err(invalid()),
            };
            if entries.insert(id, entry).is_some() {
                return Err(invalid());
            }
        }
        if !confirming && entries.len() > QUEUE_LIMIT {
            return Err(invalid());
        }
        Ok(Self {
            status,
            error: (!error.is_empty()).then_some(error),
            changes: entries,
        })
    }

    pub fn check_ids(&self, kind: &str) -> Result<(), Fault> {
        let strings = match kind {
            "Int" => false,
            "String" => true,
            _ => return Err(invalid()),
        };
        if self.changes.keys().all(|key| key.is_string() == strings) {
            Ok(())
        } else {
            Err(Fault::new(
                "invalid-wire-status",
                format!("Expected {kind} change IDs."),
            ))
        }
    }

    pub fn status(&self) -> String {
        self.status.clone()
    }
    pub fn connected(&self) -> bool {
        matches!(self.status.as_str(), "live" | "saving")
    }
    pub fn error(&self) -> Option<String> {
        self.error.clone()
    }
    pub fn pending_count(&self) -> i32 {
        self.changes.len() as i32
    }
    pub fn pending(&self, id: &Value) -> bool {
        self.changes.contains_key(id)
    }
    pub fn queued(&self, id: &Value) -> bool {
        self.changes.get(id) == Some(&Delivery::Queued)
    }
    pub fn blocked(&self, id: &Value) -> bool {
        matches!(self.changes.get(id), Some(Delivery::Blocked(_)))
    }
    pub fn confirming(&self, id: &Value) -> bool {
        self.changes.get(id) == Some(&Delivery::Confirming)
    }
    pub fn reason(&self, id: &Value) -> Option<String> {
        match self.changes.get(id) {
            Some(Delivery::Blocked(reason)) => Some(reason.clone()),
            _ => None,
        }
    }
}
