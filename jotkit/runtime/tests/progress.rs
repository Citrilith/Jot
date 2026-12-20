use jotkit::{json, Fault, Model, Session, Value};
use serde::{Deserialize, Serialize};

#[derive(Default, Clone, Serialize, Deserialize)]
struct Meter(String);

impl Model for Meter {
    const SCHEMA: &'static str = "progress";
    fn render(&self) -> Result<Value, Fault> {
        let (value, max) = match self.0.as_str() {
            "negative" => (-1.0, 10.0),
            "over" => (12.0, 10.0),
            "zero" => (0.0, 0.0),
            "full" => (10.0, 10.0),
            _ => (2.5, 10.0),
        };
        let label = if self.0 == "blank" { "  " } else { "Done" };
        let mut children = vec![json!({
            "tag": "progress", "attrs": {"value":value,"max":max}, "aria":{"label":label}
        })];
        for name in ["negative", "over", "zero", "blank", "full"] {
            children.push(json!({"tag":"button","on":{"press":{"action":name}}}));
        }
        Ok(json!({"jotl":"0.6","children":children}))
    }

    fn call(&mut self, name: &str, _: &[Value]) -> Result<(), Fault> {
        self.0 = name.to_string();
        Ok(())
    }
}

#[test]
fn an_invalid_progress_update_does_not_commit() {
    let mut app = Session::<Meter>::new().unwrap();
    let first = app.request(json!({"op":"view"}));
    for event in 0..4 {
        let reply = app.request(json!({"op":"press","event":event,"revision":0}));
        let expected = if event == 3 {
            "missing-label"
        } else {
            "invalid-progress"
        };
        assert_eq!(reply["error"]["code"], expected);
        assert_eq!(first, app.request(json!({"op":"view"})));
    }
    let ok = app.request(json!({"op":"press","event":4,"revision":0}));
    assert_eq!(ok["view"]["children"][0]["attrs"]["value"], 10.0);
}
