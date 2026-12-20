use jotkit::{json, Fault, Model, Session, Value};
use serde::{Deserialize, Serialize};

#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Counter {
    count: i32,
    name: String,
}

impl Model for Counter {
    const SCHEMA: &'static str = "counter-1";

    fn render(&self) -> Result<Value, Fault> {
        let mut kids = vec![
            json!({"tag":"button","content":["Add"],"on":{"press":{"action":"add","args":[2]}}}),
            json!({"tag":"button","content":["Fail"],"on":{"press":{"action":"fail"}}}),
            json!({"tag":"button","attrs":{"disabled":true},"content":["Disabled"],"on":{"press":{"action":"add","args":[100]}}}),
            json!({"tag":"button","content":["Back"],"on":{"press":{"action":"nav.back"}}}),
            json!({"tag":"text","attrs":{"key":0},"content":[self.count.to_string()]}),
            json!({"tag":"field","attrs":{"type":"text","bind":"name","value":self.name}}),
        ];
        if self.count > 3 {
            kids.push(json!({"tag":"text","attrs":{"key":0},"content":["Invalid sibling"]}));
        }
        Ok(json!({"jotl":"0.6","children":kids}))
    }

    fn call(&mut self, name: &str, args: &[Value]) -> Result<(), Fault> {
        match name {
            "add" => {
                self.count += jotkit::arg::<i32>(args, 0)?;
                Ok(())
            }
            "fail" => {
                self.count = 1;
                Err(Fault::application("rejected"))
            }
            _ => Err(Fault::unknown(name)),
        }
    }

    fn bind(&mut self, name: &str, input: Value) -> Result<(), Fault> {
        if name != "name" {
            return Err(Fault::unknown(name));
        }
        self.name = jotkit::decode(input)?;
        Ok(())
    }
}

fn press(session: &mut Session<Counter>, revision: u64, event: u32) -> Value {
    session.request(json!({"op":"press","revision":revision,"event":event}))
}

jotkit::export_model!(Counter);

fn send(handle: u32, payload: &[u8]) -> Value {
    let input = jot_prepare(handle, payload.len() as u32);
    assert!(!input.is_null());
    // SAFETY: the buffer belongs to this test's exclusive handle and has exactly payload.len() bytes.
    unsafe {
        input.copy_from_nonoverlapping(payload.as_ptr(), payload.len());
    }
    let output = jot_send(handle);
    assert!(!output.is_null());
    let size = jot_size(handle) as usize;
    // SAFETY: the output is read before another request or close on this handle.
    let bytes = unsafe { std::slice::from_raw_parts(output, size) };
    serde_json::from_slice(bytes).unwrap()
}

#[test]
fn bridge_sessions_are_isolated_and_can_move_between_threads() {
    assert_eq!(jot_abi(), 1);
    let first = jot_open();
    let second = jot_open();
    assert_ne!(first, 0);
    assert_ne!(second, 0);
    assert_ne!(first, second);
    std::thread::spawn(move || {
        assert_eq!(
            send(first, br#"{"op":"press","event":0,"revision":0}"#)["revision"],
            1
        );
        assert_eq!(send(second, br#"{"op":"view"}"#)["revision"], 0);
    })
    .join()
    .unwrap();
    jot_close(second);
    let third = jot_open();
    assert_ne!(second, third);
    assert!(jot_prepare(second, 1).is_null());
    assert!(jot_send(second).is_null());
    assert_eq!(jot_size(second), 0);
    assert_eq!(
        send(first, br#"{"op":"view"}"#)["view"]["children"][4]["content"][0],
        "2"
    );
    assert_eq!(send(third, br#"{"op":"view"}"#)["revision"], 0);
    jot_close(first);
    jot_close(third);
    jot_close(second);
}

#[test]
fn malformed_bridge_requests_do_not_repeat_or_commit_a_previous_action() {
    let id = jot_open();
    assert!(jot_prepare(id, 0).is_null());
    assert!(jot_prepare(id, 8 * 1024 * 1024 + 1).is_null());
    assert!(jot_send(id).is_null());
    assert_eq!(send(id, b"no")["error"]["code"], "bad-json");
    assert_eq!(
        send(id, br#"{"op":"press","event":0,"revision":0}"#)["revision"],
        1
    );
    assert!(jot_send(id).is_null());
    assert_eq!(jot_size(id), 0);
    assert_eq!(send(id, br#"{"op":"view"}"#)["revision"], 1);
    jot_close(id);
}

#[test]
fn arguments_are_captured_and_events_are_bound_to_one_revision() {
    let mut app = Session::<Counter>::new().unwrap();
    let first = app.request(json!({"op":"view"}));
    assert_eq!(first["view"]["children"][0]["on"]["press"]["event"], 0);
    assert_eq!(
        press(&mut app, 0, 0)["view"]["children"][4]["content"][0],
        "2"
    );
    assert_eq!(press(&mut app, 0, 0)["error"]["code"], "stale-event");
    assert_eq!(press(&mut app, 1, 2)["error"]["code"], "disabled");
    assert_eq!(press(&mut app, 1, 55)["error"]["code"], "unknown-event");
    assert_eq!(
        app.request(json!({"op":"press","revision":1,"event":0,"args":[100]}))["error"]["code"],
        "bad-request"
    );
    assert_eq!(app.request(json!({"op":"view"}))["revision"], 1);
}

#[test]
fn failed_actions_and_invalid_replacements_leave_the_previous_screen_usable() {
    let mut app = Session::<Counter>::new().unwrap();
    assert_eq!(press(&mut app, 0, 1)["error"]["detail"], "rejected");
    assert_eq!(press(&mut app, 0, 0)["revision"], 1);
    assert_eq!(press(&mut app, 1, 0)["error"]["code"], "duplicate-key");
    let out = press(&mut app, 1, 3);
    assert_eq!(out["effect"]["action"], "nav.back");
    assert_eq!(out["view"]["children"][4]["content"][0], "2");
}

#[test]
fn offline_snapshots_are_typed_versioned_and_restored_atomically() {
    let mut app = Session::<Counter>::new().unwrap();
    press(&mut app, 0, 0);
    let saved = app.request(json!({"op":"save"}))["saved"].clone();
    let mut other = Session::<Counter>::new().unwrap();
    let restored = other.request(json!({"op":"restore","saved":saved}));
    assert_eq!(restored["view"]["children"][4]["content"][0], "2");
    let mut wrong = saved.clone();
    wrong["schema"] = json!("another");
    assert_eq!(
        other.request(json!({"op":"restore","saved":wrong}))["error"]["code"],
        "incompatible-save"
    );
    let mut broken = saved;
    broken["model"]["count"] = json!("oops");
    assert_eq!(
        other.request(json!({"op":"restore","saved":broken}))["error"]["code"],
        "invalid-save"
    );
    assert_eq!(other.request(json!({"op":"view"}))["revision"], 1);
}

#[test]
fn bound_edits_are_checked_and_json_text_round_trips() {
    let mut app = Session::<Counter>::new().unwrap();
    let text = "A\t🌊\n</script>";
    let out = app.request(json!({"op":"edit","revision":0,"field":0,"value":text}));
    assert_eq!(out["view"]["children"][5]["attrs"]["value"], text);
    assert_eq!(
        app.request(json!({"op":"edit","revision":1,"field":0,"value":3}))["error"]["code"],
        "type-mismatch"
    );
    assert_eq!(
        app.request(json!({"op":"save"}))["saved"]["model"]["name"],
        text
    );
    assert_eq!(jotkit::length("👩‍💻"), 1);
}

#[test]
fn staged_changes_commit_only_after_every_participating_screen_validates() {
    let mut home = Session::<Counter>::new().unwrap();
    let mut settings = Session::<Counter>::new().unwrap();
    let add = |model: &mut Counter| model.call("add", &[json!(2)]);
    {
        let _staged = home.prepare_update(0, add).unwrap();
        assert!(settings
            .prepare_update(0, |m| m.call("add", &[json!(4)]))
            .is_err());
    }
    assert_eq!(home.revision(), 0);
    assert_eq!(settings.revision(), 0);
    assert_eq!(
        home.request(json!({"op":"save"}))["saved"]["model"]["count"],
        0
    );
    let first = home.prepare_update(0, add).unwrap();
    let second = settings.prepare_update(0, add).unwrap();
    let frames = [first.commit(), second.commit()];
    for frame in frames {
        assert_eq!(frame["revision"], 1);
        assert_eq!(frame["view"]["children"][4]["content"][0], "2");
    }
    assert!(home
        .prepare_update(0, |_| panic!("stale editor ran"))
        .is_err());
    assert_eq!(press(&mut settings, 0, 0)["error"]["code"], "stale-event");
}

#[derive(Clone, Default, Serialize, Deserialize)]
struct Private {
    reject_next_identity: bool,
    deny_mount: bool,
    secret: String,
}

impl Model for Private {
    const SCHEMA: &'static str = "private";
    const REQUIRES_SESSION: bool = true;

    fn retain(&mut self, previous: &Self, mount: jotkit::Mount) {
        if mount == jotkit::Mount::Identity {
            self.deny_mount = previous.reject_next_identity;
        } else {
            self.secret.clone_from(&previous.secret);
        }
    }

    fn render(&self) -> Result<Value, Fault> {
        if self.deny_mount {
            return Err(Fault::new("test", "sensitive diagnostic"));
        }
        Ok(json!({"jotl":"0.6","children":[{"tag":"text","content":[self.secret]}]}))
    }

    fn call(&mut self, name: &str, _: &[Value]) -> Result<(), Fault> {
        Err(Fault::unknown(name))
    }
}

fn switch(root: &mut Session<Private>, active: bool) -> Value {
    root.request(json!({"op":"session","revision":root.revision(),"active":active}))
}

#[test]
fn a_failed_account_switch_revokes_the_old_view_before_attempting_the_new_one() {
    use jotkit::resource::{AccessError, Cache, Outcome};
    let mut root = Session::<Private>::new().unwrap();
    assert!(root.session_scope().is_none());
    assert_eq!(
        root.update(0, |_| panic!("signed out")).unwrap_err().code,
        "session-required"
    );
    let first = switch(&mut root, true);
    assert_eq!(first["session"]["active"], true);
    let scope = root.session_scope().unwrap();
    let mut cache: Cache<&str, String, String> =
        Cache::scoped(2.try_into().unwrap(), scope.clone());
    let (profile, read) = cache.subscribe("me").unwrap();
    let (list, pending) = cache.subscribe("list").unwrap();
    assert!(cache.finish_read(&read.unwrap(), Ok("old account".into())));
    let save = cache.begin_write(&profile).unwrap();
    let shown = root
        .update(root.revision(), |m| {
            m.secret = "old account".into();
            m.reject_next_identity = true;
            Ok(())
        })
        .unwrap();
    assert!(shown.to_string().contains("old account"));
    let failed = switch(&mut root, true);
    assert_eq!(failed["ok"], false);
    assert_eq!(failed["error"]["code"], "session-start-failed");
    assert_eq!(
        failed["view"]["children"][0]["content"][0],
        "Sign in to continue."
    );
    assert_eq!(failed["session"]["active"], false);
    assert!(!failed.to_string().contains("sensitive"));
    assert!(!root
        .request(json!({"op":"view"}))
        .to_string()
        .contains("old account"));
    assert!(!scope.is_active());
    assert!(!root.owns_session(&scope));
    assert_eq!(cache.state(&profile), Err(AccessError::Disposed));
    assert!(matches!(
        cache.subscribe("late"),
        Err(AccessError::Disposed)
    ));
    assert!(matches!(
        cache.begin_write(&list),
        Err(AccessError::Disposed)
    ));
    assert!(matches!(cache.refresh(&list), Err(AccessError::Disposed)));
    assert!(cache
        .finish_write(&save.write, Outcome::Confirmed("old reply".into()))
        .is_none());
    assert!(!cache.finish_read(&pending.unwrap(), Err("late".into())));
    let next = switch(&mut root, true);
    assert_eq!(next["session"]["active"], true);
    assert!(!root.owns_session(&scope));
    assert!(!next.to_string().contains("old account"));
}

#[test]
fn scopes_cannot_be_reused_between_roots_or_after_reset_or_drop() {
    let mut a = Session::<Private>::new().unwrap();
    let mut b = Session::<Private>::new().unwrap();
    let left = switch(&mut a, true);
    let right = switch(&mut b, true);
    assert_eq!(
        left["session"]["generation"],
        right["session"]["generation"]
    );
    let a_scope = a.session_scope().unwrap();
    let b_scope = b.session_scope().unwrap();
    assert!(a.owns_session(&a_scope) && b.owns_session(&b_scope));
    assert!(!a.owns_session(&b_scope) && !b.owns_session(&a_scope));
    a.request(json!({"op":"remount"}));
    assert!(a.owns_session(&a_scope));
    let reset = a.request(json!({"op":"reset"}));
    assert_eq!(reset["session"]["active"], false);
    assert!(!a_scope.is_active() && b_scope.is_active());
    drop(b);
    assert!(!b_scope.is_active());
}

#[test]
fn public_roots_have_no_account_lifecycle() {
    let mut root = Session::<Counter>::new().unwrap();
    let before = root.request(json!({"op":"view"}));
    assert!(before.get("session").is_none());
    assert_eq!(
        root.request(json!({"op":"session","revision":0,"active":true}))["error"]["code"],
        "no-session-store"
    );
    assert_eq!(root.request(json!({"op":"view"})), before);
}

#[test]
fn ordinary_models_reject_host_props_without_invalidating_their_controls() {
    let mut app = Session::<Counter>::new().unwrap();
    let before = app.request(json!({"op":"view"}));
    assert!(before.get("needsProps").is_none());
    let fault = app.replace_props(0, json!({"count":50})).unwrap_err();
    assert_eq!(fault.code, "no-props");
    let rejected = app.request(json!({"op":"props","revision":0,"values":{}}));
    assert_eq!(rejected["error"]["code"], "no-props");
    assert_eq!(app.request(json!({"op":"view"})), before);
    assert_eq!(press(&mut app, 0, 0)["ok"], true);
}
