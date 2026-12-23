//! Transport facts are session-bound inputs. They must never replay an
//! action, settle a write or publish half an update to another screen.
use jotkit::resource::{Boundary, Lifetime, Loader, Mutation, Reads};
use jotkit::{json, Fault, Model, Session, SessionGroup, Value, WireStatus};
use serde::{Deserialize, Serialize};

#[derive(Clone, Default, Serialize, Deserialize)]
struct Editor {
    #[serde(skip)]
    wire: WireStatus,
    #[serde(skip)]
    label: String,
}

impl Model for Editor {
    const SCHEMA: &'static str = "editor";
    const REQUIRES_SESSION: bool = true;

    fn replace_wire_status(&mut self, resource: &str, status: WireStatus) -> Result<(), Fault> {
        match resource {
            "live.board" => status.check_ids("Int")?,
            "live.notes" => status.check_ids("String")?,
            _ => return Err(Fault::new("unknown-wire-resource", resource)),
        }
        self.wire = status;
        Ok(())
    }

    fn replace_props(&mut self, props: Value) -> Result<(), Fault> {
        self.label = jotkit::decode(props["label"].clone())?;
        Ok(())
    }

    fn render(&self) -> Result<Value, Fault> {
        if self.label == "refuse" {
            return Err(Fault::new("refused-frame", "Test"));
        }
        let w = &self.wire;
        let summary = json!({
            "status":w.status(), "live":w.connected(), "error":w.error(),
            "count":w.pending_count(), "label":self.label, "pending":w.pending(&json!(1)),
            "numeric":w.queued(&json!(1)), "text":w.queued(&json!("1")),
            "blocked":w.blocked(&json!(2)), "reason":w.reason(&json!(2)),
            "confirming":w.confirming(&json!(3))
        });
        Ok(json!({"jotl":"0.6","children":[
            {"tag":"text","content":[summary.to_string()]},
            {"tag":"button","on":{"press":{"action":"publish"}}}
        ]}))
    }

    fn render_with(&self, reads: &mut Reads) -> Result<Value, Fault> {
        reads.read::<String, String>(
            &mut Boundary::default(),
            Loader::new("live.board", "api.load", json!([]), Lifetime::Session),
        );
        self.render()
    }

    fn call(&mut self, name: &str, _: &[Value]) -> Result<(), Fault> {
        Err(Fault::unknown(name))
    }

    fn launch(&mut self, _: &str, _: &[Value]) -> Result<Option<Mutation>, Fault> {
        Ok(Some(Mutation::replace::<String, String>(
            "live.board",
            "api.save",
            json!([]),
        )))
    }
}

fn summary(frame: &Value) -> Value {
    assert_eq!(frame["ok"], true, "{frame}");
    assert!(frame.get("wire").is_none());
    serde_json::from_str(frame["view"]["children"][0]["content"][0].as_str().unwrap()).unwrap()
}

fn open() -> (Session<Editor>, Value) {
    let mut editor = Session::new().unwrap();
    let frame = editor.request(json!({"op":"session","active":true,"revision":0}));
    (editor, frame)
}

fn update(frame: &Value) -> Value {
    json!({"op":"wireStatus","revision":frame["revision"],"generation":frame["session"]["generation"],
        "resource":"live.board","values":{"status":"live","error":"","changes":[]}})
}

fn change(id: i32) -> Value {
    json!({"state":"queued","id":id,"reason":""})
}

#[test]
fn connection_states_project_only_revalidated_activity_and_keep_the_pending_read() {
    let (mut editor, mut frame) = open();
    let reads = frame["reads"].clone();
    for state in ["offline", "connecting", "live", "saving", "error"] {
        let mut msg = update(&frame);
        msg["values"]["status"] = json!(state);
        if state == "error" {
            msg["values"]["error"] = json!("Check storage.");
        }
        frame = editor.request(msg);
        let view = summary(&frame);
        assert_eq!(view["status"], state);
        assert_eq!(view["live"], matches!(state, "live" | "saving"));
        assert_eq!(
            view["error"].as_str(),
            (state == "error").then_some("Check storage.")
        );
        assert_eq!(reads, frame["reads"]);
    }
    let mut msg = update(&frame);
    msg["values"]["changes"] = json!([change(1),
        {"state":"blocked","id":2,"reason":"Choose a venue."},
        {"state":"confirming","id":3,"reason":""}]);
    msg["props"] = json!({"label":"Program"});
    let fresh = editor.request(msg.clone());
    assert_eq!(
        summary(&fresh),
        json!({"status":"live","live":true,"error":null,"count":3,
        "label":"Program","pending":true,"numeric":true,"text":false,"blocked":true,
        "reason":"Choose a venue.","confirming":true})
    );
    assert_eq!(editor.request(msg)["error"]["code"], "stale-event");
    let mut notes = update(&fresh);
    notes["resource"] = json!("live.notes");
    notes["values"]["changes"] = json!([{"state":"queued","id":"1","reason":""}]);
    let view = summary(&editor.request(notes));
    assert_eq!(view["text"], true);
    assert_eq!(view["numeric"], false);
    assert_eq!(view["label"], "Program");
    assert_eq!(view["reason"], Value::Null);
}

#[test]
fn malformed_or_inconsistent_status_never_changes_the_frame() {
    let (mut editor, frame) = open();
    let mut msg = update(&frame);
    for bad in [
        json!(null),
        json!({}),
        json!({"label":"refuse"}),
        json!({"label":7}),
        json!(["Valid label"]),
    ] {
        msg["props"] = bad;
        assert_eq!(editor.request(msg.clone())["ok"], false);
    }
    msg["props"] = json!({"label":"Must not leak"});
    for invalid in ["board", "live.board.extra", "other.board"] {
        msg["resource"] = json!(invalid);
        assert_eq!(editor.request(msg.clone())["ok"], false);
    }
    msg["resource"] = json!("live.board");
    for invalid in [
        json!(["live", "", []]),
        json!({"status":"live","changes":[]}),
        json!({"status":"unknown","error":"","changes":[]}),
        json!({"status":"live","error":"","changes":[],"command":"save"}),
        json!({"status":"live","error":"📗".repeat(513),"changes":[]}),
    ] {
        msg["values"] = invalid;
        assert_eq!(editor.request(msg.clone())["ok"], false);
    }
    msg["values"] = update(&frame)["values"].clone();
    for changes in [
        json!([change(1), change(1)]),
        json!([{"id":1,"state":"confirming","reason":""},{"id":2,"state":"confirming","reason":""}]),
        json!([{"id":1,"state":"blocked","reason":" "}]),
        json!([{"id":1,"state":"blocked","reason":"a".repeat(1025)}]),
        json!([{"id":1,"state":"queued","reason":"Do not send"}]),
        json!([{"id":1,"state":"sent","reason":""}]),
        json!([{"id":1,"state":"queued","reason":"","token":"invalid"}]),
        json!([{"id":"1","state":"queued","reason":""}]),
        json!([{"id":2147483648_i64,"state":"queued","reason":""}]),
        json!([[1, "queued", ""]]),
        json!((0..65).map(change).collect::<Vec<_>>()),
    ] {
        msg["values"]["changes"] = changes;
        assert_eq!(editor.request(msg.clone())["ok"], false, "{msg}");
    }
    assert_eq!(editor.request(json!({"op":"view"})), frame);
    let mut full: Vec<_> = (0..64).map(change).collect();
    full.push(json!({"id":64,"state":"confirming","reason":""}));
    msg["values"]["changes"] = json!(full);
    assert_eq!(summary(&editor.request(msg))["count"], 65);
}

#[test]
fn text_ids_cannot_alias_numeric_keys_or_exceed_the_queue_id_budget() {
    let (mut editor, frame) = open();
    let mut msg = update(&frame);
    msg["resource"] = json!("live.notes");
    msg["values"]["changes"] = json!([{"state":"queued","id":"1","reason":""}]);
    for invalid in [
        json!(1),
        json!(null),
        json!(true),
        json!(""),
        json!("é".repeat(65)),
    ] {
        msg["values"]["changes"][0]["id"] = invalid;
        assert_eq!(
            editor.request(msg.clone())["error"]["code"],
            "invalid-wire-status"
        );
    }
    msg["values"]["changes"][0]["id"] = json!("é".repeat(64));
    assert_eq!(summary(&editor.request(msg))["count"], 1);
}

#[test]
fn changing_status_during_a_write_preserves_its_token_and_does_not_acknowledge_it() {
    let (mut editor, start) = open();
    let ready = editor
        .request(json!({"op":"resolve","request":start["reads"][0]["request"],"value":"board"}));
    let writing = editor.request(json!({"op":"press","revision":ready["revision"],"event":0}));
    let request = writing["writes"][0]["request"].clone();
    assert!(request.is_string(), "{writing}");
    let mut msg = update(&writing);
    msg["values"]["status"] = json!("saving");
    msg["props"] = json!({"label":"Checking"});
    let next = editor.request(msg);
    assert_eq!(summary(&next)["label"], "Checking");
    assert_eq!(next["writes"], writing["writes"]);
    let done = editor.request(json!({"op":"confirm","request":request,"value":"next"}));
    assert_eq!(summary(&done)["status"], "saving");
    assert_eq!(done["writes"], Value::Null);
}

#[test]
fn inactive_or_replaced_group_cannot_install_status_even_with_current_revision() {
    let mut group = SessionGroup::new();
    let first = group.mount::<Editor>("home").unwrap();
    let login = |g: &mut SessionGroup, f: &Value| {
        g.request(json!({
            "op":"session","active":true,"revision":f["revision"]
        }))
    };
    let initial = login(&mut group, &first);
    let mounted = group.mount::<Editor>("late").unwrap();
    let old = &initial["session"]["generation"];
    assert_ne!(*old, mounted["screens"]["late"]["session"]["generation"]);
    let send = |g: &mut SessionGroup, f: &Value| {
        let mut msg = update(&f["screens"]["late"]);
        msg["generation"] = old.clone();
        msg["props"] = json!({"label":"Private"});
        g.request(json!({"op":"screen","screen":"late","message":msg}))
    };
    let active = send(&mut group, &mounted);
    assert_eq!(summary(&active["screens"]["late"])["label"], "Private");
    assert_eq!(active["screens"]["home"], mounted["screens"]["home"]);
    let fresh = login(&mut group, &active);
    assert_eq!(summary(&fresh["screens"]["late"])["label"], "");
    assert_eq!(summary(&fresh["screens"]["late"])["status"], "offline");
    assert_eq!(
        send(&mut group, &fresh)["error"]["code"],
        "stale-wire-status"
    );
    assert_eq!(group.request(json!({"op":"view"})), fresh);
    let reset = group.request(json!({"op":"reset"}));
    assert_eq!(
        send(&mut group, &reset)["error"]["code"],
        "session-required"
    );
}
