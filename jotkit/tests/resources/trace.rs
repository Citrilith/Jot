//! Deterministic host for the profile conformance trace. The transport retains
//! request tokens so that it can deliberately deliver obsolete replies.
use jot_account::Screen;
use jotkit::resource::{
    AccessError, Cache, Next, Optimistic, Outcome, Read, State, Subscription, Write,
};
use jotkit::{json, serde_json, Model, Session, Value};
use std::collections::BTreeMap;

#[derive(Clone)]
struct User {
    id: String,
    name: String,
}

impl User {
    fn from(event: &Value) -> Self {
        Self {
            id: text(event, "id").into(),
            name: text(event, "name").into(),
        }
    }
}

fn text<'a>(event: &'a Value, key: &str) -> &'a str {
    event[key].as_str().unwrap()
}

type List = (String, &'static str);
const PAGES: [&str; 3] = ["Home", "Profile", "Settings"];

struct Host {
    owner: Option<String>,
    screens: [Session<Screen>; 3],
    users: Cache<(), User, &'static str>,
    consumers: Vec<Subscription<()>>,
    lists: Cache<List, Vec<String>, &'static str>,
    children: Vec<Subscription<List>>,
    subject: Option<String>,
    reads: BTreeMap<String, Read<()>>,
    writes: BTreeMap<String, Write<()>>,
    list_reads: Vec<Read<List>>,
}

impl Host {
    fn new() -> Self {
        Self {
            owner: None,
            screens: std::array::from_fn(|_| Session::new().unwrap()),
            users: Cache::new(1.try_into().unwrap()),
            consumers: Vec::new(),
            lists: Cache::new(2.try_into().unwrap()),
            children: Vec::new(),
            subject: None,
            reads: BTreeMap::new(),
            writes: BTreeMap::new(),
            list_reads: Vec::new(),
        }
    }

    fn record_read(&mut self, event: &Value, read: Read<()>) {
        assert!(self
            .reads
            .insert(text(event, "read").into(), read)
            .is_none());
    }

    fn activate(&mut self, owner: &str) {
        self.owner = Some(owner.to_owned());
        for screen in &mut self.screens {
            let out =
                screen.request(json!({"op":"session","revision":screen.revision(),"active":true}));
            assert_eq!(out["session"]["active"], true);
            assert_eq!(out["needsProps"], true);
            assert_eq!(
                out["view"]["children"][0]["content"][0],
                "Waiting for data."
            );
            let old = screen.replace_props(0, json!({"page":"Old","phase":"late","name":"stale"}));
            assert_eq!(old.unwrap_err().code, "stale-event");
        }
    }

    fn subscribe(&mut self, event: &Value) {
        self.activate(text(event, "owner"));
        // The host uses the app root as the lifetime for its shared caches.
        let owner = self.screens[0].session_scope().unwrap();
        self.users = Cache::scoped(1.try_into().unwrap(), owner.clone());
        self.lists = Cache::scoped(2.try_into().unwrap(), owner);
        for _ in PAGES {
            let (sub, read) = self.users.subscribe(()).unwrap();
            self.consumers.push(sub);
            if let Some(request) = read {
                self.record_read(event, request);
            }
        }
    }

    // Re-evaluate the actual dependency, user.id, on each accepted update.
    fn follow(&mut self, id: Option<String>) -> bool {
        if id == self.subject {
            return false;
        }
        for sub in self.children.drain(..) {
            self.lists.unsubscribe(sub).unwrap();
        }
        if let Some(key) = &id {
            for collection in ["notifications", "activity"] {
                let (sub, read) = self.lists.subscribe((key.clone(), collection)).unwrap();
                self.children.push(sub);
                self.list_reads.extend(read);
            }
        }
        self.subject = id;
        true
    }

    fn publish(&mut self, saved: bool, error: Option<&str>) {
        let (phase, id, name) = if let Some(sub) = self.consumers.first() {
            let state = self.users.state(sub).unwrap();
            let phase = if self.users.saving(sub).unwrap() {
                "saving"
            } else {
                match state {
                    State::Loading => "loading",
                    State::Refreshing(_) => "refreshing",
                    State::Ready(_) => "ready",
                    State::Failed(_) => "failed",
                    State::RefreshFailed(_, _) => "refresh failed",
                    State::Idle => panic!("mounted with no demand"),
                }
            };
            let value = state.value();
            (
                phase,
                value.map(|u| u.id.clone()),
                value.map(|u| u.name.clone()).unwrap_or_default(),
            )
        } else {
            ("signed out", None, String::new())
        };
        let changed = self.follow(id);
        self.show(phase, &name, changed || saved, error);
    }

    fn show(&mut self, phase: &str, name: &str, reset: bool, error: Option<&str>) {
        let mut batch = Vec::new();
        for (page, session) in PAGES.into_iter().zip(&mut self.screens) {
            let update = session
                .prepare_update(session.revision(), |screen| {
                    screen.replace_props(json!({"page":page,"phase":phase,"name":name}))?;
                    if reset {
                        screen.call("account.resetDraft", &[json!(name)])?;
                    }
                    if let ("Profile", Some(message)) = (page, error) {
                        screen.call("account.reject", &[json!(message)])?;
                    }
                    Ok(())
                })
                .unwrap();
            batch.push(update);
        }
        for update in batch {
            update.commit();
        }
    }

    fn edit_and_press(&mut self, draft: &Value) -> String {
        let screen = &mut self.screens[1];
        let edit = screen
            .request(json!({"op":"edit", "revision":screen.revision(), "field":0, "value":draft}));
        assert_eq!(edit["ok"], true, "{edit}");
        let pressed =
            screen.request(json!({"op":"press", "revision":screen.revision(), "event":0}));
        assert_eq!(
            pressed["effect"],
            json!({"action":"server.post", "args":["/account/rename", draft]}),
            "{pressed}"
        );
        pressed["effect"]["args"][1].as_str().unwrap().to_owned()
    }

    fn submit(&mut self, event: &Value) {
        self.edit_and_press(&event["draft"]);
        let reservation = self.users.begin_write(&self.consumers[1]).unwrap();
        assert!(self
            .writes
            .insert(text(event, "write").into(), reservation.write)
            .is_none());
    }

    fn dispatch(&mut self, event: &Value) {
        let mut saved = false;
        let mut error = None;
        match text(event, "op") {
            "mount" => self.subscribe(event),
            "readOk" => {
                let read = &self.reads[text(event, "read")];
                if !self.users.finish_read(read, Ok(User::from(event))) {
                    return;
                }
            }
            "refresh" => {
                let read = self.users.refresh(&self.consumers[0]).unwrap().unwrap();
                self.record_read(event, read);
            }
            "submit" => self.submit(event),
            "writeOk" | "writeErr" => {
                let write = &self.writes[text(event, "write")];
                let outcome = if event["op"] == "writeOk" {
                    let user = User::from(event);
                    assert_eq!(self.subject.as_ref(), Some(&user.id));
                    saved = true;
                    Outcome::Confirmed(user)
                } else {
                    error = Some(text(event, "message"));
                    Outcome::Rejected
                };
                let Some(settled) = self.users.finish_write(write, outcome) else {
                    return;
                };
                assert!(settled.read.is_none(), "unexpected user refetch");
            }
            "logout" => {
                self.owner = None;
                self.subject = None;
                for screen in &mut self.screens {
                    let out = screen.request(
                        json!({"op":"session","revision":screen.revision(),"active":false}),
                    );
                    assert_eq!(out["session"]["active"], false);
                    assert!(out.get("needsProps").is_none());
                    let retired = screen.replace_props(screen.revision(), json!({}));
                    assert_eq!(retired.unwrap_err().code, "session-required");
                }
                assert!(self.users.state(&self.consumers[0]).is_err());
                self.users.clear();
                self.lists.clear();
                self.consumers.clear();
                self.children.clear();
                return;
            }
            unknown => panic!("unknown event {unknown}"),
        }
        self.publish(saved, error);
    }

    fn snapshot(&mut self) -> Value {
        let frames = self.screens.each_mut().map(|s| {
            // Private data stays in the mounted store, never in a portable snapshot.
            let save = s.request(json!({"op":"save"}));
            assert_eq!(save["ok"], false);
            assert!(save.get("saved").is_none());
            let reply = s.request(json!({"op":"view"}));
            assert_eq!(reply["session"]["active"], self.owner.is_some());
            reply["view"]["children"].clone()
        });
        let item = |page: usize, part: &str| {
            frames[page]
                .as_array()
                .unwrap()
                .iter()
                .find(|n| n["attrs"]["part"] == part)
                .map(|n| n["content"][0].clone())
                .unwrap_or(Value::Null)
        };
        let draft = frames[1]
            .as_array()
            .unwrap()
            .iter()
            .find(|n| n["tag"] == "field")
            .map(|n| n["attrs"]["value"].clone())
            .unwrap_or(Value::Null);
        for (index, title) in PAGES.iter().enumerate() {
            if self.owner.is_some() {
                assert_eq!(frames[index][0]["content"][0], *title);
            } else {
                assert_eq!(frames[index].as_array().unwrap().len(), 1);
                assert_eq!(frames[index][0]["content"][0], "Sign in to continue.");
            }
            assert_eq!(item(index, "status"), item(0, "status"));
        }
        json!({
            "session":self.owner,
            "screens":{"home":item(0,"name"),"profile":item(1,"name"),"settings":item(2,"name")},
            "draft":draft, "formError":item(1,"error"),
            "userGets":self.reads.len(), "listGets":self.list_reads.len(), "writes":self.writes.len(),
            "phase":if self.owner.is_none() { json!("signed out") } else { item(0, "status") }
        })
    }
}

fn profile() -> usize {
    let trace: Vec<Value> = serde_json::from_str(include_str!("profile-trace.json")).unwrap();
    let mut host = Host::new();
    for step in &trace {
        let before = host.screens.each_ref().map(|s| s.revision());
        host.dispatch(&step["event"]);
        assert_eq!(
            host.snapshot(),
            step["expected"],
            "step {} {}",
            step["step"],
            step["label"]
        );
        if matches!(step["step"].as_u64(), Some(6 | 12)) {
            assert_eq!(
                host.screens.each_ref().map(|s| s.revision()),
                before,
                "stale delivery repainted a screen"
            );
        }
    }
    trace.len()
}

// A failed parent blocks both children. Once the ID is available, request
// both immediately. Retrying just the failed list keeps its successful sibling.
fn dependencies() {
    let mut host = Host::new();
    host.dispatch(&json!({"op":"mount","owner":"A","read":"initial"}));
    assert!(host
        .users
        .finish_read(&host.reads["initial"], Err("offline")));
    host.publish(false, None);
    assert_eq!(host.snapshot()["phase"], "failed");
    assert!(host.list_reads.is_empty());
    host.dispatch(&json!({"op":"refresh","read":"retry"}));
    assert!(host.users.refresh(&host.consumers[2]).unwrap().is_none());
    assert!(host.list_reads.is_empty());
    host.dispatch(&json!({"op":"readOk","read":"retry","id":"u1","name":"Sam"}));
    assert_eq!(host.list_reads.len(), 2);
    let [first, second] = &host.list_reads[..] else {
        unreachable!()
    };
    assert_eq!(first.key(), &("u1".to_owned(), "notifications"));
    assert_eq!(second.key(), &("u1".to_owned(), "activity"));
    assert!(host.lists.finish_read(second, Ok(vec!["arrived".into()])));
    assert!(host.lists.finish_read(first, Err("timeout")));
    for sub in &host.children {
        if host.lists.state(sub).unwrap().error().is_some() {
            host.list_reads.extend(host.lists.refresh(sub).unwrap());
            assert!(host.lists.refresh(sub).unwrap().is_none());
        }
    }
    assert_eq!(host.list_reads.len(), 3);
    assert_eq!(host.reads.len(), 2);
    assert_eq!(host.list_reads[2].key(), host.list_reads[0].key());
    assert!(host.lists.finish_read(&host.list_reads[2], Ok(Vec::new())));
    assert_eq!(
        host.lists
            .state(&host.children[1])
            .unwrap()
            .value()
            .unwrap(),
        &["arrived"]
    );
}

// K-06 is an independent, opt-in presentation policy. Reuse the three real
// views and the same editor, action, form draft and atomic publication code.
type Changes = Optimistic<(), User, &'static str, String>;

fn project(host: &mut Host, edits: &Changes, sub: &Subscription<()>, reset: bool, expected: &str) {
    let value = edits.visible(sub).unwrap().unwrap();
    let phase = if edits.pending(sub).unwrap() == 0 {
        "ready"
    } else {
        "pending"
    };
    let before = host.screens.each_ref().map(|s| s.revision());
    host.show(phase, &value.name, reset, None);
    let snapshot = host.snapshot();
    for name in ["home", "profile", "settings"] {
        assert_eq!(snapshot["screens"][name], expected);
    }
    assert_eq!(snapshot["draft"], expected);
    assert_eq!(snapshot["formError"], Value::Null);
    assert_eq!(snapshot["phase"], phase);
    assert_eq!(
        host.screens.each_ref().map(|s| s.revision()),
        before.map(|n| n + 1)
    );
}

#[no_mangle]
pub extern "C" fn verify_edits() -> usize {
    let mut host = Host::new();
    host.activate("A");
    let owner = host.screens[0].session_scope().unwrap();
    let mut edits = Changes::scoped(
        1.try_into().unwrap(),
        3.try_into().unwrap(),
        owner,
        |user, name| user.name.clone_from(name),
    );
    let (home, read) = edits.subscribe(()).unwrap();
    let (profile, second) = edits.subscribe(()).unwrap();
    let (settings, third) = edits.subscribe(()).unwrap();
    assert!(second.is_none() && third.is_none());
    let user = |name: &str| User {
        id: "u1".into(),
        name: name.into(),
    };
    assert!(matches!(
        edits.finish_read(&read.unwrap(), Ok(user("Sam"))),
        Some(Next::Idle)
    ));
    project(&mut host, &edits, &home, true, "Sam");

    let first = edits
        .enqueue(&profile, host.edit_and_press(&json!("Sammy")))
        .unwrap()
        .send
        .unwrap();
    assert_eq!(first.confirmed.name, "Sam");
    project(&mut host, &edits, &settings, false, "Sammy");
    let second = edits
        .enqueue(&profile, host.edit_and_press(&json!("Ada")))
        .unwrap();
    assert!(second.send.is_none());
    project(&mut host, &edits, &home, false, "Ada");
    assert_eq!(
        edits.confirmed(&settings).unwrap().value().unwrap().name,
        "Sam"
    );

    let Next::Send(next) = edits.finish_write(&first.write, Outcome::Rejected).unwrap() else {
        panic!("the newer edit must now be sent")
    };
    assert!(next.id.same_edit(&second.id));
    assert_eq!(next.confirmed.name, "Sam");
    assert_eq!(next.edit, "Ada");
    project(&mut host, &edits, &profile, false, "Ada");
    assert!(edits
        .finish_write(&first.write, Outcome::Confirmed(user("obsolete")))
        .is_none());
    assert!(matches!(
        edits.finish_write(&next.write, Outcome::Confirmed(user("Ada L."))),
        Some(Next::Idle)
    ));
    project(&mut host, &edits, &home, true, "Ada L.");

    // A subsequent account must not inherit either pending projection.
    let old = edits
        .enqueue(&profile, host.edit_and_press(&json!("private")))
        .unwrap()
        .send
        .unwrap();
    assert!(edits
        .enqueue(&profile, host.edit_and_press(&json!("later")))
        .unwrap()
        .send
        .is_none());
    host.activate("B");
    assert!(edits.finish_write(&old.write, Outcome::Rejected).is_none());
    assert!(matches!(edits.visible(&home), Err(AccessError::Disposed)));
    assert_eq!(edits.pending(&settings), Err(AccessError::Disposed));
    for root in &mut host.screens {
        let reply = root.request(json!({"op":"view"}));
        assert_eq!(reply["needsProps"], true);
        assert_eq!(
            reply["view"]["children"][0]["content"][0],
            "Waiting for data."
        );
    }
    edits.clear();
    5
}

#[no_mangle]
pub extern "C" fn verify_profile() -> usize {
    dependencies();
    profile()
}

fn main() {
    assert_eq!(verify_profile(), 13);
    assert_eq!(verify_edits(), 5);
    println!("13 profile snapshots and dependent retries passed");
    println!("5 optimistic profile frames and owner replacement passed");
}
