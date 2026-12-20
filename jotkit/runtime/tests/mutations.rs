use jotkit::resource::{Boundary, Lifetime, Loader, Mutation, Reads, WriteReply};
use jotkit::{json, Fault, Model, Session, Value};
use serde::{Deserialize, Serialize};

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct Person {
    id: String,
    name: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Problem {
    message: String,
}

#[derive(Default, Clone, Serialize, Deserialize)]
struct Editor {
    saving: bool,
    note: String,
    invalid: bool,
    hidden: bool,
    subject: String,
}

const PROFILE: &str = "account.user";

impl Model for Editor {
    const SCHEMA: &'static str = "save1";
    const REQUIRES_SESSION: bool = true;
    fn render(&self) -> Result<Value, Fault> {
        self.render_with(&mut Reads::default())
    }

    fn render_with(&self, reads: &mut Reads) -> Result<Value, Fault> {
        let mut b = Boundary::default();
        let mut out = Vec::new();
        if !self.hidden {
            let user = reads.read::<Person, Problem>(
                &mut b,
                Loader::new(PROFILE, "api.me", json!([self.subject]), Lifetime::Session)
                    .shapes(Value::is_object, Value::is_object),
            );
            if let Some(user) = user {
                let notices = reads.read::<Vec<String>, Problem>(
                    &mut b,
                    Loader::new(
                        "account.list",
                        "api.list",
                        json!([user.id]),
                        Lifetime::Session,
                    ),
                );
                out.push(json!({"tag":"text","content":[user.name]}));
                out.push(json!({"tag":"text","content":[self.note]}));
                out.push(
                    json!({"tag":"text","content":[if self.saving {"Saving"} else {"Ready"}]}),
                );
                out.push(
                    json!({"tag":"form","on":{"submit":{"action":"save"}},"children":[
                        {"tag":"field","attrs":{"name":"name","required":true,"label":"Name"}},
                        {"tag":"button","on":{"press":{"action":"form.submit"}},"content":["Save"]}
                    ]}),
                );
                for action in ["direct", "invalid", "wrong"] {
                    out.push(json!({"tag":"button","on":{"press":{"action":action,"args":[{"name":"New"}]}},"content":[action]}));
                }
                if let Some(list) = notices {
                    out.push(json!({"tag":"text","content":[list.join(",")]}));
                }
                if self.invalid {
                    out.push(json!({"tag":"text","attrs":{"key":"copy"}}));
                    out.push(json!({"tag":"text","attrs":{"key":"copy"}}));
                }
            }
        }
        if let Some(e) = b.error::<Problem>() {
            out.push(json!({"tag":"button","content":[format!("Read error {}",e.message)],"on":{"press":b.retry()}}));
        }
        Ok(json!({"jotl":"0.6","children":out}))
    }
    fn call(&mut self, name: &str, _: &[Value]) -> Result<(), Fault> {
        Err(Fault::unknown(name))
    }
    fn launch(&mut self, name: &str, args: &[Value]) -> Result<Option<Mutation>, Fault> {
        let mut write = Mutation::replace::<Person, Problem>(PROFILE, "api.update", json!(args));
        match name {
            "direct" => {}
            "wrong" => write = Mutation::replace::<String, Problem>(PROFILE, "api.bad", json!([])),
            "invalid" => self.invalid = true,
            "save" => {
                self.note.clear();
                self.saving = true;
                write = write.then("finish", json!([args[0]["name"], "private-local"]));
            }
            _ => return Err(Fault::unknown(name)),
        }
        Ok(Some(write))
    }
    fn resume(&mut self, name: &str, locals: &Value, result: WriteReply) -> Result<(), Fault> {
        assert_eq!(name, "finish");
        assert_eq!(locals[1], "private-local");
        self.saving = false;
        self.note = match result {
            WriteReply::Confirmed(v) => format!("Saved {} as {}", locals[0], v["name"]),
            WriteReply::Rejected(e) => format!("Save error {}", e["message"].as_str().unwrap()),
            WriteReply::Uncertain => "Check server".into(),
            WriteReply::Superseded => String::new(),
        };
        Ok(())
    }
}

struct Host(Session<Editor>);
impl Host {
    fn run(&mut self, mut msg: Value) -> Value {
        if matches!(
            msg["op"].as_str(),
            Some("session" | "press" | "submit" | "edit" | "refresh")
        ) {
            msg["revision"] = json!(self.0.revision());
        }
        self.0.request(msg)
    }
    fn view(&mut self) -> Value {
        self.run(json!({"op":"view"}))
    }
    fn open() -> Self {
        let mut host = Self(Session::new().unwrap());
        let v = host.run(json!({"op":"session","active":true}));
        let v = host.run(json!({"op":"resolve","request":v["reads"][0]["request"],"value":{"id":"s","name":"Sam"}}));
        let v =
            host.run(json!({"op":"resolve","request":v["reads"][0]["request"],"value":["Booked"]}));
        assert_eq!(v["reads"], json!([]));
        assert_eq!(v["writes"], Value::Null);
        host
    }
    fn edit(&mut self, name: &str) -> Value {
        let v = self.run(json!({"op":"edit","field":0,"value":name}));
        assert_eq!(v["ok"], true);
        v
    }
    fn save(&mut self) -> Value {
        self.edit("Ada");
        let v = self.run(json!({"op":"submit","form":0}));
        assert_eq!(v["ok"], true, "{v}");
        assert_eq!(v["writes"].as_array().unwrap().len(), 1);
        assert_eq!(v["writes"][0]["method"], "api.update");
        assert_eq!(v["writes"][0]["args"], json!([{"name":"Ada"}]));
        assert!(!v.to_string().contains("private-local"));
        assert!(v.to_string().contains("Saving"));
        v["writes"][0]["request"].clone()
    }
    fn confirm(&mut self, token: &Value) -> Value {
        self.run(json!({"op":"confirm","request":token,"value":{"id":"s","name":"Ada L."}}))
    }
    fn decline(&mut self, token: &Value) -> Value {
        self.run(json!({"op":"decline","request":token,"error":{"message":"Name taken"}}))
    }
}

#[test]
fn confirmed_write_replaces_the_base_fences_prior_reads_and_preserves_newer_edits() {
    let mut app = Host::open();
    let refresh = json!({"op":"refresh","resource":PROFILE});
    let prior = app.run(refresh.clone())["reads"][0]["request"].clone();
    let id = app.save();
    assert_ne!(id, prior);
    let staged = app.view();
    assert_eq!(staged["reads"], json!([]));
    assert_eq!(app.run(refresh), staged);
    assert_eq!(
        app.run(json!({"op":"press","event":1}))["error"]["code"],
        "write-busy"
    );
    assert_eq!(
        app.run(json!({"op":"resolve","request":prior,"value":{"id":"s","name":"Old"}}))["error"]
            ["code"],
        "stale-read"
    );
    assert_eq!(app.view(), staged);
    let later = app.edit("New draft");
    assert_eq!(later["writes"], staged["writes"]);
    let v = app.confirm(&id);
    assert_eq!(v["revision"], later["revision"].as_u64().unwrap() + 1);
    assert_eq!(v["reads"], json!([]));
    assert_eq!(v["writes"], Value::Null);
    assert_eq!(v["view"]["children"][0]["content"][0], "Ada L.");
    assert_eq!(
        v["view"]["children"][1]["content"][0],
        r#"Saved "Ada" as "Ada L.""#
    );
    assert!(v.to_string().contains("New draft"));
    assert!(v.to_string().contains("Booked"));
    assert_eq!(app.decline(&id)["error"]["code"], "stale-write");
    assert_eq!(app.view(), v);
}

#[test]
fn failed_saves_are_distinct_from_read_errors_and_invalid_replies_do_not_commit() {
    let mut app = Host::open();
    let id = app.save();
    let before = app.view();
    for value in [
        json!(["s", "Bee"]),
        json!({"id":"other","name":"Other"}),
        json!({"id":"s","name":4}),
        json!({"id":"s","name":"A","extra":0}),
    ] {
        let bad = app.run(json!({"op":"confirm","request":id,"value":value}));
        assert_eq!(bad["error"]["code"], "invalid-reply");
        assert_eq!(app.view(), before);
    }
    for value in [json!(["err"]), json!({"why":"no"})] {
        let bad = app.run(json!({"op":"decline","request":id,"error":value}));
        assert_eq!(bad["error"]["code"], "invalid-reply");
        assert_eq!(app.view(), before);
    }
    let v = app.decline(&id);
    assert_eq!(v["view"]["children"][0]["content"][0], "Sam");
    assert_eq!(
        v["view"]["children"][1]["content"][0],
        "Save error Name taken"
    );
    assert!(v.to_string().contains("Ada"));
    assert!(!v.to_string().contains("Read error"));
    assert_eq!(v["reads"], json!([]));
    assert_eq!(v["actionError"], Value::Null);
    assert_eq!(app.confirm(&id)["error"]["code"], "stale-write");
    let direct = app.run(json!({"op":"press","event":1}));
    let v = app.decline(&direct["writes"][0]["request"]);
    assert_eq!(v["actionError"]["detail"]["message"], "Name taken");
    assert_eq!(app.view()["actionError"], Value::Null);
}

#[test]
fn invalid_submits_and_failed_candidate_frames_never_publish_writes() {
    let mut app = Host::open();
    let invalid = app.run(json!({"op":"press","event":0}));
    assert_eq!(invalid["error"]["code"], "validation");
    assert_eq!(invalid["writes"], Value::Null);
    let before = app.view();
    assert_eq!(
        app.run(json!({"op":"press","event":2}))["error"]["code"],
        "duplicate-key"
    );
    assert_eq!(
        app.run(json!({"op":"press","event":3}))["error"]["code"],
        "incompatible-write"
    );
    assert_eq!(app.view(), before);
}

#[test]
fn uncertain_write_requires_reconciliation_even_after_a_failed_read() {
    let mut app = Host::open();
    let id = app.save();
    let v = app.run(json!({"op":"uncertain","request":id}));
    assert_eq!(v["view"]["children"][0]["content"][0], "Sam");
    assert_eq!(v["actionError"]["code"], "write-uncertain");
    assert_eq!(v["reads"].as_array().unwrap().len(), 1);
    let r = &v["reads"][0]["request"];
    assert_eq!(
        app.run(json!({"op":"press","event":1}))["error"]["code"],
        "reconcile"
    );
    let v = app.run(json!({"op":"reject","request":r,"error":{"message":"Offline"}}));
    assert!(v.to_string().contains("Read error Offline"));
    assert_eq!(
        app.run(json!({"op":"press","event":1}))["error"]["code"],
        "reconcile"
    );
    let v = app.run(json!({"op":"refresh","resource":PROFILE}));
    let v=app.run(json!({"op":"resolve","request":v["reads"][0]["request"],"value":{"id":"s","name":"Latest"}}));
    assert_eq!(v["view"]["children"][0]["content"][0], "Latest");
    let next = app.save();
    assert_ne!(id, next);
}

#[test]
fn screen_exit_detaches_the_continuation_and_owner_replacement_revokes_the_request() {
    let mut app = Host::open();
    let id = app.save();
    let hidden = app
        .0
        .update(app.0.revision(), |m| {
            m.hidden = true;
            Ok(())
        })
        .unwrap();
    assert_eq!(hidden["writes"][0]["request"], id);
    let v = app.run(json!({"op":"remount"}));
    assert_eq!(v["writes"][0]["request"], id);
    let v = app.confirm(&id);
    assert_eq!(v["view"]["children"][0]["content"][0], "Ada L.");
    assert_eq!(v["view"]["children"][1]["content"][0], "");
    let late = app.save();
    let fresh = app.run(json!({"op":"session","active":true}));
    assert_eq!(fresh["writes"], Value::Null);
    assert_eq!(fresh["reads"].as_array().unwrap().len(), 1);
    assert_eq!(app.confirm(&late)["error"]["code"], "stale-write");
    assert_eq!(app.decline(&late)["error"]["code"], "stale-write");
    assert_eq!(app.view(), fresh);
}

#[test]
fn a_new_resource_key_releases_the_saving_flag_and_discards_the_old_reply() {
    let mut app = Host::open();
    let old = app.save();
    let v = app
        .0
        .update(app.0.revision(), |model| {
            model.subject = "b".into();
            Ok(())
        })
        .unwrap();
    assert_eq!(v["writes"], Value::Null);
    assert_eq!(v["reads"][0]["args"], json!(["b"]));
    assert_eq!(app.confirm(&old)["error"]["code"], "stale-write");
    let v = app.run(
        json!({"op":"resolve","request":v["reads"][0]["request"],"value":{"id":"b","name":"Bee"}}),
    );
    assert!(v.to_string().contains("Ready"));
    assert!(!v.to_string().contains("Saving"));
    assert!(!v.to_string().contains("Sam"));
    assert_ne!(app.save(), old);
}

#[derive(Default, Clone, Serialize, Deserialize)]
struct LocalEditor;

impl Model for LocalEditor {
    const SCHEMA: &'static str = "public";
    fn render(&self) -> Result<Value, Fault> {
        self.render_with(&mut Reads::default())
    }
    fn render_with(&self, reads: &mut Reads) -> Result<Value, Fault> {
        reads.read::<Person, Problem>(
            &mut Boundary::default(),
            Loader::new(PROFILE, "get", json!([]), Lifetime::App),
        );
        Ok(json!({"jotl":"0.6","children":[{"tag":"button","on":{"press":{"action":"save"}}}]}))
    }
    fn call(&mut self, name: &str, _: &[Value]) -> Result<(), Fault> {
        Err(Fault::unknown(name))
    }
    fn launch(&mut self, _: &str, _: &[Value]) -> Result<Option<Mutation>, Fault> {
        Ok(Some(Mutation::replace::<Person, Problem>(
            PROFILE,
            "update",
            json!(["Bee"]),
        )))
    }
}

#[test]
fn snapshots_never_capture_or_replace_a_suspended_editor() {
    let mut app = Session::<LocalEditor>::new().unwrap();
    let v = app.request(json!({"op":"view"}));
    let v = app.request(
        json!({"op":"resolve","request":v["reads"][0]["request"],"value":{"id":"b","name":"Bee"}}),
    );
    let save = json!({"op":"save"});
    let saved = app.request(save.clone())["saved"].clone();
    let v = app.request(json!({"op":"press","revision":v["revision"],"event":0}));
    assert_eq!(app.request(save.clone())["error"]["code"], "pending-write");
    assert_eq!(
        app.request(json!({"op":"restore","saved":saved}))["error"]["code"],
        "pending-write"
    );
    let v=app.request(json!({"op":"confirm","request":v["writes"][0]["request"],"value":{"id":"b","name":"Bella"}}));
    assert_eq!(v["ok"], true);
    assert_eq!(app.request(save)["saved"], saved);
}
