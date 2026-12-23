//! A JotWire intent belongs to one accepted response, never to the view,
//! snapshot, pending resource work or another screen.
use jotkit::resource::Reads;
use jotkit::{json, Fault, Model, Session, SessionGroup, Value};
use serde::{Deserialize, Serialize};

fn enqueue() -> Value {
    json!({"action":"enqueue","resource":"live.board","draft":{"id":1,"name":"Morning"}})
}

#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Board<const PRIVATE: bool> {
    count: i32,
    title: String,
    #[serde(skip)]
    fixture: Vec<Value>,
    #[serde(skip)]
    pending_wire: Vec<Value>,
}

impl<const PRIVATE: bool> Model for Board<PRIVATE> {
    const SCHEMA: &'static str = "board";
    const REQUIRES_SESSION: bool = PRIVATE;

    fn render(&self) -> Result<Value, Fault> {
        Ok(json!({"jotl":"0.6","children":[
            {"tag":"button","on":{"press":{"action":"save"}}},
            {"tag":"button","on":{"press":{"action":"save"}},"attrs":{"disabled":true}},
            {"tag":"button","on":{"press":{"action":"reject"}}},
            {"tag":"button","on":{"press":{"action":"invalid"}}},
            {"tag":"button","on":{"press":{"action":"fixture"}}},
            {"tag":"text","content":[self.count.to_string()]},
            {"tag":"form","on":{"submit":{"action":"save"}},"children":[
                {"tag":"field","attrs":{"type":"text","bind":"title","name":"title","required":true,"value":self.title},
                 "on":{"input":{"action":"edit"}}}
            ]},
            {"tag":"field","attrs":{"type":"checkbox","value":false},
             "on":{"input":{"action":"edit"},"change":{"action":"nav.back"}}}
        ]}))
    }

    fn render_frame(&mut self, _: &mut Reads) -> Result<Value, Fault> {
        if self.count == -1 {
            return Err(Fault::new("invalid-view", "broken"));
        }
        if self.count == -2 {
            self.pending_wire.push(enqueue());
        }
        self.render()
    }

    fn bind(&mut self, _: &str, value: Value) -> Result<(), Fault> {
        self.title = jotkit::decode(value)?;
        if self.title == "invalid" {
            self.pending_wire.push(enqueue());
        }
        Ok(())
    }

    fn call(&mut self, name: &str, _: &[Value]) -> Result<(), Fault> {
        self.count += 1;
        match name {
            "fixture" => self.pending_wire.extend(self.fixture.clone()),
            "edit" => self.pending_wire.push(json!({
                "action":"draft","resource":"live.board","draft":{"id":"evt","title":self.title}
            })),
            _ => self.pending_wire.push(enqueue()),
        }
        match name {
            "reject" => return Err(Fault::application("rejected")),
            "invalid" => self.count = -1,
            _ => {}
        }
        Ok(())
    }

    fn take_wire(&mut self) -> Vec<Value> {
        std::mem::take(&mut self.pending_wire)
    }
}

type App = Session<Board<false>>;

#[test]
fn only_the_accepted_event_gets_the_intent() {
    let mut app = App::new().unwrap();
    let before = app.request(json!({"op":"view"}));
    for (event, code) in [(1, "disabled"), (2, "action-failed"), (3, "invalid-view")] {
        let failure = app.request(json!({"op":"press","revision":0,"event":event}));
        assert_eq!(failure["error"]["code"], code);
        assert!(failure.get("wire").is_none());
        assert_eq!(app.request(json!({"op":"view"})), before);
    }
    let press = json!({"op":"press","revision":0,"event":0});
    let reply = app.request(press.clone());
    assert_eq!(reply["wire"], enqueue());
    assert_eq!(reply["view"]["children"][5]["content"][0], "1");
    let stale = app.request(press);
    assert_eq!(stale["error"]["code"], "stale-event");
    assert!(stale.get("wire").is_none());
    let save = app.request(json!({"op":"save"}));
    assert_eq!(save["saved"]["model"], json!({"count":1,"title":""}));
    for frame in [
        save.clone(),
        app.request(json!({"op":"view"})),
        app.update(1, |_| Ok(())).unwrap(),
        app.request(json!({"op":"restore","saved":save["saved"]})),
        app.request(json!({"op":"remount"})),
    ] {
        assert_eq!(frame["ok"], true);
        assert!(frame.get("wire").is_none());
    }
}

#[test]
fn edits_stage_drafts_but_only_valid_submits_save() {
    let mut app = App::new().unwrap();
    let invalid = app.request(json!({"op":"submit","revision":0,"form":0}));
    assert_eq!(invalid["error"]["code"], "validation");
    assert!(invalid.get("wire").is_none());
    let edit =
        app.request(json!({"op":"edit","revision":invalid["revision"],"field":0,"value":"Hall"}));
    assert_eq!(
        edit["wire"],
        json!({"action":"draft","resource":"live.board","draft":{"id":"evt","title":"Hall"}})
    );
    let save = app.request(json!({"op":"submit","revision":edit["revision"],"form":0}));
    assert_eq!(save["wire"], enqueue());
}

#[test]
fn a_second_field_callback_cannot_mix_host_effects_and_wire() {
    let mut app = App::new().unwrap();
    let before = app.request(json!({"op":"view"}));
    let reply = app.request(json!({"op":"edit","revision":0,"field":1,"value":true}));
    assert_eq!(reply["error"]["code"], "invalid-wire-intent");
    assert!(reply.get("wire").is_none());
    assert!(reply.get("effect").is_none());
    assert_eq!(app.request(json!({"op":"view"})), before);
}

#[test]
fn discard_and_leave_are_distinct_and_do_not_need_a_draft() {
    for intent in [
        json!({"action":"discard","resource":"live.board","id":"abc"}),
        json!({"action":"discard","resource":"live.board","id":0}),
        json!({"action":"leave","resource":"other.rooms"}),
    ] {
        let mut app = App::mount(Board {
            fixture: vec![intent.clone()],
            ..Default::default()
        })
        .unwrap();
        assert_eq!(
            app.request(json!({"op":"press","revision":0,"event":4}))["wire"],
            intent
        );
    }
}

#[test]
fn invalid_or_multiple_intents_roll_back_the_entire_action() {
    for fixture in [
        vec![enqueue(), enqueue()],
        vec![Value::Null],
        vec![json!({"action":"draft","resource":"live.board","draft":[]})],
        vec![json!({"action":"enqueue","resource":"live.board","draft":{"id":""}})],
        vec![json!({"action":"enqueue","resource":"live.board","draft":{"id":false}})],
        vec![json!({"action":"discard","resource":"live.board","id":2147483648_i64})],
        vec![json!({"action":"discard","resource":"live.board","id":2.5})],
        vec![json!({"action":"leave","resource":"live.board","url":"private"})],
        vec![json!({"action":"leave","resource":"live."})],
        vec![json!({"action":"leave","resource":"live.board.path"})],
        vec![json!({"action":"unknown","resource":"live.board"})],
    ] {
        let mut app = App::mount(Board {
            fixture,
            ..Default::default()
        })
        .unwrap();
        let before = app.request(json!({"op":"view"}));
        let response = app.request(json!({"op":"press","revision":0,"event":4}));
        assert_eq!(response["error"]["code"], "invalid-wire-intent");
        assert!(!response.to_string().contains("private"));
        assert!(response.get("wire").is_none());
        assert_eq!(app.request(json!({"op":"view"})), before);
    }
}

#[test]
fn host_updates_rendering_and_adoption_cannot_smuggle_a_later_intent() {
    let mut app = App::new().unwrap();
    let before = app.request(json!({"op":"view"}));
    let injected = app.update(0, |m| m.call("save", &[])).unwrap_err();
    assert_eq!(injected.code, "invalid-wire-intent");
    let render = app
        .update(0, |m| {
            m.count = -2;
            Ok(())
        })
        .unwrap_err();
    assert_eq!(render.code, "invalid-wire-intent");
    let adopt =
        app.request(json!({"op":"adopt","revision":0,"fields":[{"field":0,"value":"invalid"}]}));
    assert_eq!(adopt["error"]["code"], "invalid-wire-intent");
    assert_eq!(app.request(json!({"op":"view"})), before);
    let action = app.request(json!({"op":"press","revision":0,"event":4}));
    assert_eq!(action["ok"], true);
    assert!(action.get("wire").is_none());
}

#[test]
fn group_forwards_to_origin_once_and_never_across_session_changes() {
    let mut group = SessionGroup::new();
    group.mount::<Board<true>>("a").unwrap();
    let initial = group.mount::<Board<true>>("b").unwrap();
    let login = group.request(json!({"op":"session","active":true,"revision":initial["revision"]}));
    let response = group.request(json!({"op":"screen","screen":"a","message":{
        "op":"press","event":0,"revision":login["screens"]["a"]["revision"]
    }}));
    assert_eq!(response["screens"]["a"]["wire"], enqueue());
    assert!(response.get("wire").is_none());
    assert!(response["screens"]["b"].get("wire").is_none());
    for active in [false, true] {
        let view = group.request(json!({"op":"view"}));
        assert!(view["screens"]["a"].get("wire").is_none());
        let next =
            group.request(json!({"op":"session","active":active,"revision":view["revision"]}));
        assert_eq!(next["ok"], true);
        assert!(next["screens"]["a"].get("wire").is_none());
    }
}
