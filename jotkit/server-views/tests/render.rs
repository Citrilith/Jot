use jot_server_views::{render, Error};
use serde_json::{json, Value};

const PROGRAM: &str = r#">> actions:
  post(path: String, id: Int)
<< actions
>> document:
  > main [part="program"]:
    > heading.1: &title <
    > link [url="/desk"]: Overview <
    ~> for (&events as $e):
      > form [on.submit=@post("/desk/book", $e.id)]:
        > heading.2: $e.title <
        > text.muted: $e.place <
        !> field [type=email name="email" label="Email" required=true]
        > button.primary [on.press=@form.submit]: Reserve <
      < form
    <~
  < main
<< document"#;

fn schedule() -> Value {
    json!({
        "title":"Fieldday",
        "events":[
            {"id":3,"title":"Folk","place":"North"},
            {"id":4,"title":"Strings","place":"South"}
        ]
    })
}

#[test]
fn loop_keys_fields_links_and_actions_keep_their_types() {
    let ir = render(PROGRAM, &schedule()).unwrap();
    assert_eq!(ir["jotl"], "0.6");
    let nodes = &ir["children"][0]["children"];
    assert_eq!(nodes[0]["content"], json!(["Fieldday"]));
    assert_eq!(nodes[1]["attrs"]["url"], "/desk");
    assert_eq!(nodes[1]["children"][0]["content"], json!(["Overview"]));
    for (i, id) in [3, 4].into_iter().enumerate() {
        let form = &nodes[i + 2];
        assert_eq!(form["attrs"]["key"], id);
        assert_eq!(
            form["on"]["submit"],
            json!({"action":"post","args":["/desk/book",id]})
        );
        assert_eq!(
            form["children"][2],
            json!({"tag":"field","attrs":{
                "type":"email","name":"email","label":"Email","required":true
            }})
        );
        assert_eq!(
            form["children"][3]["on"]["press"],
            json!({"action":"form.submit"})
        );
    }
}

#[test]
fn fresh_data_does_not_become_code_or_leak_across_renders() {
    let mut data = schedule();
    let text = r#"</script> <b>&amp;</b> " ` $e.title @post("/bad")"#;
    data["events"][0]["title"] = json!(text);
    let output = render(PROGRAM, &data).unwrap();
    assert_eq!(
        output["children"][0]["children"][2]["children"][0]["content"],
        json!([text])
    );
    data["events"] = json!([]);
    let second = render(PROGRAM, &data).unwrap();
    assert_eq!(
        second["children"][0]["children"].as_array().unwrap().len(),
        2
    );
    let updated = PROGRAM.replace("heading.1", "heading.2");
    assert_eq!(
        render(&updated, &data).unwrap()["children"][0]["children"][0]["variant"],
        "2"
    );
}

#[test]
fn scripts_and_imports_are_unavailable() {
    for (header, code) in [
        (
            ">> script:\n  state title = \"Local\"\n<< script",
            "unsupported-script",
        ),
        (
            r#">> props [from="./types.jots" type="Page"]"#,
            "invalid-declaration",
        ),
    ] {
        let source = format!("{header}\n>> document:\n  > text: &title <\n<< document");
        assert!(
            matches!(render(&source, &schedule()), Err(Error::Template { code: c, .. }) if c == code)
        );
    }
}

#[test]
fn diagnostics_redact_sensitive_values_and_do_not_poison_the_cache() {
    let mut invalid = schedule();
    invalid["events"][1]["id"] = json!(85981234);
    invalid["events"][0]["id"] = json!(85981234);
    let error = render(PROGRAM, &invalid).unwrap_err();
    assert!(!format!("{error:?} {error}").contains("85981234"));
    assert!(matches!(error, Error::Template { code, .. } if code == "duplicate-key"));
    assert!(render(PROGRAM, &schedule()).is_ok());
    invalid["events"][0]["id"] = json!("3");
    assert!(render(PROGRAM, &invalid).is_err());
}

#[test]
fn text_measurements_match_the_cli() {
    let source =
        ">> document:\n  > text: &title.length <\n  > text: &title.byteLength <\n<< document";
    let ir = render(source, &json!({"title":"e\u{301}"})).unwrap();
    assert_eq!(ir["children"][0]["content"], json!(["1"]));
    assert_eq!(ir["children"][1]["content"], json!(["3"]));
}

#[test]
fn large_inputs_and_unsafe_ids_fail_closed() {
    let mut data = schedule();
    data["events"][0]["id"] = json!(9_007_199_254_740_993u64);
    assert_eq!(render(PROGRAM, &data), Err(Error::UnsafeInteger));
    let deep = (0..70).fold(Value::Null, |v, _| Value::Array(vec![v]));
    assert_eq!(render(PROGRAM, &deep), Err(Error::Limit));
    assert_eq!(render(&"x".repeat(131073), &schedule()), Err(Error::Limit));
    assert_eq!(
        render(PROGRAM, &json!({"title":"x".repeat(524288)})),
        Err(Error::Limit)
    );
    assert!(render(PROGRAM, &schedule()).is_ok());
}

#[test]
fn a_large_expansion_does_not_break_the_next_request() {
    let body = "  > text: &body <\n".repeat(12);
    let source = format!(">> document:\n{body}<< document");
    let data = json!({"body":"a".repeat(192 * 1024)});
    assert_eq!(render(&source, &data), Err(Error::Limit));
    assert!(render(PROGRAM, &schedule()).is_ok());
}

#[test]
fn worker_threads_render_independent_requests() {
    std::thread::scope(|scope| {
        for n in 0..3 {
            scope.spawn(move || {
                for request in 0..10 {
                    let title = format!("Schedule {n}–{request}");
                    let ir = render(PROGRAM, &json!({"title": title, "events": []})).unwrap();
                    assert_eq!(ir["children"][0]["children"][0]["content"][0], title);
                }
            });
        }
    });
}
