use jotkit::resource::{Boundary, Lifetime, Loader, Reads};
use jotkit::{json, Fault, Model, Session, Value};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct User {
    id: i32,
    name: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct Problem {
    message: String,
}

#[derive(Default, Clone, Serialize, Deserialize)]
struct Feed {
    hidden: bool,
    extra: bool,
    invalid: bool,
    count: usize,
}

fn me(reads: &mut Reads, b: &mut Boundary) -> Option<User> {
    reads.read::<User, Problem>(
        b,
        Loader::new("account.user", "api.current", json!([]), Lifetime::Session)
            .shapes(Value::is_object, Value::is_object),
    )
}

impl Model for Feed {
    const SCHEMA: &'static str = "feed";
    const REQUIRES_SESSION: bool = true;
    fn render(&self) -> Result<Value, Fault> {
        self.render_with(&mut Reads::default())
    }

    fn render_with(&self, reads: &mut Reads) -> Result<Value, Fault> {
        let mut out = vec![json!({"tag":"text","content":[self.count.to_string()]})];
        let mut b = Boundary::default();
        if !self.hidden {
            let first = me(reads, &mut b);
            let second = me(reads, &mut b);
            if let Some(user) = first {
                let other = second.unwrap();
                assert_eq!(user.id, other.id);
                let list = reads.read::<Vec<i32>, Problem>(
                    &mut b,
                    Loader::new(
                        "account.list",
                        "api.list",
                        json!([user.id]),
                        Lifetime::Session,
                    ),
                );
                if self.extra {
                    reads.read::<String, Problem>(
                        &mut b,
                        Loader::new(
                            "account.more",
                            "api.more",
                            json!([user.id]),
                            Lifetime::Screen,
                        ),
                    );
                }
                if b.visible() {
                    out.push(json!({"tag":"text","content":[format!("{} / {:?}",user.name,list.unwrap())]}));
                }
            }
            if b.loading() {
                out.push(json!({"tag":"text","content":["Busy"]}));
            }
            if b.refreshing() {
                out.push(json!({"tag":"text","content":["Updating"]}));
            }
            if let Some(error) = b.error::<Problem>() {
                out.push(
                    json!({"tag":"button","content":[error.message],"on":{"press":b.retry()}}),
                );
            }
        }
        if self.invalid {
            out.push(json!({"tag":"text","attrs":{"key":0}}));
            out.push(json!({"tag":"text","attrs":{"key":0}}));
        }
        Ok(json!({"jotl":"0.6","children":out}))
    }

    fn call(&mut self, name: &str, _: &[Value]) -> Result<(), Fault> {
        Err(Fault::unknown(name))
    }
}

type App = Session<Feed>;

fn enter(app: &mut App) -> Value {
    let v = app.request(json!({"op":"session","active":true,"revision":app.revision()}));
    assert_eq!(v["ok"], true);
    v
}

fn view(app: &mut App) -> Value {
    app.request(json!({"op":"view"}))
}

fn read(v: &Value, name: &str) -> String {
    v["reads"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["resource"] == name)
        .unwrap()["request"]
        .as_str()
        .unwrap()
        .to_string()
}

fn reply(app: &mut App, id: &str, value: Value) -> Value {
    app.request(json!({"op":"resolve","request":id,"value":value}))
}

fn fail(app: &mut App, id: &str, message: &str) -> Value {
    app.request(json!({"op":"reject","request":id,"error":{"message":message}}))
}

fn refresh(app: &mut App, resource: &str) -> Value {
    app.request(json!({"op":"refresh","revision":app.revision(),"resource":resource}))
}

fn edit(app: &mut App, f: impl FnOnce(&mut Feed)) -> Value {
    app.update(app.revision(), |m| {
        f(m);
        Ok(())
    })
    .unwrap()
}

fn text(v: &Value) -> String {
    v["view"]["children"]
        .as_array()
        .unwrap()
        .iter()
        .map(|n| n["content"][0].as_str().unwrap())
        .collect::<Vec<_>>()
        .join(" ")
}

#[test]
fn dependency_waits_for_valid_reply_and_survives_unrelated_edits() {
    let mut app = App::new().unwrap();
    assert!(view(&mut app).get("reads").is_none());
    let start = enter(&mut app);
    assert_eq!(text(&start), "0 Busy");
    assert_eq!(start["reads"].as_array().unwrap().len(), 1);
    let token = read(&start, "account.user");
    let updated = edit(&mut app, |m| {
        m.count += 1;
        m.extra = true;
    });
    assert_eq!(start["reads"], updated["reads"]);
    for bad in [
        json!(null),
        json!({"id":"0","name":"x"}),
        json!([7, "Sam"]),
        json!({"id":0,"name":"x","extra":true}),
    ] {
        let error = reply(&mut app, &token, bad);
        assert_eq!(error["error"]["code"], "invalid-reply");
        assert_eq!(view(&mut app), updated);
    }
    let ready = reply(&mut app, &token, json!({"id":7,"name":"Sam"}));
    assert_eq!(text(&ready), "1 Busy");
    assert_eq!(ready["reads"].as_array().unwrap().len(), 2);
    assert_eq!(ready["reads"][0]["method"], "api.list");
    assert_eq!(ready["reads"][1]["args"], json!([7]));
    assert_eq!(
        reply(&mut app, &token, json!(null))["error"]["code"],
        "stale-read"
    );
    let more = reply(&mut app, &read(&ready, "account.more"), json!("New"));
    let done = reply(&mut app, &read(&more, "account.list"), json!([1, 2]));
    assert_eq!(text(&done), "1 Sam / [1, 2]");
    assert_eq!(done["reads"], json!([]));
}

#[test]
fn retry_only_restarts_failed_keys_and_refresh_preserves_confirmed_content() {
    let mut app = App::new().unwrap();
    let parent = read(&enter(&mut app), "account.user");
    let failed = fail(&mut app, &parent, "Again");
    assert_eq!(text(&failed), "0 Again");
    assert_eq!(failed["reads"], json!([]));
    let press = json!({"op":"press","revision":app.revision(),"event":0});
    let next = app.request(press.clone());
    assert_eq!(app.request(press)["error"]["code"], "stale-event");
    let again = read(&next, "account.user");
    assert_ne!(again, parent);
    let ready = reply(&mut app, &again, json!({"id":7,"name":"Sam"}));
    let list = read(&ready, "account.list");
    let done = reply(&mut app, &list, json!([7]));
    assert_eq!(text(&done), "0 Sam / [7]");
    let reloading = refresh(&mut app, "account.user");
    assert_eq!(text(&reloading), "0 Sam / [7] Updating");
    assert_eq!(refresh(&mut app, "account.user"), reloading);
    let rejected = fail(&mut app, &read(&reloading, "account.user"), "Offline");
    assert_eq!(text(&rejected), "0 Sam / [7] Offline");
    let retry = app.request(json!({"op":"press","revision":app.revision(),"event":0}));
    let same = reply(
        &mut app,
        &read(&retry, "account.user"),
        json!({"id":7,"name":"Ada"}),
    );
    assert_eq!(same["reads"], json!([]));
    assert_eq!(text(&same), "0 Ada / [7]");
    let obsolete = read(&refresh(&mut app, "account.list"), "account.list");
    let swap = read(&refresh(&mut app, "account.user"), "account.user");
    let changed = reply(&mut app, &swap, json!({"id":8,"name":"Bea"}));
    assert_eq!(changed["reads"][0]["args"], json!([8]));
    assert_eq!(text(&changed), "0 Busy");
    assert_eq!(
        reply(&mut app, &obsolete, json!([0]))["error"]["code"],
        "stale-read"
    );
}

#[test]
fn last_unsubscribe_and_owner_changes_reject_late_work() {
    let mut app = App::new().unwrap();
    let first = read(&enter(&mut app), "account.user");
    let hidden = edit(&mut app, |m| m.hidden = true);
    assert_eq!(hidden["reads"], json!([]));
    let second = read(&edit(&mut app, |m| m.hidden = false), "account.user");
    assert_ne!(first, second);
    let remounted = app.request(json!({"op":"remount"}));
    assert_eq!(second, read(&remounted, "account.user"));
    let swapped = enter(&mut app);
    let third = read(&swapped, "account.user");
    let mut other = App::new().unwrap();
    let foreign = read(&enter(&mut other), "account.user");
    for old in [first, second, foreign] {
        assert_eq!(
            fail(&mut app, &old, "Private")["error"]["code"],
            "stale-read"
        );
        assert_eq!(view(&mut app), swapped);
    }
    let logout = app.request(json!({"op":"session","active":false,"revision":app.revision()}));
    assert_eq!(text(&logout), "Sign in to continue.");
    assert_eq!(
        fail(&mut app, &third, "Private")["error"]["code"],
        "session-required"
    );
    assert_eq!(view(&mut app), logout);
    enter(&mut app);
    assert_eq!(
        fail(&mut app, &third, "Private")["error"]["code"],
        "stale-read"
    );
}

#[test]
fn candidate_reads_only_become_observable_after_valid_publication() {
    let mut app = App::new().unwrap();
    let user = read(&enter(&mut app), "account.user");
    let v = reply(&mut app, &user, json!({"id":4,"name":"Ada"}));
    let change = app.update(app.revision(), |m| {
        m.invalid = true;
        m.extra = true;
        Ok(())
    });
    assert!(change.is_err());
    assert_eq!(view(&mut app), v);
    let prepared = app
        .prepare_update(app.revision(), |m| {
            m.extra = true;
            Ok(())
        })
        .unwrap();
    drop(prepared);
    assert_eq!(view(&mut app), v);
    let shown = edit(&mut app, |m| m.extra = true);
    let more = read(&shown, "account.more");
    let list = read(&shown, "account.list");
    let failed = fail(&mut app, &more, "second");
    assert_eq!(text(&failed), "0 second");
    let both = fail(&mut app, &list, "first");
    assert_eq!(text(&both), "0 first");
    let retry = app.request(json!({"op":"press","revision":app.revision(),"event":0}));
    assert_eq!(retry["reads"].as_array().unwrap().len(), 2);
    let new_list = read(&retry, "account.list");
    assert_ne!(new_list, list);
    let new_more = read(&retry, "account.more");
    assert_ne!(new_more, more);
    let remount = app.request(json!({"op":"remount"}));
    assert_eq!(remount["reads"].as_array().unwrap().len(), 1);
    assert_eq!(read(&remount, "account.list"), new_list);
    assert_eq!(
        fail(&mut app, &new_more, "retired screen")["error"]["code"],
        "stale-read"
    );
}
