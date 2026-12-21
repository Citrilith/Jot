use jotkit::{json, Fault, Model, Session, Value};
use serde::{Deserialize, Serialize};

#[derive(Default, Clone, Serialize, Deserialize)]
struct Roster(String);

impl Model for Roster {
    const SCHEMA: &'static str = "roster";
    fn render(&self) -> Result<Value, Fault> {
        let header = json!({"tag":"headers","children":[
            {"tag":"item","content":["Name"]},{"tag":"item","content":["Ticket"]}
        ]});
        let full = json!({"tag":"entry","children":[
            {"tag":"item","content":["Chris"]},{"tag":"item","content":["General"]}
        ]});
        let short = json!({"tag":"entry","children":[{"tag":"item","content":["Chris"]}]});
        let rows = match self.0.as_str() {
            "short" => vec![header, short],
            "ragged" => vec![short, full],
            "late" => vec![full, header],
            "noncell" => vec![json!({"tag":"entry","children":[{"tag":"text"}]})],
            "valid" => vec![header, full],
            "nohead" => vec![full],
            "clear" => vec![],
            _ => vec![header],
        };
        let mut nodes = vec![json!({"tag":"table","children":rows})];
        for action in [
            "short", "ragged", "late", "noncell", "valid", "nohead", "clear",
        ] {
            nodes.push(json!({"tag":"button","on":{"press":{"action":action}}}));
        }
        Ok(json!({"jotl":"0.6","children":nodes}))
    }

    fn call(&mut self, name: &str, _: &[Value]) -> Result<(), Fault> {
        self.0 = name.to_owned();
        Ok(())
    }
}

#[test]
fn invalid_conditional_rows_leave_the_previous_frame_and_actions_intact() {
    let mut app = Session::<Roster>::new().unwrap();
    let initial = app.request(json!({"op":"view"}));
    let before = app.request(json!({"op":"save"}));
    for (event, expected) in ["cell-count", "cell-count", "invalid-child", "invalid-child"]
        .iter()
        .enumerate()
    {
        let reply = app.request(json!({"op":"press","revision":0,"event":event}));
        assert_eq!(reply["error"]["code"], *expected);
        if event == 0 {
            assert_eq!(
                reply["error"]["detail"],
                "Table row 2 has the wrong cell count. Expected 2, found 1."
            );
        }
        assert_eq!(app.request(json!({"op":"view"})), initial);
        assert_eq!(app.request(json!({"op":"save"})), before);
    }
    for (revision, count) in [2, 1, 0].iter().enumerate() {
        let reply = app.request(json!({"op":"press","revision":revision,"event":revision+4}));
        assert_eq!(reply["ok"], true);
        let rows = reply["view"]["children"][0]["children"].as_array().unwrap();
        assert_eq!(rows.len(), *count);
    }
}
