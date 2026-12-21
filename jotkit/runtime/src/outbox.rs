//! Durable offline delivery decisions for trusted JotWire hosts.
//!
//! The input is the *last durably stored* queue. A successful transition
//! proposes a replacement. Hosts must atomically persist it before exposing
//! it or dispatching the next item. Network replies are data, never actions.
//! An authenticated host owns cancellation, exclusive storage and the watch.
use crate::{json, Value};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

type Result<T> = std::result::Result<T, &'static str>;
const MAX_ROWS: usize = 64;
const ROW_BYTES: usize = 65536;
const QUEUE_BYTES: usize = 256 * 1024;
const REASON_UNITS: usize = 1024;
const MAX_CURSOR: u64 = (1 << 53) - 1;

/// Application policy shared by all transports. Never persist the board.
/// Validate restored commands as strictly as newly projected ones.
pub trait Policy {
    fn intent(scope: &str, draft: &Value) -> Result<(String, Value)>;
    fn validate(scope: &str, id: &str, command: &Value) -> bool;
    fn payload(command: &Value) -> Value;
    fn needs_snapshot(command: &Value) -> bool;
    fn events(value: &Value) -> Option<&[Value]>;
    fn inspect(command: &Value, events: &[Value], draft: &Value) -> Result<Decision>;
    fn confirms(command: &Value, events: &[Value]) -> bool;
}

#[derive(Debug, PartialEq)]
pub enum Decision {
    Send,
    Done,
    Block(String),
    Replace(Value),
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Item {
    id: String,
    request: String,
    command: Value,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "reason"
    )]
    reason: Option<String>,
}

// Only an absent reason means runnable. A corrupt null is not permission
// to resume a previously refused write.
fn reason<'de, D: serde::Deserializer<'de>>(d: D) -> std::result::Result<Option<String>, D::Error> {
    String::deserialize(d).map(Some)
}

fn valid_reason(text: &str) -> bool {
    !text.trim().is_empty() && text.encode_utf16().count() <= REASON_UNITS
}

fn token(text: &str, extra: &[u8], limit: usize) -> bool {
    (1..=limit).contains(&text.len())
        && text
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || extra.contains(&b))
}

fn validate<P: Policy>(scope: &str, rows: &[Item]) -> Result<()> {
    if rows.len() > MAX_ROWS {
        return Err("Outbox is full");
    }
    let mut ids = BTreeSet::new();
    let mut requests = BTreeSet::new();
    // Reserve space for a refusal on every row separately. Otherwise a full
    // store could never mark a conflict and continue to the next command.
    let mut bytes = br#"{"version":1,"items":[]}"#.len() + rows.len().saturating_sub(1);
    for item in rows {
        if !token(&item.id, b"._:/-", 128)
            || !token(&item.request, b"-", 128)
            || !ids.insert(&item.id)
            || !requests.insert(&item.request)
            || item.reason.as_ref().is_some_and(|s| !valid_reason(s))
            || !item.command.is_object()
            || !P::validate(scope, &item.id, &item.command)
        {
            return Err("Invalid outbox item");
        }
        let size = json!({"id":item.id,"request":item.request,"command":item.command})
            .to_string()
            .len();
        bytes += size;
        if size > ROW_BYTES || bytes > QUEUE_BYTES {
            return Err("Outbox exceeds storage budget");
        }
    }
    Ok(())
}

fn cursor(value: &Value) -> Option<u64> {
    value.as_u64().filter(|c| (1..=MAX_CURSOR).contains(c))
}

fn head(rows: &[Item]) -> Option<usize> {
    rows.iter().position(|r| r.reason.is_none())
}

fn refusal(value: &Value) -> Result<(&str, &str)> {
    let code = value["code"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or("Invalid refusal")?;
    let reason = value["message"]
        .as_str()
        .filter(|s| valid_reason(s))
        .ok_or("Invalid refusal")?;
    Ok((code, reason))
}

fn receipt<P: Policy>(msg: &Value, item: &Item) -> Result<(Decision, Option<u64>)> {
    let answer = &msg["receipt"];
    if let Some(error) = answer.get("error") {
        let (_, reason) = refusal(error)?;
        return Ok((Decision::Block(reason.into()), None));
    }
    let applied = answer["applied"].as_bool().ok_or("Invalid receipt")?;
    let watermark = cursor(&answer["cursor"]).ok_or("Invalid receipt")?;
    let snap = &msg["snapshot"];
    let (version, events) = if snap.is_null() && !P::needs_snapshot(&item.command) {
        (None, &[][..])
    } else {
        (
            Some(cursor(&snap["cursor"]).ok_or("Invalid snapshot")?),
            P::events(&snap["value"]).ok_or("Invalid snapshot")?,
        )
    };
    if version.is_some_and(|v| watermark < v) {
        return Err("Invalid receipt");
    }
    // The service matches owner, request AND body. A later state can differ
    // from the accepted edit and must never be used to infer a missing receipt.
    if applied {
        return Ok((Decision::Done, Some(watermark)));
    }
    if version.is_some_and(|v| v < watermark) {
        // Even a local no-op could be wrong if the board advanced while we
        // checked the receipt. Read both again under the same request.
        return Err("Obsolete snapshot");
    }
    let decision = P::inspect(&item.command, events, &msg["draft"])?;
    Ok((decision, Some(watermark)))
}

fn commit<P: Policy>(msg: &Value, item: &Item) -> Result<Option<(Decision, Option<u64>)>> {
    let reply = &msg["reply"];
    let after = cursor(&msg["after"]).ok_or("Missing receipt cursor")?;
    if let Some(error) = reply.get("error") {
        let (code, reason) = refusal(error)?;
        return Ok(if code == "stale-version" {
            None
        } else {
            Some((Decision::Block(reason.into()), None))
        });
    }
    let version = cursor(&reply["cursor"])
        .filter(|v| *v > after)
        .ok_or("Invalid commit confirmation")?;
    let events = P::events(&reply["value"]).ok_or("Invalid commit confirmation")?;
    if !P::confirms(&item.command, events) {
        return Err("Invalid commit confirmation");
    }
    Ok(Some((Decision::Done, Some(version))))
}

/// A bounded backoff for transient transport failures. The adapter owns
/// the timer and cancels it when a watch is retired.
pub fn retry_ms(failures: u64, base_ms: u64) -> u64 {
    (base_ms.clamp(1, 30000) << failures.min(15)).min(30000)
}

/// Preview JSON ABI. Only a trusted host can choose a local action. No
/// changes are retained in the screen session or its persisted view.
pub fn request<P: Policy>(message: &Value) -> Value {
    transition::<P>(message).unwrap_or_else(|error| json!({"ok":false,"error":error}))
}

fn transition<P: Policy>(msg: &Value) -> Result<Value> {
    let scope = msg["scope"]
        .as_str()
        .filter(|s| token(s, b"._:/-", 256))
        .ok_or("Invalid scope")?;
    let action = msg["action"].as_str().ok_or("Missing outbox action")?;
    // Serde structs can also deserialize positionally from arrays. A broken
    // saved row must never turn into a runnable command by position alone.
    if msg["items"]
        .as_array()
        .is_none_or(|rows| rows.len() > MAX_ROWS || !rows.iter().all(Value::is_object))
    {
        return Err("Invalid outbox");
    }
    let mut rows: Vec<Item> =
        serde_json::from_value(msg["items"].clone()).map_err(|_| "Invalid outbox")?;
    validate::<P>(scope, &rows)?;
    let mut result = json!({"ok":true, "status":"ready"});
    match action {
        "read" => {}
        "retry" => {
            let failures = msg["failures"].as_u64().ok_or("Invalid failure count")?;
            let base = msg["baseMs"].as_u64().unwrap_or(1000);
            result["delayMs"] = json!(retry_ms(failures, base));
        }
        "clear" => rows.clear(),
        "remove" => {
            let id = msg["id"].as_str().ok_or("Missing item id")?;
            rows.retain(|row| row.id != id);
        }
        "enqueue" => {
            let (id, command) = P::intent(scope, &msg["draft"])?;
            let request = msg["request"]
                .as_str()
                .ok_or("Missing request id")?
                .to_owned();
            rows.push(Item {
                id,
                command,
                request,
                reason: None,
            });
            validate::<P>(scope, &rows)?;
        }
        "receipt" | "commit" => {
            let i = head(&rows).ok_or("No pending delivery")?;
            let item = &rows[i];
            if msg["request"] != item.request {
                return Err("Retired delivery");
            }
            let outcome = if action == "receipt" {
                Some(receipt::<P>(msg, item)?)
            } else {
                commit::<P>(msg, item)?
            };
            if let Some((decision, version)) = outcome {
                if let Some(v) = version {
                    result["cursor"] = json!(v);
                }
                result["status"] = match decision {
                    Decision::Send => json!("send"),
                    Decision::Done => {
                        rows.remove(i);
                        json!("done")
                    }
                    Decision::Block(reason) => {
                        if !valid_reason(&reason) {
                            return Err("Invalid refusal");
                        }
                        result["reason"] = json!(reason);
                        rows[i].reason = Some(reason);
                        json!("blocked")
                    }
                    Decision::Replace(command) => {
                        let request = msg["fresh"].as_str().ok_or("Missing replacement request")?;
                        if request == item.request {
                            return Err("Reused request id");
                        }
                        rows[i].request = request.into();
                        rows[i].command = command;
                        validate::<P>(scope, &rows)?;
                        json!("replace")
                    }
                };
            } else {
                // A stale-version refusal may race another writer. Recheck
                // the old request from scratch before constructing a new one.
                result["status"] = json!("retry");
            }
        }
        _ => return Err("Unknown outbox action"),
    }
    let next = head(&rows).map(|i| &rows[i]);
    result["next"] = json!(next);
    result["body"] = next.map_or(
        Value::Null,
        |r| json!({"request":r.request,"command":P::payload(&r.command)}),
    );
    result["needsSnapshot"] = json!(next.is_some_and(|r| P::needs_snapshot(&r.command)));
    result["items"] = json!(rows);
    Ok(result)
}
