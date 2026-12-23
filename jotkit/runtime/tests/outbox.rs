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

#[test]
fn manual_staging_and_restart_do_not_create_delivery_permission() {
    let pending = json!({"request":"lost","draft":{"id":"x","text":"first"}});
    let old = step(&json!([]), "pending", json!({"pending":pending}));
    assert_eq!(
        old["manual"],
        json!({"request":"lost","command":{"text":"first"}})
    );
    assert!(old["next"].is_null());
    assert!(old["body"].is_null());
    let stage = |id: &str, text: &str, key: &str| {
        step(
            &json!([]),
            "stage",
            json!({
                "pending":pending,"request":key,"command":{"text":text},"draft":{"id":id,"text":text}
            }),
        )
    };
    assert_eq!(stage("x", "first", "new")["manual"], old["manual"]);
    assert_eq!(stage("x", "second", "new")["manual"]["request"], "new");
    assert_eq!(stage("y", "first", "new")["ok"], false);
    assert_eq!(stage("x", "second", "lost")["ok"], false);
    assert_eq!(
        step(
            &json!([]),
            "stage",
            json!({"pending":pending,"request":"new",
        "draft":pending["draft"],"command":{"text":"stale"}})
        )["ok"],
        false
    );
    let enqueue = |id: &str, key: &str| {
        step(
            &json!([]),
            "enqueue",
            json!({"draft":{"id":id,"text":"local"},"request":key,"pending":pending}),
        )
    };
    assert_eq!(enqueue("x", "new")["ok"], false);
    assert_eq!(enqueue("other", "lost")["ok"], false);
    let queue = enqueue("other", "new")["items"].clone();
    assert_eq!(queue.as_array().unwrap().len(), 1);
    assert_eq!(
        step(
            &queue,
            "stage",
            json!({"draft":{"id":"other","text":"local"},
        "command":{"text":"local"},"request":"third"})
        )["ok"],
        false
    );
    assert_eq!(
        step(&queue, "pending", json!({"pending":pending}))["items"],
        queue
    );
}

#[test]
fn manual_recovery_requires_an_exact_answer_and_an_installed_revision() {
    let pending = json!({"request":"original","draft":{"id":"x","text":"first"}});
    let check = |receipt: Value, observed: Value| {
        step(
            &json!([]),
            "recover",
            json!({
                "request":"original","pending":pending,"observed":observed,"receipt":receipt
            }),
        )
    };
    let ack = json!({"applied":true,"cursor":4});
    for seen in [Value::Null, json!(3)] {
        assert_eq!(check(ack.clone(), seen)["status"], "refresh");
    }
    for seen in [4, 5] {
        assert_eq!(check(ack.clone(), json!(seen))["status"], "done");
    }
    assert_eq!(
        check(json!({"applied":false,"cursor":4}), json!(4))["status"],
        "wait"
    );
    assert_eq!(
        check(
            json!({"error":{"code":"invalid","message":"Review draft"}}),
            json!(4)
        )["status"],
        "refused"
    );
    for bad in [
        json!({}),
        json!({"applied":true,"cursor":0}),
        json!({"applied":1,"cursor":4}),
        json!({"applied":true,"cursor":9007199254740992_u64}),
        json!({"applied":true,"cursor":4,"error":{"code":"no","message":"ambiguous"}}),
        json!({"error":{"code":"no"}}),
    ] {
        assert_eq!(check(bad, json!(4))["ok"], false);
    }
    assert_eq!(check(ack.clone(), json!(-1))["ok"], false);
    assert_eq!(
        step(
            &json!([]),
            "recover",
            json!({"request":"retired","pending":pending,"receipt":ack,"observed":4})
        )["ok"],
        false
    );
    for (request, applied, draft, expected) in [
        ("original", true, pending["draft"].clone(), true),
        ("original", false, pending["draft"].clone(), false),
        ("original", true, json!({"id":"x","text":"later"}), false),
        ("original", true, Value::Null, false),
    ] {
        let result = step(
            &json!([]),
            "settle",
            json!({"pending":pending,"request":request,"draft":draft,"applied":applied}),
        );
        assert_eq!(result["clearDraft"], expected);
        assert_eq!(result["items"], json!([]));
    }
    let late = step(
        &json!([]),
        "settle",
        json!({"pending":pending,"request":"retired","draft":pending["draft"],"applied":true}),
    );
    assert_eq!(late["ok"], false);
    assert!(late.get("clearDraft").is_none());
}

#[test]
fn malformed_saved_manual_intent_cannot_create_a_receipt_body() {
    for pending in [
        json!(null),
        json!({"request":"with/slash","draft":{"id":"a","text":"old"}}),
        json!({"request":"ok","draft":{"text":"missing id"}}),
        json!({"request":"ok","draft":{"id":"a","text":4}}),
        json!({"request":"ok","draft":{"id":"a","text":"old"},"command":{"text":"new"}}),
    ] {
        let result = step(&json!([]), "pending", json!({"pending":pending}));
        assert_eq!(result["ok"], false);
        assert!(result.get("manual").is_none());
    }
}

#[test]
fn manual_success_checks_the_exact_post_image_and_rejects_ambiguous_replies() {
    let check = |reply: Value| {
        step(
            &json!([]),
            "verify",
            json!({
                "request":"online", "pending":{"request":"online","draft":{"id":"x","text":"saved"}},
                "reply":reply
            }),
        )
    };
    let error = json!({"code":"denied","message":"Review your edits"});
    assert_eq!(check(json!({"error":error}))["status"], "refused");
    let ok = check(json!({"cursor":5,"value":["saved"]}));
    assert_eq!(ok["status"], "done");
    assert_eq!(ok["cursor"], 5);
    for invalid in [
        json!({"cursor":5,"value":["unrelated"]}),
        json!({"value":["saved"]}),
        json!({"error":error,"value":["saved"],"cursor":5}),
        json!({"error":{"code":"denied"}}),
    ] {
        assert_eq!(check(invalid)["ok"], false);
    }
}
