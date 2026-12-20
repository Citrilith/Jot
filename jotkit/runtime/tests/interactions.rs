use jotkit::{json, Fault, Model, Session, Value};
use serde::{Deserialize, Serialize};

#[derive(Clone, Default, Serialize, Deserialize)]
struct Board {
    calls: Vec<Value>,
    invalid: bool,
}

impl Model for Board {
    const SCHEMA: &'static str = "board";

    fn render(&self) -> Result<Value, Fault> {
        let card = json!({"tag":"flex", "aria":{"label":"Sketch"},
            "_drag":{"kind":"Task","value":{"id":12,"notes":["draft",3]}}});
        let lane = json!({"tag":"card","aria":{"label":"Review"},
            "on":{"drop":{"kind":"Task","action":"move","args":["Review"]}}});
        Ok(json!({"jotl":"0.6","children":[
            card, lane,
            {"tag":"section","attrs":{"disabled":true},"children":[card,lane]},
            {"tag":"article","aria":{"label":"Assign"},"on":{"drop":{"kind":"Member","action":"assign"}}},
            {"tag":"article","aria":{"label":"Reject"},"on":{"drop":{"kind":"Task","action":"reject"}}},
            {"tag":"article","aria":{"label":"Bad frame"},"on":{"drop":{"kind":"Task","action":"invalid"}}},
            {"tag":"popover","attrs":{"label":if self.invalid {"  "} else {"More"}}}
        ]}))
    }

    fn call(&mut self, name: &str, args: &[Value]) -> Result<(), Fault> {
        self.calls.push(json!([name, args]));
        if name == "reject" {
            return Err(Fault::application("Locked"));
        }
        self.invalid = name == "invalid";
        Ok(())
    }
}

#[test]
fn drop_pairs_frame_handles_and_appends_the_original_typed_value_once() {
    let mut board = Session::<Board>::new().unwrap();
    let view = board.request(json!({"op":"view"}));
    let children = &view["view"]["children"];
    assert_eq!(children[0]["drag"], json!({"kind":"Task","id":0}));
    assert_eq!(children[1]["drop"], json!({"kind":"Task","id":0}));
    assert!(!view.to_string().contains("draft"));
    assert!(!view.to_string().contains("move"));
    let request = json!({"op":"drop","revision":0,"source":0,"target":0});
    let accepted = board.request(request.clone());
    assert_eq!(accepted["revision"], 1);
    assert_eq!(board.request(request)["error"]["code"], "stale-event");
    assert_eq!(
        board.request(json!({"op":"save"}))["saved"]["model"]["calls"],
        json!([["move",["Review",{"id":12,"notes":["draft",3]}]]])
    );
}

#[test]
fn no_payload_injection_or_handle_confusion_and_no_partial_mutation() {
    let mut board = Session::<Board>::new().unwrap();
    let before = board.request(json!({"op":"save"}));
    for (source, target, code) in [
        (77, 0, "unknown-source"),
        (0, 77, "unknown-target"),
        (1, 0, "disabled"),
        (0, 1, "disabled"),
        (0, 2, "incompatible-drop"),
        (0, 3, "action-failed"),
        (0, 4, "invalid-interaction"),
    ] {
        let out = board.request(json!({"op":"drop","revision":0,"source":source,"target":target}));
        assert_eq!(out["error"]["code"], code);
        assert_eq!(out["revision"], 0);
    }
    let forged = board.request(json!({"op":"drop","revision":0,"source":0,"target":0,"value":42}));
    assert_eq!(forged["error"]["code"], "bad-request");
    let forged = board.request(json!({"op":"press","revision":0,"event":0}));
    assert_eq!(forged["error"]["code"], "unknown-event");
    assert_eq!(board.request(json!({"op":"save"})), before);
    let after = board.request(json!({"op":"restore","saved":before["saved"]}));
    assert_eq!(after["revision"], 1);
    let stale = board.request(json!({"op":"drop","revision":0,"source":0,"target":0}));
    assert_eq!(stale["error"]["code"], "stale-event");
}

#[derive(Clone, Default, Deserialize, Serialize)]
struct Library {
    page_index: i32,
    calls: Vec<Value>,
    invalid: String,
}

impl Model for Library {
    const SCHEMA: &'static str = "library";

    fn render(&self) -> Result<Value, Fault> {
        let pager = json!({"tag":"pagination",
            "attrs":{"bind":"page","value":self.page_index+1,"pages":3},
            "on":{"change":{"action":"navigate","args":["Walks"]}}});
        let tab = json!({"tag":"tab","attrs":{"label":"Walks","selected":true}});
        let invalid_tab = self.invalid == "tabs";
        let control = if self.invalid == "breadcrumbs" {
            json!({"tag":"breadcrumbs","children":[{"tag":"button"}]})
        } else {
            json!({"tag":"tabs","children":[tab, {"tag":"tab","attrs":{"label":"Notes","selected":invalid_tab}}]})
        };
        Ok(json!({"jotl":"0.6","children":[
            pager,
            {"tag":"section","attrs":{"disabled":true},"children":[pager]},
            {"tag":"pagination","attrs":{"pages":8,"value":1},"on":{"change":{"action":"jump","args":[7]}}},
            {"tag":"toast","on":{"dismiss":{"action":"dismiss"}}},
            control
        ]}))
    }

    fn bind(&mut self, name: &str, value: Value) -> Result<(), Fault> {
        assert_eq!(name, "page");
        self.page_index = value.as_i64().unwrap() as i32 - 1;
        Ok(())
    }

    fn call(&mut self, name: &str, args: &[Value]) -> Result<(), Fault> {
        self.calls.push(json!([name, args]));
        match (name, args.last().and_then(Value::as_i64)) {
            ("navigate", Some(3)) => return Err(Fault::application("Locked")),
            ("jump", Some(5)) => self.invalid = "tabs".into(),
            ("jump", Some(6)) => self.invalid = "breadcrumbs".into(),
            ("jump", Some(7)) => self.page_index = 3,
            _ => {}
        }
        Ok(())
    }
}

#[test]
fn page_binding_and_action_are_atomic_and_receive_a_single_integer() {
    let mut s = Session::<Library>::new().unwrap();
    let saved = s.request(json!({"op":"save"}));
    for (pager, page, code) in [
        (0, 0, "page-out-of-range"),
        (0, 4, "page-out-of-range"),
        (0, 3, "action-failed"),
        (1, 2, "disabled"),
        (2, 5, "invalid-interaction"),
        (2, 6, "invalid-interaction"),
        (2, 7, "invalid-pagination"),
        (3, 1, "unknown-pager"),
    ] {
        let out = s.request(json!({"op":"page","revision":0,"pager":pager,"page":page}));
        assert_eq!(out["error"]["code"], code, "{out}");
        assert_eq!(s.request(json!({"op":"save"})), saved);
    }
    for page in [
        json!(1.1),
        json!(false),
        json!(4_000_000_000u64),
        json!("2"),
        Value::Null,
    ] {
        let out = s.request(json!({"op":"page","revision":0,"pager":0,"page":page}));
        assert_eq!(out["error"]["code"], "bad-request");
    }
    let out = s.request(json!({"op":"page","revision":0,"pager":0,"page":2,"bind":"other"}));
    assert_eq!(out["error"]["code"], "bad-request");
    let req = json!({"op":"page","revision":0,"pager":0,"page":2});
    let page = s.request(req.clone());
    assert_eq!(page["view"]["children"][0]["attrs"]["value"], 2);
    assert_eq!(s.request(req)["error"]["code"], "stale-event");
    let page = s.request(json!({"op":"page","revision":1,"pager":2,"page":8}));
    let dismiss = &page["view"]["children"][3]["on"]["dismiss"]["event"];
    assert_eq!(
        s.request(json!({"op":"press","revision":2,"event":dismiss}))["revision"],
        3
    );
    assert_eq!(
        s.request(json!({"op":"save"}))["saved"]["model"]["calls"],
        json!([
            ["navigate", ["Walks", 2]],
            ["jump", [7, 8]],
            ["dismiss", []]
        ])
    );
}
