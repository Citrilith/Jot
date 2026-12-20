use jotkit::{json, Fault, Model, Session, Value};
use serde::{Deserialize, Serialize};

#[derive(Clone, Default, Serialize, Deserialize)]
struct Editor {
    #[serde(skip)]
    nodes: Vec<Value>,
    title: String,
    received: Vec<Value>,
    cancelled: bool,
    changes: Vec<Value>,
}

fn button(name: &str) -> Value {
    json!({"tag":"button","content":[name],"on":{"press":{"action":name}}})
}

fn field(attrs: Value) -> Value {
    json!({"tag":"field","attrs":attrs})
}

fn form(children: Vec<Value>) -> Value {
    json!({"tag":"form","on":{"submit":{"action":"save"},"cancel":{"action":"cancel"}},"children":children})
}

impl Model for Editor {
    const SCHEMA: &'static str = "form-1";
    fn render(&self) -> Result<Value, Fault> {
        let mut nodes = self.nodes.clone();
        fn populate(nodes: &mut [Value], title: &str) {
            for node in nodes {
                if node["attrs"]["bind"] == "title" {
                    node["attrs"]["value"] = json!(title);
                }
                if let Some(items) = node["children"].as_array_mut() {
                    populate(items, title);
                }
            }
        }
        populate(&mut nodes, &self.title);
        Ok(json!({"jotl":"0.6","children":nodes}))
    }
    fn call(&mut self, name: &str, args: &[Value]) -> Result<(), Fault> {
        match name {
            "save" => {
                assert_eq!(args.len(), 1);
                self.received.push(args[0].clone());
                if args[0]["username"] == "reserved" {
                    return Err(Fault::application("Name in use."));
                }
            }
            "cancel" => self.cancelled = true,
            "replace" => self.nodes = args.to_vec(),
            "change" => self.changes.extend_from_slice(args),
            _ => return Err(Fault::unknown(name)),
        }
        Ok(())
    }
    fn bind(&mut self, name: &str, value: Value) -> Result<(), Fault> {
        if name != "title" {
            return Err(Fault::unknown(name));
        }
        self.title = jotkit::decode(value)?;
        Ok(())
    }
    fn validate_field(&self, name: &str, value: Value) -> Result<(), Fault> {
        if name != "noSpaces" {
            return Err(Fault::unknown(name));
        }
        if value.as_str().is_some_and(|s| s.contains(' ')) {
            return Err(Fault::new("custom", json!({"kind":"spaces"})));
        }
        Ok(())
    }
}

struct App {
    session: Session<Editor>,
    revision: u64,
}

impl App {
    fn new(nodes: Vec<Value>) -> Self {
        Self {
            session: Session::mount(Editor {
                nodes,
                title: "Original".into(),
                ..Editor::default()
            })
            .unwrap(),
            revision: 0,
        }
    }
    fn request(&mut self, mut message: Value) -> Value {
        message["revision"] = json!(self.revision);
        let out = self.session.request(message);
        self.revision = out["revision"].as_u64().unwrap();
        out
    }
    fn edit(&mut self, field: usize, value: impl Into<Value>) -> Value {
        self.request(json!({"op":"edit","field":field,"value":value.into()}))
    }
    fn press(&mut self, event: usize) -> Value {
        self.request(json!({"op":"press","event":event}))
    }
    fn blur(&mut self, field: usize) -> Value {
        self.request(json!({"op":"blur","field":field}))
    }
    fn submit(&mut self) -> Value {
        self.request(json!({"op":"submit","form":0}))
    }
    fn save(&mut self) -> Value {
        self.session.request(json!({"op":"save"}))["saved"]["model"].clone()
    }
    fn view(&mut self) -> Value {
        self.session.request(json!({"op":"view"}))["view"]["children"].clone()
    }
}

fn replace(nodes: Vec<Value>) -> Value {
    json!({"tag":"button","content":["Go"],"on":{"press":{"action":"replace","args":nodes}}})
}

fn code(out: &Value, index: usize) -> &Value {
    &out["view"]["children"][0]["children"][index]["error"]["code"]
}

#[test]
fn unnamed_editors_enforce_constraints_but_never_add_payload_keys() {
    let mut app = App::new(vec![form(vec![
        field(json!({"required":true,"bind":"title","validate":"noSpaces"})),
        field(json!({"required":true,"disabled":true})),
        field(json!({"name":"region","value":"North"})),
        button("form.submit"),
    ])]);
    app.edit(0, "");
    let blank = app.submit();
    assert_eq!(blank["ok"], false);
    assert_eq!(blank["error"]["code"], "validation");
    assert_eq!(blank["error"]["detail"][0]["name"], Value::Null);
    assert_eq!(blank["error"]["detail"][0]["field"], 0);
    assert_eq!(blank["focus"], 0);
    assert_eq!(code(&blank, 0), "required");
    app.edit(0, "Two words");
    let invalid = app.press(0);
    assert_eq!(invalid["ok"], false);
    assert_eq!(code(&invalid, 0), "custom");
    assert_eq!(app.save()["received"], json!([]));
    assert_eq!(app.save()["title"], "Two words");
    app.edit(0, "Fixed");
    assert_eq!(app.press(0)["ok"], true);
    assert_eq!(app.save()["received"], json!([{"region":"North"}]));
}

#[test]
fn adaptive_feedback_and_custom_errors_precede_a_single_atomic_dispatch() {
    let mut app = App::new(vec![form(vec![
        field(json!({"name":"username","required":true,"minLength":3,"validate":"noSpaces"})),
        button("form.submit"),
        button("form.reset"),
        button("form.cancel"),
    ])]);
    assert!(code(&app.blur(0), 0).is_null());
    assert!(code(&app.edit(0, "ad"), 0).is_null());
    assert_eq!(code(&app.blur(0), 0), "minLength");
    assert_eq!(code(&app.edit(0, "A B"), 0), "custom");
    assert_eq!(
        app.view()[0]["children"][0]["error"]["detail"]["kind"],
        "spaces"
    );
    assert!(code(&app.edit(0, "Ada"), 0).is_null());
    app.edit(0, "");
    let out = app.press(0);
    assert_eq!(out["ok"], false);
    assert_eq!(out["focus"], 0);
    assert_eq!(code(&out, 0), "required");
    assert_eq!(app.save()["received"], json!([]));
    assert!(code(&app.edit(0, "reserved"), 0).is_null());
    assert_eq!(app.submit()["error"]["code"], "action-failed");
    assert_eq!(app.view()[0]["children"][0]["attrs"]["value"], "reserved");
    assert_eq!(app.save()["received"], json!([]));
    app.edit(0, "Ava");
    assert_eq!(app.press(0)["ok"], true);
    assert_eq!(app.save()["received"], json!([{"username":"Ava"}]));
    assert_eq!(app.press(2)["ok"], true);
    assert_eq!(app.save()["cancelled"], true);
    app.press(1);
    assert_eq!(app.view()[0]["children"][0]["attrs"]["value"], "");
    assert!(code(&app.blur(0), 0).is_null());
}

#[test]
fn field_timing_overrides_form_timing_and_every_submission_checks_all_fields() {
    let mut editor = form(vec![
        field(json!({"name":"email","type":"email","required":true})),
        field(json!({"name":"title","minLength":3,"validateOn":"input"})),
        field(json!({"name":"seats","type":"number","max":6,"validateOn":"submit"})),
        field(json!({"name":"terms","type":"checkbox","required":true})),
    ]);
    editor["attrs"] = json!({"validateOn":"blur"});
    let mut app = App::new(vec![editor]);
    assert!(code(&app.edit(0, "broken"), 0).is_null());
    assert_eq!(code(&app.blur(0), 0), "email");
    assert_eq!(code(&app.edit(0, "a@b"), 0), "email");
    assert!(code(&app.blur(0), 0).is_null());
    assert_eq!(code(&app.edit(1, "ab"), 1), "minLength");
    assert!(code(&app.edit(2, 9), 2).is_null());
    assert!(code(&app.blur(2), 2).is_null());
    let failed = app.submit();
    assert_eq!(failed["error"]["detail"].as_array().unwrap().len(), 3);
    assert_eq!(failed["focus"], 1);
    assert_eq!(code(&failed, 2), "max");
    assert_eq!(code(&failed, 3), "required");
    assert_eq!(app.save()["received"], json!([]));
}

#[test]
fn retained_drafts_are_in_memory_only_and_never_bypass_disabled_or_readonly_rules() {
    let page_two = form(vec![
        field(json!({"name":"displayName","value":"Ada","readonly":true})),
        field(json!({"name":"news","type":"checkbox"})),
        field(json!({"name":"hidden","value":"x","disabled":true})),
        field(json!({"value":"no name"})),
        button("form.submit"),
    ]);
    let page_one = form(vec![
        field(json!({"name":"email","value":"default","persist":true})),
        field(json!({"name":"temp","value":"drop"})),
        replace(vec![page_two]),
    ]);
    let mut app = App::new(vec![page_one]);
    app.edit(0, "a@b.c");
    assert!(!app.save().to_string().contains("a@b.c"));
    app.press(0);
    assert_eq!(app.edit(0, "changed")["error"]["code"], "locked-field");
    assert_eq!(app.edit(2, "changed")["error"]["code"], "locked-field");
    assert_eq!(app.edit(4, "changed")["error"]["code"], "unknown-field");
    assert_eq!(app.press(0)["ok"], true);
    assert_eq!(
        app.save()["received"],
        json!([{"email":"a@b.c","displayName":"Ada","news":false}])
    );
}

#[test]
fn disabling_an_editor_or_unmounting_its_form_drops_hidden_retention() {
    let final_step = form(vec![button("form.submit")]);
    for middle in [
        vec![form(vec![
            field(json!({"name":"x","persist":true,"disabled":true})),
            replace(vec![final_step.clone()]),
        ])],
        vec![replace(vec![final_step.clone()])],
        vec![form(vec![
            button("form.reset"),
            replace(vec![final_step.clone()]),
        ])],
    ] {
        let reset = middle[0]["children"][0]["on"]["press"]["action"] == "form.reset";
        let mut app = App::new(vec![form(vec![
            field(json!({"name":"x","persist":true})),
            replace(middle),
        ])]);
        app.edit(0, "earlier");
        app.press(0);
        if reset {
            app.press(0);
        }
        app.press(usize::from(reset));
        app.press(0);
        assert_eq!(app.save()["received"], json!([{}]));
    }
}

#[test]
fn active_empty_collections_are_distinct_from_absent_and_disabled_groups() {
    let mut doc = form(vec![
        field(json!({"name":"seats[]","type":"number","value":1})),
        field(json!({"name":"seats[]","type":"number","value":2,"disabled":true})),
        field(json!({"name":"seats[]","type":"number","value":3})),
        field(json!({"name":"guest[]","disabled":true})),
    ]);
    doc["attrs"] = json!({"collections":["others"]});
    let mut app = App::new(vec![doc]);
    app.submit();
    assert_eq!(app.save()["received"], json!([{"others":[],"seats":[1,3]}]));
}

#[test]
fn editing_and_reordering_rows_keeps_each_value_with_its_key() {
    let row = |id| field(json!({"key":id,"name":"names[]","value":format!("Guest {id}")}));
    let switched = form(vec![row(1), row(0), button("form.submit")]);
    let mut app = App::new(vec![form(vec![row(0), row(1), replace(vec![switched])])]);
    assert_eq!(app.edit(0, "Cleo")["ok"], true);
    app.press(0);
    assert_eq!(app.view()[0]["children"][1]["attrs"]["value"], "Cleo");
    app.press(0);
    assert_eq!(
        app.save()["received"],
        json!([{"names":["Guest 1","Cleo"]}])
    );
}

#[test]
fn conflicting_names_in_a_new_frame_cannot_replace_the_existing_draft() {
    let bad = form(vec![
        field(json!({"name":"x[]"})),
        field(json!({"name":"x"})),
    ]);
    let mut app = App::new(vec![form(vec![
        field(json!({"name":"x"})),
        replace(vec![bad]),
    ])]);
    app.edit(0, "Kept");
    let revision = app.revision;
    assert_eq!(app.press(0)["error"]["code"], "duplicate-field");
    assert_eq!(app.revision, revision);
    assert_eq!(app.view()[0]["children"][0]["attrs"]["value"], "Kept");
}

#[test]
fn bound_state_reset_change_and_input_events_stay_in_sync() {
    let mut input = field(json!({"name":"title","bind":"title"}));
    input["on"] = json!({"change":{"action":"change","payload":true}});
    let mut app = App::new(vec![form(vec![input, button("form.reset")])]);
    app.edit(0, "New");
    app.edit(0, "Updated");
    assert_eq!(app.save()["changes"], json!([]));
    app.blur(0);
    app.blur(0);
    assert_eq!(app.save()["changes"], json!(["Updated"]));
    assert_eq!(app.save()["title"], "Updated");
    app.press(0);
    assert_eq!(app.save()["title"], "Original");
    assert_eq!(app.view()[0]["children"][0]["attrs"]["value"], "Original");
}

#[test]
fn feedback_alone_does_not_stale_a_simultaneous_keystroke_on_the_next_editor() {
    let mut app = App::new(vec![form(vec![
        field(json!({"name":"first","minLength":3})),
        field(json!({"name":"next"})),
    ])]);
    app.edit(0, "ab");
    let revision = app.revision;
    let out = app.blur(0);
    assert_eq!(code(&out, 0), "minLength");
    assert_eq!(app.revision, revision);
    let out = app
        .session
        .request(json!({"op":"edit","field":1,"value":"Z","revision":revision}));
    assert_eq!(out["ok"], true);
    assert_eq!(
        out["view"]["children"][0]["children"][1]["attrs"]["value"],
        "Z"
    );
    assert_eq!(code(&out, 0), "minLength");
}

#[test]
fn focused_editor_skips_readonly_errors_and_invalid_typed_choices_reject_early() {
    let mut app = App::new(vec![form(vec![
        field(json!({"name":"code","required":true,"readonly":true})),
        field(
            json!({"name":"role","type":"radio","required":true,"options":[{"value":1,"label":"One"}]}),
        ),
        field(json!({"name":"label","type":"checkbox"})),
    ])]);
    assert_eq!(app.submit()["focus"], 1);
    assert_eq!(app.edit(1, "1")["error"]["code"], "type-mismatch");
    assert_eq!(app.edit(2, 1)["error"]["code"], "type-mismatch");
    assert_eq!(app.edit(1, 1)["ok"], true);
    assert!(app.submit()["focus"].is_null());
}
