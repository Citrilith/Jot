use jotkit::{json, Fault, Model, Session, Value};
use serde::{Deserialize, Serialize};

#[derive(Default, Clone, Serialize, Deserialize)]
struct Rows {
    error: Option<String>,
}

impl Model for Rows {
    const SCHEMA: &'static str = "identity";

    fn render(&self) -> Result<Value, Fault> {
        let label = json!({"tag":"text", "attrs":{"id":"title"}});
        let mut nodes = vec![
            json!({"tag":"button","on":{"press":{"action":"duplicate"}}}),
            json!({"tag":"button","on":{"press":{"action":"empty"}}}),
            label.clone(),
            json!({"tag":"flex", "attrs":{"key":1}, "children":[label]}),
            json!({"tag":"flex", "attrs":{"key":2}, "children":[label]}),
            json!({"tag":"flex", "_slot":5, "_scope":true, "attrs":{"id":"a"}, "children":[label]}),
            json!({"tag":"flex", "_slot":6, "_scope":true, "attrs":{"id":"a"}, "children":[label]}),
        ];
        match self.error.as_deref() {
            Some("duplicate") => nodes.push(json!({"tag":"text","content":[label]})),
            Some("empty") => nodes.push(json!({"tag":"text","attrs":{"id":" "}})),
            _ => {}
        }
        Ok(json!({"jotl":"0.6","children": nodes}))
    }

    fn call(&mut self, name: &str, _: &[Value]) -> Result<(), Fault> {
        self.error = Some(name.to_owned());
        Ok(())
    }
}

#[test]
fn ids_are_scoped_by_key_and_component_and_invalid_views_do_not_commit() {
    let mut app = Session::<Rows>::new().unwrap();
    let original = app.request(json!({"op":"view"}));
    let root = &original["view"]["children"][5];
    assert_eq!(root["attrs"]["id"], "a");
    assert!(root.get("_scope").is_none());
    assert!(root.get("_slot").is_none());
    for (event, code) in [(0, "duplicate-id"), (1, "invalid-id")] {
        let out = app.request(json!({"op":"press","revision":0,"event":event}));
        assert_eq!(out["error"]["code"], code);
        assert_eq!(app.request(json!({"op":"view"})), original);
    }
}
