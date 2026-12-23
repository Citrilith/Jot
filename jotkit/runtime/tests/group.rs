//! Shared declarations cross model boundaries. Every event, draft and
//! suspended action still belongs to the root that created it.
use jotkit::resource::{Boundary, Lifetime, Loader, Mutation, Reads, WriteReply};
use jotkit::{json, Fault, Model, SessionGroup, Value};
use serde::{Deserialize, Serialize};

const KEY: &str = "account.name";
const NORMAL: u8 = 0;
const LOCAL: u8 = 1;
const OTHER: u8 = 2;
const INCOMPATIBLE: u8 = 3;
const REJECT_VALUE: u8 = 4;
const DEPENDENT: u8 = 5;
const PUBLIC: u8 = 6;
const BROKEN: u8 = 7;

#[derive(Default, Clone, Serialize, Deserialize)]
struct Screen<const MODE: u8> {
    hidden: bool,
    alternate: bool,
    note: String,
}

impl<const MODE: u8> Model for Screen<MODE> {
    const SCHEMA: &'static str = "account";
    const REQUIRES_SESSION: bool = MODE != PUBLIC;
    fn render(&self) -> Result<Value, Fault> {
        self.render_with(&mut Reads::default())
    }

    fn render_with(&self, reads: &mut Reads) -> Result<Value, Fault> {
        if MODE == BROKEN {
            return Err(Fault::new("broken", "private"));
        }
        let mut children = vec![
            json!({"tag":"text","content":[self.note]}),
            json!({"tag":"text","content":[""]}),
        ];
        for action in ["toggle", "key", "write", "edit"] {
            children
                .push(json!({"tag":"button","on":{"press":{"action":action}},"content":[action]}));
        }
        if !self.hidden {
            let mut boundary = Boundary::default();
            let method = if MODE == OTHER { "api.alt" } else { "api.me" };
            let lifetime = if MODE == LOCAL {
                Lifetime::Screen
            } else {
                Lifetime::Session
            };
            let spec = Loader::new(KEY, method, json!([self.alternate]), lifetime);
            let value = if MODE == INCOMPATIBLE {
                reads
                    .read::<i32, String>(&mut boundary, spec)
                    .map(|n| n.to_string())
            } else {
                reads.read::<String, String>(&mut boundary, spec)
            };
            if let Some(value) = value {
                if MODE == REJECT_VALUE && value == "forbidden" {
                    return Err(Fault::new("invalid-peer", "No view."));
                }
                if MODE == DEPENDENT {
                    if let Some(items) = reads.read::<Vec<String>, String>(
                        &mut boundary,
                        Loader::new(
                            "account.list",
                            "api.list",
                            json!([value]),
                            Lifetime::Session,
                        ),
                    ) {
                        children.push(json!({"tag":"text","content":items}));
                    }
                }
                children[1]["content"] = json!([value]);
            }
            if let Some(error) = boundary.error::<String>() {
                children.push(
                    json!({"tag":"button","content":[error],"on":{"press":boundary.retry()}}),
                );
            }
        }
        Ok(json!({"jotl":"0.6","children":children}))
    }

    fn call(&mut self, name: &str, _: &[Value]) -> Result<(), Fault> {
        match name {
            "toggle" => self.hidden = !self.hidden,
            "key" => self.alternate = !self.alternate,
            "edit" => self.note = "draft".into(),
            _ => return Err(Fault::unknown(name)),
        }
        Ok(())
    }

    fn launch(&mut self, name: &str, args: &[Value]) -> Result<Option<Mutation>, Fault> {
        if name != "write" {
            self.call(name, args)?;
            return Ok(None);
        }
        self.note = "pending".into();
        Ok(Some(
            Mutation::replace::<String, String>(KEY, "api.rename", json!(["new"]))
                .then("done", json!({"local":"do not send"})),
        ))
    }

    fn resume(&mut self, name: &str, locals: &Value, reply: WriteReply) -> Result<(), Fault> {
        assert_eq!(name, "done");
        assert_eq!(locals["local"], "do not send");
        self.note = match reply {
            WriteReply::Confirmed(_) => "confirmed",
            WriteReply::Rejected(_) => "declined",
            WriteReply::Uncertain => "uncertain",
            WriteReply::Superseded => "superseded",
        }
        .into();
        Ok(())
    }
}

fn view(app: &mut SessionGroup) -> Value {
    app.request(json!({"op":"view"}))
}

fn login(app: &mut SessionGroup, active: bool) -> Value {
    let v = view(app);
    app.request(json!({"op":"session","revision":v["revision"],"active":active}))
}

fn both() -> (SessionGroup, Value) {
    let mut app = SessionGroup::new();
    app.mount::<Screen<NORMAL>>("a").unwrap();
    app.mount::<Screen<NORMAL>>("b").unwrap();
    let v = login(&mut app, true);
    assert_eq!(v["ok"], true);
    assert_eq!(v["reads"].as_array().unwrap().len(), 1);
    (app, v)
}

fn call(app: &mut SessionGroup, screen: &str, mut message: Value) -> Value {
    message["revision"] = view(app)["screens"][screen]["revision"].clone();
    app.request(json!({"op":"screen","screen":screen,"message":message}))
}

fn press(app: &mut SessionGroup, screen: &str, event: u8) -> Value {
    call(app, screen, json!({"op":"press","event":event}))
}

fn accept(app: &mut SessionGroup, v: &Value, name: &str) -> Value {
    app.request(json!({"op":"resolve","request":v["reads"][0]["request"],"value":name}))
}

fn text<'a>(v: &'a Value, id: &str, index: usize) -> &'a Value {
    &v["screens"][id]["view"]["children"][index]["content"][0]
}

fn ready() -> (SessionGroup, Value) {
    let (mut app, v) = both();
    let v = accept(&mut app, &v, "Sam");
    assert_eq!(v["reads"], json!([]));
    assert_eq!(text(&v, "b", 1), "Sam");
    (app, v)
}

#[test]
fn mount_and_route_only_trusted_session_roots() {
    let mut app = SessionGroup::new();
    assert_eq!(
        app.mount::<Screen<PUBLIC>>("p").unwrap_err().code,
        "no-session-store"
    );
    assert_eq!(
        app.mount::<Screen<NORMAL>>("").unwrap_err().code,
        "invalid-screen"
    );
    let initial = app.mount::<Screen<NORMAL>>("a").unwrap();
    assert_eq!(
        app.mount::<Screen<NORMAL>>("a").unwrap_err().code,
        "invalid-screen"
    );
    assert_eq!(app.unmount("missing").unwrap_err().code, "unknown-screen");
    assert_eq!(initial["reads"], json!([]));
    assert_eq!(press(&mut app, "a", 3)["error"]["code"], "session-required");
    assert_eq!(view(&mut app), initial);
    let current = login(&mut app, true);
    for (op, code) in [
        (
            json!({"op":"press","revision":0,"event":0}),
            "screen-required",
        ),
        (
            json!({"op":"screen","screen":"missing","message":{"op":"view"}}),
            "unknown-screen",
        ),
        (
            json!({"op":"screen","screen":"a","message":{"op":"reset"}}),
            "group-operation",
        ),
        (
            json!({"op":"screen","screen":"a","message":{"op":"save"}}),
            "private-snapshot",
        ),
        (
            json!({"op":"screen","screen":"a","message":{"op":"resolve","request":current["reads"][0]["request"],"value":"wrong"}}),
            "group-operation",
        ),
        (
            json!({"op":"session","revision":initial["revision"],"active":false}),
            "stale-event",
        ),
        (json!({"op":"view","extra":"private"}), "bad-request"),
    ] {
        assert_eq!(app.request(op)["error"]["code"], code);
        assert_eq!(view(&mut app), current);
    }
}

#[test]
fn a_view_or_already_pending_refresh_has_no_effect_on_revisions() {
    let (mut app, v) = both();
    let screen = json!({"op":"screen","screen":"a","message":{"op":"view"}});
    assert_eq!(app.request(screen), v);
    assert_eq!(
        call(&mut app, "b", json!({"op":"refresh","resource":KEY})),
        v
    );
}

#[test]
fn cancel_only_the_last_subscriber_and_expire_old_handles_after_remount() {
    let (mut app, v) = both();
    assert_eq!(press(&mut app, "a", 0)["reads"], v["reads"]);
    assert_eq!(app.unmount("b").unwrap()["reads"], json!([]));
    let current = press(&mut app, "a", 0);
    assert_ne!(current["reads"], v["reads"]);
    assert_eq!(accept(&mut app, &v, "Late")["error"]["code"], "stale-read");
    assert_eq!(view(&mut app), current);
    let joined = app.mount::<Screen<NORMAL>>("b").unwrap();
    assert_eq!(joined["reads"], current["reads"]);
    let stale = json!({"op":"screen","screen":"b","message":{"op":"press","revision":v["screens"]["b"]["revision"],"event":3}});
    assert_eq!(app.request(stale)["error"]["code"], "stale-event");
    assert_eq!(text(&accept(&mut app, &current, "Sam"), "b", 1), "Sam");
}

#[test]
fn late_joiner_sees_the_ready_parent_and_child_in_one_frame() {
    let mut app = SessionGroup::new();
    app.mount::<Screen<DEPENDENT>>("a").unwrap();
    let initial = login(&mut app, true);
    let list = accept(&mut app, &initial, "Sam");
    assert_eq!(list["reads"][0]["args"], json!(["Sam"]));
    let ready =
        app.request(json!({"op":"resolve","request":list["reads"][0]["request"],"value":["One"]}));
    let after = app.mount::<Screen<DEPENDENT>>("b").unwrap();
    assert_eq!(after["reads"], json!([]));
    assert_eq!(after["screens"]["a"], ready["screens"]["a"]);
    assert_eq!(after["screens"]["a"]["view"], after["screens"]["b"]["view"]);
    let refreshing = call(&mut app, "a", json!({"op":"refresh","resource":KEY}));
    let changed = accept(&mut app, &refreshing, "Lee");
    assert_eq!(changed["reads"].as_array().unwrap().len(), 1);
    assert_eq!(changed["reads"][0]["args"], json!(["Lee"]));
    assert!(!changed.to_string().contains("One"));
}

#[test]
fn keys_include_scope_method_arguments_and_group() {
    let (mut app, v) = both();
    let (mut other, second) = both();
    assert_ne!(v["reads"], second["reads"]);
    assert_eq!(
        accept(&mut other, &v, "wrong")["error"]["code"],
        "stale-read"
    );
    let active = press(&mut app, "a", 1);
    assert_eq!(active["reads"].as_array().unwrap().len(), 2);
    let after = accept(&mut app, &v, "Sam");
    assert_eq!(text(&after, "b", 1), "Sam");
    assert_eq!(text(&after, "a", 1), "");
    let shared = press(&mut app, "a", 1);
    assert_eq!(shared["reads"], json!([]));
    assert_eq!(text(&shared, "a", 1), "Sam");
    app.mount::<Screen<LOCAL>>("local1").unwrap();
    app.mount::<Screen<LOCAL>>("local2").unwrap();
    let more = app.mount::<Screen<OTHER>>("other").unwrap();
    assert_eq!(more["reads"].as_array().unwrap().len(), 3);
    assert_eq!(
        more["reads"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|x| x["method"] == "api.me")
            .count(),
        2
    );
    assert_eq!(view(&mut other), second);
}

#[test]
fn every_receiver_must_decode_and_render_before_any_frame_changes() {
    let (mut app, v) = both();
    let staged = app.mount::<Screen<INCOMPATIBLE>>("z").unwrap();
    assert_eq!(
        accept(&mut app, &v, "Sam")["error"]["code"],
        "invalid-reply"
    );
    assert_eq!(view(&mut app), staged);
    app.unmount("z").unwrap();
    let staged = app.mount::<Screen<REJECT_VALUE>>("c").unwrap();
    assert_eq!(
        accept(&mut app, &v, "forbidden")["error"]["code"],
        "invalid-peer"
    );
    assert_eq!(view(&mut app), staged);
    let valid = accept(&mut app, &v, "Sam");
    assert_eq!(text(&valid, "b", 1), "Sam");
    assert_eq!(
        app.mount::<Screen<INCOMPATIBLE>>("z").unwrap_err().code,
        "invalid-reply"
    );
    assert_eq!(view(&mut app), valid);
}

#[test]
fn sharing_stops_a_refresh_and_blocks_a_second_writer() {
    let (mut app, _) = ready();
    let early = call(&mut app, "b", json!({"op":"refresh","resource":KEY}));
    assert_eq!(early["reads"].as_array().unwrap().len(), 1);
    let v = press(&mut app, "a", 2);
    assert_eq!(v["writes"].as_array().unwrap().len(), 1);
    assert_eq!(v["reads"], json!([]));
    assert_eq!(text(&v, "a", 0), "pending");
    assert_eq!(text(&v, "b", 0), "");
    assert!(!v.to_string().contains("do not send"));
    assert_eq!(press(&mut app, "b", 2)["error"]["code"], "write-busy");
    assert_eq!(
        accept(&mut app, &early, "stale")["error"]["code"],
        "stale-read"
    );
    assert_eq!(view(&mut app), v);
    let edited = press(&mut app, "b", 3);
    assert_eq!(edited["writes"], v["writes"]);
    let token = &v["writes"][0]["request"];
    let bad = app.request(json!({"op":"confirm","request":token,"value":42}));
    assert_eq!(bad["error"]["code"], "invalid-reply");
    assert_eq!(view(&mut app), edited);
    let ok = app.request(json!({"op":"confirm","request":token,"value":"Ada"}));
    assert_eq!(text(&ok, "a", 0), "confirmed");
    assert_eq!(text(&ok, "b", 0), "draft");
    for name in ["a", "b"] {
        assert_eq!(text(&ok, name, 1), "Ada");
    }
    assert_eq!(ok["reads"], json!([]));
    assert_eq!(ok["writes"], json!([]));
    assert_eq!(
        app.request(json!({"op":"decline","request":token,"error":"old"}))["error"]["code"],
        "stale-write"
    );
    assert_eq!(view(&mut app), ok);
}

#[test]
fn departed_editors_leave_a_write_and_never_recover_their_continuation() {
    let (mut app, _) = ready();
    let v = press(&mut app, "a", 2);
    let pending = app.unmount("a").unwrap();
    assert_eq!(pending["writes"], v["writes"]);
    assert_eq!(press(&mut app, "b", 3)["writes"], v["writes"]);
    let new = app.mount::<Screen<NORMAL>>("a").unwrap();
    assert_eq!(new["writes"], v["writes"]);
    assert_eq!(new["reads"], json!([]));
    assert_eq!(text(&new, "a", 0), "");
    assert_eq!(press(&mut app, "a", 2)["error"]["code"], "write-busy");
    let token = &v["writes"][0]["request"];
    let ok = app.request(json!({"op":"confirm","request":token,"value":"Ivy"}));
    assert_eq!(text(&ok, "a", 0), "");
    assert_eq!(text(&ok, "b", 0), "draft");
    for name in ["a", "b"] {
        assert_eq!(text(&ok, name, 1), "Ivy");
    }
    assert_eq!(ok["writes"], json!([]));
    assert_eq!(ok["reads"], json!([]));
    let second = press(&mut app, "b", 2);
    app.unmount("b").unwrap();
    let rejected = app.request(
        json!({"op":"decline","request":second["writes"][0]["request"],"error":"private-error"}),
    );
    assert_eq!(rejected["ok"], true);
    assert_eq!(text(&rejected, "a", 1), "Ivy");
    assert!(!rejected.to_string().contains("private-error"));
    assert_eq!(rejected["reads"], json!([]));
}

#[test]
fn one_uncertain_detached_write_needs_one_read_and_never_retries_the_write() {
    let (mut app, _) = ready();
    let v = press(&mut app, "a", 2);
    app.unmount("a").unwrap();
    let unknown = app.request(json!({"op":"uncertain","request":v["writes"][0]["request"]}));
    assert_eq!(unknown["writes"], json!([]));
    assert_eq!(unknown["reads"].as_array().unwrap().len(), 1);
    assert_eq!(text(&unknown, "b", 1), "Sam");
    let again = app.mount::<Screen<NORMAL>>("a").unwrap();
    assert_eq!(again["reads"], unknown["reads"]);
    assert_eq!(press(&mut app, "a", 2)["error"]["code"], "reconcile");
    let rejected = app
        .request(json!({"op":"reject","request":unknown["reads"][0]["request"],"error":"offline"}));
    assert!(rejected["screens"]["b"].to_string().contains("offline"));
    assert!(rejected["screens"]["a"].to_string().contains("offline"));
    let retry = press(&mut app, "a", 4);
    assert_eq!(retry["reads"].as_array().unwrap().len(), 1);
    assert_eq!(retry["writes"], json!([]));
    assert!(!retry.to_string().contains("offline"));
    assert_eq!(text(&accept(&mut app, &retry, "Kim"), "b", 1), "Kim");
    assert_eq!(
        press(&mut app, "b", 2)["writes"].as_array().unwrap().len(),
        1
    );
}

#[test]
fn a_rekeyed_editor_cannot_apply_the_old_result_to_the_new_subject() {
    let (mut app, _) = ready();
    let v = press(&mut app, "a", 2);
    let swapped = press(&mut app, "a", 1);
    assert_eq!(text(&swapped, "a", 0), "superseded");
    assert_eq!(swapped["writes"], v["writes"]);
    assert_eq!(swapped["reads"][0]["args"], json!([true]));
    let next = accept(&mut app, &swapped, "Other");
    let confirmed =
        app.request(json!({"op":"confirm","request":v["writes"][0]["request"],"value":"Updated"}));
    assert_eq!(confirmed["screens"]["a"], next["screens"]["a"]);
    assert_eq!(text(&confirmed, "a", 1), "Other");
    assert_eq!(text(&confirmed, "b", 1), "Updated");
    assert_eq!(confirmed["reads"], json!([]));
}

#[test]
fn private_state_and_detached_writes_expire_on_every_owner_change() {
    let (mut app, _) = ready();
    let pending = press(&mut app, "b", 2);
    app.unmount("b").unwrap();
    press(&mut app, "a", 3);
    let next = login(&mut app, true);
    assert!(next["session"]["active"].as_bool().unwrap());
    assert_ne!(
        next["session"]["generation"],
        pending["session"]["generation"]
    );
    assert_eq!(next["writes"], json!([]));
    assert_eq!(next["reads"].as_array().unwrap().len(), 1);
    assert!(!next.to_string().contains("Sam"));
    assert_eq!(text(&next, "a", 0), "");
    let late = app
        .request(json!({"op":"confirm","request":pending["writes"][0]["request"],"value":"Old"}));
    assert_eq!(late["error"]["code"], "stale-write");
    assert_eq!(view(&mut app), next);
    let signed_out = login(&mut app, false);
    assert_eq!(
        signed_out["session"],
        json!({"active":false,"generation":null})
    );
    assert_eq!(
        accept(&mut app, &next, "Old")["error"]["code"],
        "stale-read"
    );
    app.mount::<Screen<BROKEN>>("x").unwrap();
    let failed = login(&mut app, true);
    assert_eq!(failed["error"]["code"], "session-start-failed");
    assert_eq!(failed["session"], signed_out["session"]);
    assert_eq!(failed["reads"], json!([]));
    assert_eq!(failed["writes"], json!([]));
    assert!(!failed.to_string().contains("private"));
    app.unmount("x").unwrap();
    assert_eq!(login(&mut app, true)["session"]["active"], true);
}

#[cfg(feature = "observe-preview")]
mod observations {
    use super::*;

    fn start(v: &Value, name: &str) -> Value {
        json!({"op":"observe","scope":"login-1","layout":"name-v1",
          "generation":v["session"]["generation"],"request":v["reads"][0]["request"],
          "cursor":1,"value":name})
    }

    #[test]
    fn only_explicit_host_and_existing_shared_read_can_open_a_watch() {
        let (mut app, v) = both();
        assert!(v.get("observations").is_none());
        assert_eq!(
            app.request(start(&v, "Sam"))["error"]["code"],
            "bad-request"
        );
        assert_eq!(view(&mut app), v);
        let mut local = SessionGroup::new();
        local.mount::<Screen<LOCAL>>("a").unwrap();
        let v = login(&mut local, true);
        let bad = local.request_observed(start(&v, "Sam"));
        assert_eq!(bad["error"]["code"], "stale-read");
        assert_eq!(bad["reads"], v["reads"]);
        assert_eq!(bad["observations"], json!([]));
    }

    #[test]
    fn rejected_receiver_rolls_back_snapshot_cursor_and_all_roots() {
        let (mut app, _) = both();
        let v = app.mount::<Screen<REJECT_VALUE>>("z").unwrap();
        let failed = app.request_observed(start(&v, "forbidden"));
        assert_eq!(failed["error"]["code"], "invalid-peer");
        assert_eq!(failed["observations"], json!([]));
        assert_eq!(view(&mut app), v);
        let initial = app.request_observed(start(&v, "Sam"));
        let watch = &initial["observations"][0]["watch"];
        let mut update = json!({"op":"update","watch":watch,"cursor":3,"value":"forbidden"});
        let failed = app.request_observed(update.clone());
        assert_eq!(failed["error"]["code"], "invalid-peer");
        assert_eq!(app.request_observed(json!({"op":"view"})), initial);
        update["value"] = json!("Kit");
        let replay = app.request_observed(update);
        assert_eq!(replay["observations"][0]["cursor"], 3);
        for id in ["a", "b", "z"] {
            assert_eq!(text(&replay, id, 1), "Kit");
        }
    }

    #[test]
    fn only_last_unmount_or_argument_change_stops_the_continuation() {
        let (mut app, v) = both();
        let initial = app.request_observed(start(&v, "Sam"));
        let watch = &initial["observations"][0]["watch"];
        let mut update = json!({"op":"update","watch":watch,"cursor":2,"value":"Kit"});
        press(&mut app, "a", 1);
        let other = app.request_observed(update.clone());
        assert_eq!(other["observations"][0]["cursor"], 2);
        assert_eq!(text(&other, "b", 1), "Kit");
        assert_eq!(other["reads"][0]["args"], json!([true]));
        assert_ne!(text(&other, "a", 1), "Kit");
        app.unmount("b").unwrap();
        update["cursor"] = json!(3);
        let stale = app.request_observed(update);
        assert_eq!(stale["error"]["code"], "stale-watch");
        assert_eq!(stale["observations"], json!([]));
        let rebound = app.request_observed(start(&stale, "New"));
        assert_eq!(text(&rebound, "a", 1), "New");
        press(&mut app, "a", 0);
        let hidden = app.request_observed(json!({"op":"view"}));
        assert_eq!(hidden["observations"], json!([]));
        press(&mut app, "a", 0);
        assert_eq!(
            app.request_observed(json!({"op":"view"}))["observations"],
            json!([])
        );
    }
}
