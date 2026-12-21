#![cfg(feature = "observe-preview")]

use jotkit::{
    json,
    outbox::{request, retry_ms, Decision, Policy},
    Value,
};

// A deliberately small non-Fieldday policy. The runtime never needs a
// festival account, board schema or application-specific command kind.
struct Notes;
impl Policy for Notes {
    fn intent(scope: &str, draft: &Value) -> Result<(String, Value), &'static str> {
        Ok((
            draft["id"].as_str().unwrap_or_default().into(),
            json!({"scope":scope,"text":draft["text"]}),
        ))
    }
    fn validate(scope: &str, _id: &str, cmd: &Value) -> bool {
        cmd["scope"] == scope && cmd["text"].is_string() && cmd.as_object().unwrap().len() == 2
    }
    fn payload(command: &Value) -> Value {
        json!({"text":command["text"]})
    }
    fn needs_snapshot(_: &Value) -> bool {
        true
    }
    fn events(value: &Value) -> Option<&[Value]> {
        value.as_array().map(Vec::as_slice)
    }
    fn inspect(_: &Value, _: &[Value], draft: &Value) -> Result<Decision, &'static str> {
        match draft.as_str() {
            Some("block") => Ok(Decision::Block("Review change".into())),
            Some("merge") => Ok(Decision::Replace(
                json!({"scope":"notes","text":"combined"}),
            )),
            Some("same") => Ok(Decision::Done),
            _ => Ok(Decision::Send),
        }
    }
    fn confirms(command: &Value, values: &[Value]) -> bool {
        values.contains(&command["text"])
    }
}

fn step(items: &Value, action: &str, mut args: Value) -> Value {
    args["scope"] = json!("notes");
    args["action"] = json!(action);
    args["items"] = items.clone();
    request::<Notes>(&args)
}

fn item(i: usize) -> Value {
    json!({"id":i.to_string(),"request":format!("r-{i}"),"command":{"scope":"notes","text":"draft"}})
}

fn receipt() -> Value {
    json!({"request":"r-1","snapshot":{"cursor":3,"value":[]},"receipt":{"applied":false,"cursor":3}})
}

#[test]
fn recovery_checks_shape_scope_duplicate_keys_and_explicit_block_state() {
    let valid = item(1);
    let mut wrong = valid.clone();
    wrong["command"]["scope"] = json!("another");
    let mut same_id = item(2);
    same_id["id"] = valid["id"].clone();
    let mut same_request = item(2);
    same_request["request"] = valid["request"].clone();
    for rows in [
        json!([wrong]),
        json!([valid, same_id]),
        json!([valid, same_request]),
        json!([["1", "r-1", valid["command"]]]),
        json!({"bad":"row"}),
    ] {
        assert_eq!(step(&rows, "read", json!({}))["ok"], false);
    }
    for value in [Value::Null, json!(""), json!("  "), json!("🧭".repeat(513))] {
        let mut corrupt = item(1);
        corrupt["reason"] = value;
        assert_eq!(step(&json!([corrupt]), "read", json!({}))["ok"], false);
    }
    let mut blocked = item(1);
    blocked["reason"] = json!("needs attention");
    let read = step(&json!([blocked, item(2)]), "read", json!({}));
    assert_eq!(read["next"], item(2));
    assert_eq!(
        read["body"],
        json!({"request":"r-2","command":{"text":"draft"}})
    );
    assert_eq!(step(&read["items"], "receipt", receipt())["ok"], false);
}

#[test]
fn bounded_rows_bytes_refusal_space_and_retry_schedule() {
    let mut rows: Vec<_> = (1..=64).map(item).collect();
    assert_eq!(step(&json!(rows), "read", json!({}))["ok"], true);
    assert_eq!(
        step(
            &json!(rows),
            "enqueue",
            json!({"request":"extra","draft":{"id":"extra","text":"note"}})
        )["ok"],
        false
    );
    rows[0]["command"]["text"] = json!("🧭".repeat(16384));
    assert_eq!(step(&json!([rows[0]]), "read", json!({}))["ok"], false);
    for row in &mut rows {
        row["command"]["text"] = json!("x".repeat(4000));
        row["reason"] = json!("x".repeat(1024));
    }
    assert_eq!(step(&json!(rows), "read", json!({}))["ok"], true);
    rows[0]["command"]["text"] = json!("more".repeat(2000));
    assert_eq!(step(&json!(rows), "read", json!({}))["ok"], false);
    assert_eq!(
        [0, 1, 2, 5, u64::MAX].map(|n| retry_ms(n, 1000)),
        [1000, 2000, 4000, 30000, 30000]
    );
}

#[test]
fn receipt_supersedes_snapshot_but_a_changed_head_cannot_authorize_a_noop() {
    let rows = json!([item(1), item(2)]);
    let mut args = receipt();
    args["draft"] = json!("same");
    args["receipt"]["cursor"] = json!(4);
    assert_eq!(step(&rows, "receipt", args.clone())["ok"], false);
    args["receipt"]["applied"] = json!(true);
    let saved = step(&rows, "receipt", args.clone());
    assert_eq!(saved["cursor"], 4);
    assert_eq!(saved["next"], item(2));
    assert_eq!(step(&saved["items"], "receipt", args.clone())["ok"], false);
    for cursor in [0, 2, 1u64 << 53] {
        args["receipt"]["cursor"] = json!(cursor);
        assert_eq!(step(&rows, "receipt", args.clone())["ok"], false);
    }
}

#[test]
fn rebases_require_fresh_identity_and_late_replies_cannot_settle_them() {
    let rows = json!([item(1), item(2)]);
    let mut args = receipt();
    args["draft"] = json!("merge");
    for bad in ["r-1", "r-2", ""] {
        args["fresh"] = json!(bad);
        assert_eq!(step(&rows, "receipt", args.clone())["ok"], false);
    }
    args["fresh"] = json!("r-3");
    let next = step(&rows, "receipt", args);
    assert_eq!(next["status"], "replace");
    assert_eq!(next["body"]["command"]["text"], "combined");
    let mut ack = json!({"request":"r-1","after":3,"reply":{"cursor":4,"value":["combined"]}});
    assert_eq!(step(&next["items"], "commit", ack.clone())["ok"], false);
    ack["request"] = json!("r-3");
    assert_eq!(step(&next["items"], "commit", ack)["next"], item(2));
    let mut blocked = receipt();
    blocked["draft"] = json!("block");
    let outcome = step(&rows, "receipt", blocked);
    assert_eq!(outcome["items"][0]["reason"], "Review change");
    assert_eq!(outcome["next"], item(2));
    assert_eq!(step(&rows, "clear", json!({}))["items"], json!([]));
}
