use super::*;
use axum::body::{to_bytes, Body as HttpBody};
use festival::Command;
use serde_json::Value;
use tower::ServiceExt;
use Account::*;

struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        let root = env::temp_dir().join(format!("fieldday-{}", random_id().unwrap()));
        fs::create_dir(&root).unwrap();
        Self(root.canonicalize().unwrap())
    }
    fn path(&self) -> PathBuf {
        self.0.join("event.json")
    }
    fn open(&self) -> Store {
        Store::open(self.path()).unwrap()
    }
    fn app(&self) -> Router {
        routes(HOST.into(), self.0.clone(), self.open())
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

const HOST: &str = "127.0.0.1:12345";
async fn call(app: &Router, path: &str, bearer: &str, body: Option<Value>) -> (u16, Value) {
    let request = Request::builder()
        .uri(path)
        .header("host", HOST)
        .header("origin", format!("http://{HOST}"))
        .header("authorization", format!("Bearer {bearer}"))
        .header("content-type", "application/json")
        .method(if body.is_some() { "POST" } else { "GET" })
        .body(body.map_or_else(HttpBody::empty, |v| HttpBody::from(v.to_string())))
        .unwrap();
    let res = app.clone().oneshot(request).await.unwrap();
    assert_eq!(res.headers()["cache-control"], "no-store");
    let status = res.status().as_u16();
    let bytes = to_bytes(res.into_body(), 65536).await.unwrap();
    (
        status,
        if bytes.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&bytes).unwrap()
        },
    )
}

async fn enter(app: &Router, id: &str) -> String {
    let (status, body) = call(app, "/login", "", Some(json!({"account":id}))).await;
    assert_eq!(status, 200);
    assert_eq!(body["organizer"], id == "desk");
    body["token"].as_str().unwrap().to_owned()
}

fn command(key: &str, kind: &str, id: u32) -> Commit {
    Commit {
        request: key.into(),
        command: Command {
            kind: kind.into(),
            id,
            ..Default::default()
        },
    }
}
fn book(key: &str, id: u32, email: &str) -> Commit {
    let mut input = command(key, "book", id);
    input.command.name = "Alex Kim".into();
    input.command.email = email.into();
    input
}
fn schedule(key: &str, id: u32, version: u32, seats: u32) -> Commit {
    let mut input = command(key, if id == 0 { "create" } else { "edit" }, id);
    let cmd = &mut input.command;
    cmd.title = "Open stage".into();
    cmd.place = "Park".into();
    cmd.time = "1:00 PM".into();
    cmd.category = "Music".into();
    cmd.detail = "All ages".into();
    cmd.seats = seats;
    cmd.version = version;
    input
}

#[tokio::test]
async fn race_last_seat_has_one_winner_and_one_visible_revision() {
    let folder = Fixture::new();
    let app = folder.app();
    let a = enter(&app, "rowan").await;
    let b = enter(&app, "mira").await;
    let desk = enter(&app, "desk").await;
    let (created, _) = call(
        &app,
        "/commit",
        &desk,
        Some(json!(schedule("create", 0, 0, 1))),
    )
    .await;
    assert_eq!(created, 200);
    for user in [&a, &b] {
        let (_, snap) = call(&app, "/snapshot", user, None).await;
        assert_eq!(snap["cursor"], 2);
        assert_eq!(snap["value"]["events"][3]["taken"], 0);
        assert_eq!(snap["value"]["tickets"], json!([]));
    }
    let (ra, rb) = tokio::join!(
        call(
            &app,
            "/commit",
            &a,
            Some(json!(book("same-key", 4, "one@example.test")))
        ),
        call(
            &app,
            "/commit",
            &b,
            Some(json!(book("same-key", 4, "two@example.test")))
        )
    );
    let (winner, loser, other) = if ra.0 == 200 {
        (ra, rb, b)
    } else {
        (rb, ra, a)
    };
    assert_eq!(winner.0, 200);
    assert_eq!(winner.1["value"]["tickets"][0]["mine"], true);
    assert_eq!(loser.0, 409);
    assert_eq!(loser.1["code"], "sold-out");
    let (status, updated) = call(&app, "/snapshot?after=2", &other, None).await;
    assert_eq!(status, 200);
    assert_eq!(updated["cursor"], 3);
    assert_eq!(updated["value"]["events"][3]["taken"], 1);
    assert_eq!(updated["value"]["tickets"], json!([]));
    assert_eq!(call(&app, "/snapshot?after=3", &other, None).await.0, 204);
    let (_, all) = call(&app, "/snapshot", &desk, None).await;
    assert_eq!(all["value"]["tickets"].as_array().unwrap().len(), 8);
    assert_eq!(all["value"]["tickets"][7]["mine"], false);
}

#[tokio::test]
async fn private_roles_are_derived_from_revocable_sessions() {
    let folder = Fixture::new();
    let app = folder.app();
    assert_eq!(call(&app, "/snapshot", "", None).await.0, 401);
    assert_eq!(
        call(
            &app,
            "/login",
            "",
            Some(json!({"account":"rowan","organizer":true}))
        )
        .await
        .0,
        400
    );
    let a = enter(&app, "rowan").await;
    let b = enter(&app, "rowan").await;
    let c = enter(&app, "mira").await;
    assert_ne!(a, b);
    for kind in ["pause", "open", "edit", "create", "checkin", "undo"] {
        assert_eq!(
            call(&app, "/commit", &a, Some(json!(command("deny", kind, 103))))
                .await
                .0,
            403
        );
    }
    let mut forged = json!(book("book", 1, "rowan@example.test"));
    forged["command"]["owner"] = json!("desk");
    assert_eq!(call(&app, "/commit", &a, Some(forged)).await.0, 400);
    let (status, _) = call(
        &app,
        "/commit",
        &a,
        Some(json!(book("book", 1, "rowan@example.test"))),
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(call(&app, "/logout", &a, Some(json!({}))).await.0, 204);
    assert_eq!(call(&app, "/snapshot", &a, None).await.0, 401);
    assert_eq!(
        call(
            &app,
            "/commit",
            &a,
            Some(json!(command("cancel", "cancel", 108)))
        )
        .await
        .0,
        401
    );
    let (_, mine) = call(&app, "/snapshot", &b, None).await;
    assert_eq!(mine["value"]["tickets"].as_array().unwrap().len(), 1);
    assert_eq!(mine["value"]["tickets"][0]["email"], "rowan@example.test");
    let (_, other) = call(&app, "/snapshot", &c, None).await;
    assert!(!other.to_string().contains("example.test"));
    assert!(!mine.to_string().contains("owner"));
    assert!(!mine.to_string().contains("receipt"));
    assert_eq!(
        call(
            &app,
            "/commit",
            &c,
            Some(json!(command("cancel", "cancel", 108)))
        )
        .await
        .0,
        404
    );
    assert_eq!(
        call(
            &app,
            "/commit",
            &b,
            Some(json!(command("cancel", "cancel", 108)))
        )
        .await
        .0,
        200
    );
}

#[test]
fn replay_survives_restart_without_reverting_or_duplicating_the_mutation() {
    let folder = Fixture::new();
    let mut db = folder.open();
    assert!(Store::open(folder.path()).is_err());
    let once = || book("abc", 1, "rowan@example.test");
    db.commit(Rowan, once()).unwrap();
    db.commit(Desk, command("abc", "checkin", 108)).unwrap();
    drop(db);
    let mut db = folder.open();
    let replay = db.commit(Rowan, once()).unwrap();
    assert_eq!(replay["cursor"], 3);
    assert_eq!(replay["value"]["tickets"][0]["inside"], true);
    assert_eq!(
        db.commit(Rowan, book("abc", 2, "x@example.test"))
            .unwrap_err()
            .1,
        "request-reused"
    );
    assert_eq!(
        db.commit(Rowan, command("cancel", "cancel", 108))
            .unwrap_err()
            .1,
        "checked-in"
    );
    db.commit(Desk, command("out", "undo", 108)).unwrap();
    db.commit(Rowan, command("cancel-seat", "cancel", 108))
        .unwrap();
    let after = db.commit(Rowan, once()).unwrap();
    assert_eq!(after["value"]["tickets"], json!([]));
    assert_eq!(after["cursor"], 5);
    let next = db
        .commit(Mira, book("abc", 1, "rowan@example.test"))
        .unwrap();
    assert_eq!(next["value"]["tickets"][0]["id"], 109);
}

#[test]
fn stale_edits_and_invalid_capacity_never_destroy_the_active_program() {
    let folder = Fixture::new();
    let mut db = folder.open();
    let mut pause = command("pause", "pause", 2);
    pause.command.version = 1;
    db.commit(Desk, pause).unwrap();
    for (input, expected) in [
        (schedule("stale", 2, 1, 12), "stale-version"),
        (schedule("small", 2, 2, 1), "capacity"),
        (schedule("invalid", 2, 2, 0), "invalid"),
    ] {
        assert_eq!(db.commit(Desk, input).unwrap_err().1, expected);
    }
    assert_eq!(
        db.commit(Rowan, book("a", 2, "a@example.test"))
            .unwrap_err()
            .1,
        "paused"
    );
    assert_eq!(db.current.cursor, 2);
    let snap = db.commit(Desk, schedule("edit", 2, 2, 12)).unwrap();
    assert_eq!(snap["value"]["events"][1]["open"], false);
    let mut reopen = command("open", "open", 2);
    reopen.command.version = 3;
    db.commit(Desk, reopen).unwrap();
    assert_eq!(
        db.commit(Rowan, book("b", 2, " bad ")).unwrap_err().1,
        "invalid"
    );
    assert_eq!(
        db.commit(Rowan, book("c", 2, " Alex@EXAMPLE.test "))
            .unwrap_err()
            .1,
        "duplicate"
    );
    let snap = db
        .commit(Rowan, book("d", 2, " Test@example.test "))
        .unwrap();
    assert_eq!(snap["value"]["tickets"][0]["email"], "test@example.test");
    assert_eq!(snap["value"]["events"][1]["version"], 4);
}

#[test]
fn failed_replace_does_not_publish_or_consume_an_id() {
    let folder = Fixture::new();
    let mut db = folder.open();
    let input = || book("request", 1, "x@example.test");
    // Deterministically fail rename, even if the test runner can write as root.
    fs::create_dir(folder.path()).unwrap();
    assert_eq!(db.commit(Mira, input()).unwrap_err().1, "storage");
    assert_eq!(db.current.cursor, 1);
    assert_eq!(db.current.snapshot(Mira)["value"]["tickets"], json!([]));
    fs::remove_dir(folder.path()).unwrap();
    let retry = db.commit(Mira, input()).unwrap();
    assert_eq!(retry["cursor"], 2);
    assert_eq!(retry["value"]["tickets"][0]["id"], 108);
}

#[tokio::test]
async fn only_the_local_origin_and_known_static_assets_are_served() {
    let dir = Fixture::new();
    let app = dir.app();
    for (host, origin) in [
        ("example.test", "http://example.test"),
        (HOST, "https://foreign.test"),
        (HOST, "null"),
    ] {
        let req = Request::builder()
            .uri("/login")
            .method("POST")
            .header("host", host)
            .header("origin", origin)
            .body(HttpBody::empty())
            .unwrap();
        assert_eq!(app.clone().oneshot(req).await.unwrap().status(), 403);
    }
    for path in ["/private.json", "/../secret.js", "/%2E%2E/secret.js"] {
        assert_eq!(call(&app, path, "", None).await.0, 404);
    }
    fs::write(dir.0.join("app.mjs"), "export {};").unwrap();
    std::os::unix::fs::symlink(dir.0.join("app.mjs"), dir.0.join("link.mjs")).unwrap();
    assert_eq!(call(&app, "/link.mjs", "", None).await.0, 404);
    assert!(asset(&dir.0, &"/app.mjs".parse().unwrap()).is_ok());
}

#[test]
fn corrupt_or_oversized_local_state_cannot_be_reopened_as_a_valid_board() {
    let folder = Fixture::new();
    let db = folder.open();
    let original = json!(db.current);
    drop(db);
    for (pointer, bad) in [
        ("/tickets/0/id", json!(102)),
        ("/tickets/1/session", json!(0)),
        ("/next_ticket", json!(104)),
        ("/events/1/seats", json!(1)),
        ("/events/1/id", json!(1)),
        ("/events/0/version", json!(u32::MAX)),
        ("/cursor", json!(u32::MAX)),
        ("/events/2/detail", json!("x".repeat(65536))),
    ] {
        let mut persisted = original.clone();
        *persisted.pointer_mut(pointer).unwrap() = bad;
        let bytes = serde_json::to_vec(&persisted).unwrap();
        fs::write(folder.path(), &bytes).unwrap();
        assert!(
            Store::open(folder.path()).is_err(),
            "{pointer} was accepted"
        );
        assert_eq!(fs::read(folder.path()).unwrap(), bytes);
    }
}

#[test]
fn private_success_must_fit_the_largest_authorized_observation() {
    let mut state = festival::Festival::seed();
    for n in 0..100 {
        let mut cmd = schedule(&n.to_string(), 0, 0, 12);
        cmd.command.title = format!("Session {n}");
        cmd.command.detail = "🚲".repeat(300);
        match state.prepare(Desk, cmd) {
            Ok(Some(next)) => state = next,
            Err(e) => {
                assert_eq!(e.1, "board-full");
                assert_eq!(state.cursor, n + 1);
                assert!(serde_json::to_vec(&state.snapshot(Desk)).unwrap().len() < 64 * 1024);
                return;
            }
            Ok(None) => panic!("a new session looked like a replay"),
        }
    }
    panic!("oversized board committed");
}

#[tokio::test]
async fn a_link_to_the_demo_can_open_but_another_site_cannot_post() {
    let dir = Fixture::new();
    fs::write(dir.0.join("index.html"), "demo").unwrap();
    let app = dir.app();
    for (path, method, expect) in [
        ("/", "GET", 200),
        ("/login", "POST", 403),
        ("/snapshot", "GET", 403),
    ] {
        let req = Request::builder()
            .uri(path)
            .method(method)
            .header("host", HOST)
            .header("sec-fetch-site", "cross-site")
            .header("sec-fetch-mode", "navigate")
            .header("sec-fetch-dest", "document")
            .body(HttpBody::empty())
            .unwrap();
        assert_eq!(app.clone().oneshot(req).await.unwrap().status(), expect);
    }
}
