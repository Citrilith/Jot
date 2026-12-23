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
        router(
            Policy::demo(HOST.parse().unwrap()).unwrap(),
            self.0.clone(),
            self.open(),
            None,
        )
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

const HOST: &str = "127.0.0.1:12345";
async fn call(app: &Router, path: &str, bearer: &str, body: Option<Value>) -> (u16, Value) {
    request(app, "http", path, bearer, body).await
}

async fn secure(app: &Router, path: &str, bearer: &str, body: Option<Value>) -> (u16, Value) {
    request(app, "https", path, bearer, body).await
}

async fn request(
    app: &Router,
    scheme: &str,
    path: &str,
    bearer: &str,
    body: Option<Value>,
) -> (u16, Value) {
    let request = Request::builder()
        .uri(path)
        .header("host", HOST)
        .header("origin", format!("{scheme}://{HOST}"))
        .header("authorization", format!("Bearer {bearer}"))
        .header("content-type", "application/json")
        .method(if body.is_some() { "POST" } else { "GET" })
        .body(body.map_or_else(HttpBody::empty, |v| HttpBody::from(v.to_string())))
        .unwrap();
    let res = app.clone().oneshot(request).await.unwrap();
    assert_eq!(res.headers()["cache-control"], "no-store");
    if scheme == "https" {
        assert_eq!(res.headers()["referrer-policy"], "no-referrer");
        assert!(res.headers().contains_key("content-security-policy"));
    }
    if res.status() == StatusCode::TOO_MANY_REQUESTS {
        assert_eq!(res.headers()["retry-after"], "60");
    }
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
    assert_eq!(body["organizer"], matches!(id, "desk" | "studio"));
    body["token"].as_str().unwrap().to_owned()
}

#[test]
fn provisioning_rejects_invalid_inputs_and_keeps_secrets_private() {
    use std::os::unix::fs::{symlink, PermissionsExt};
    let folder = Fixture::new();
    let path = folder.0.join("credentials.json");
    let public = folder.0.join("public");
    fs::create_dir(&public).unwrap();
    for source in [
        "{}".to_owned(),
        r#"{"admin":"no such identity"}"#.to_owned(),
        r#"{"desk":"               "}"#.to_owned(),
        r#"{"desk":"first passphrase","desk":"second passphrase"}"#.to_owned(),
        json!({"desk":"🦀".repeat(14)}).to_string(),
        json!({"desk":"a".repeat(129)}).to_string(),
    ] {
        assert!(auth::provision(&path, source.as_bytes(), supported).is_err());
        assert!(!path.exists());
    }
    let password = "é".repeat(15);
    let source = json!({"desk":password,"studio":password}).to_string();
    auth::provision(&path, source.as_bytes(), supported).unwrap();
    assert_eq!(
        fs::metadata(&path).unwrap().permissions().mode() & 0o777,
        0o600
    );
    let stored = fs::read_to_string(&path).unwrap();
    assert!(!stored.contains(&password));
    let mut data: Value = serde_json::from_str(&stored).unwrap();
    for field in ["salt", "tag"] {
        assert_ne!(
            data["accounts"]["desk"][field],
            data["accounts"]["studio"][field]
        );
    }
    assert!(auth::provision(&path, source.as_bytes(), supported).is_err());
    assert_eq!(fs::read_to_string(&path).unwrap(), stored);
    let load = || auth::Passwords::load(&path, &public, supported);
    assert!(load().is_ok());
    assert!(auth::Passwords::load(&path, &folder.0, supported).is_err());
    let linked = folder.0.join("link");
    symlink(&path, &linked).unwrap();
    assert!(auth::Passwords::load(&linked, &public, supported).is_err());
    symlink(&path, public.join("script.js")).unwrap();
    assert!(asset(&public, &"/script.js".parse().unwrap()).is_err());
    let alias = public.join("site.mjs");
    fs::hard_link(&path, &alias).unwrap();
    assert!(load().is_err());
    assert!(asset(&public, &"/site.mjs".parse().unwrap()).is_err());
    fs::remove_file(alias).unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
    assert!(load().is_err());
    fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
    data["algorithm"] = json!("unknown");
    fs::write(&path, data.to_string()).unwrap();
    assert!(load().is_err());
}

#[tokio::test]
async fn authenticated_sessions_use_server_roles_and_cannot_downgrade_to_demo() {
    let folder = Fixture::new();
    let public = folder.0.join("public");
    fs::create_dir(&public).unwrap();
    let path = folder.0.join("auth.json");
    let source = br#"{"desk":"desk testing phrase","mira":"mira testing phrase"}"#;
    auth::provision(&path, source.as_slice(), supported).unwrap();
    let desk = json!({"account":"desk","password":"desk testing phrase"});
    let demo = folder.app();
    assert_eq!(
        call(&demo, "/auth-mode", "", None).await,
        (200, json!({"mode":"demo"}))
    );
    assert_eq!(call(&demo, "/login", "", Some(desk.clone())).await.0, 400);
    let old_token = enter(&demo, "desk").await;
    drop(demo);
    let make = || {
        let passwords = auth::Passwords::load(&path, &public, supported).unwrap();
        let store = Store::protected(folder.0.join("remote.json")).unwrap();
        let policy = Policy::https(&format!("https://{HOST}"), 12345).unwrap();
        router(policy, public.clone(), store, Some(passwords)).layer(axum::Extension(
            axum::extract::ConnectInfo(HOST.parse::<SocketAddr>().unwrap()),
        ))
    };
    let app = make();
    assert_eq!(secure(&app, "/login", "", None).await.0, 405);
    assert_eq!(
        secure(&app, "/auth-mode", "", None).await,
        (200, json!({"mode":"password-v1"}))
    );
    assert_eq!(call(&app, "/login", "", Some(desk.clone())).await.0, 403);
    assert_eq!(secure(&app, "/snapshot", &old_token, None).await.0, 401);
    for wrong in [
        json!({"account":"desk"}),
        json!({"account":"desk","password":"mira testing phrase"}),
        json!({"account":"studio","password":"desk testing phrase"}),
        json!({"account":"unknown","password":"desk testing phrase"}),
    ] {
        assert_eq!(
            secure(&app, "/login", "", Some(wrong)).await,
            (
                401,
                json!({"code":"session","message":"Sign in to continue."})
            )
        );
    }
    let mut forged = desk.clone();
    forged["organizer"] = json!(true);
    assert_eq!(secure(&app, "/login", "", Some(forged)).await.0, 400);
    let (status, owner) = secure(&app, "/login", "", Some(desk)).await;
    assert_eq!(status, 200);
    assert_eq!(owner["organizer"], true);
    assert_eq!(owner["expiresInSeconds"], 43200);
    assert_eq!(owner["idleSeconds"], 1800);
    let token = owner["token"].as_str().unwrap();
    assert_eq!(token.len(), 48);
    assert_ne!(token, owner["event"]);
    let guest = json!({"account":"mira","password":"mira testing phrase"});
    let (status, guest) = secure(&app, "/login", "", Some(guest)).await;
    assert_eq!(status, 200);
    assert_eq!(guest["organizer"], false);
    let guest_token = guest["token"].as_str().unwrap();
    let edit = || Some(json!(schedule("valid", 1, 1, 12)));
    assert_eq!(secure(&app, "/commit", guest_token, edit()).await.0, 403);
    assert_eq!(secure(&app, "/commit", token, edit()).await.0, 200);
    assert_eq!(secure(&app, "/snapshot?after=1", token, None).await.0, 200);
    assert_eq!(secure(&app, "/snapshot?after=2", token, None).await.0, 204);
    assert_eq!(secure(&app, "/logout", token, Some(json!({}))).await.0, 204);
    assert_eq!(secure(&app, "/snapshot?after=2", token, None).await.0, 401);
    assert_eq!(secure(&app, "/snapshot", token, None).await.0, 401);
    assert_eq!(secure(&app, "/snapshot", guest_token, None).await.0, 200);
    drop(app);
    assert_eq!(secure(&make(), "/snapshot", guest_token, None).await.0, 401);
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
async fn an_event_has_one_durable_identity_even_before_its_first_edit() {
    async fn identity(app: &Router, user: &str) -> String {
        let (status, body) = call(app, "/login", "", Some(json!({"account":user}))).await;
        assert_eq!(status, 200);
        let event = body["event"].as_str().unwrap();
        assert_eq!(event.len(), 48);
        assert!(event
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c)));
        assert_ne!(event, body["token"]);
        event.to_owned()
    }
    let folder = Fixture::new();
    let app = folder.app();
    let event = identity(&app, "desk").await;
    assert_eq!(identity(&app, "studio").await, event);
    drop(app);
    let app = folder.app();
    assert_eq!(identity(&app, "desk").await, event);
    assert_ne!(identity(&Fixture::new().app(), "desk").await, event);
    let token = enter(&app, "desk").await;
    let mut forged = json!(schedule("forged", 1, 1, 12));
    forged["command"]["event"] = json!("a".repeat(48));
    assert_eq!(call(&app, "/commit", &token, Some(forged)).await.0, 400);
    assert_eq!(identity(&app, "desk").await, event);
}

#[test]
fn protected_boards_survive_restart_and_reject_demo_downgrade() {
    use std::os::unix::fs::PermissionsExt;
    let folder = Fixture::new();
    let read = || fs::read(folder.path()).unwrap();
    let open = || Store::protected(folder.path());
    let mut db = open().unwrap();
    let id = db.current.event.clone();
    let update = || schedule("signed-in", 1, 1, 12);
    db.commit(Desk, update()).unwrap();
    drop(db);
    let bytes = read();
    let json: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(json["authMode"], "password-v1");
    assert_eq!(json["board"]["event"], id);
    assert!(serde_json::from_slice::<festival::Festival>(&bytes).is_err());
    assert!(Store::open(folder.path()).is_err());
    assert_eq!(read(), bytes);
    let mut db = open().unwrap();
    assert_eq!(db.current.event, id);
    assert_eq!(db.commit(Desk, update()).unwrap()["cursor"], 2);
    drop(db);
    fs::set_permissions(folder.path(), fs::Permissions::from_mode(0o644)).unwrap();
    assert!(open().is_err());
    assert_eq!(read(), bytes);
}

#[test]
fn legacy_and_demo_events_are_never_promoted_to_password_authentication() {
    let folder = Fixture::new();
    let db = folder.open();
    let id = db.current.event.clone();
    drop(db);
    let read = || fs::read(folder.path()).unwrap();
    let demo = read();
    let mut data: Value = serde_json::from_slice(&demo).unwrap();
    assert_eq!(data["authMode"], "demo");
    assert!(Store::protected(folder.path()).is_err());
    assert_eq!(read(), demo);
    data.as_object_mut().unwrap().remove("authMode");
    fs::write(folder.path(), data.to_string()).unwrap();
    assert!(Store::protected(folder.path()).is_err());
    assert_eq!(folder.open().current.event, id);
    for invalid in [Value::Null, json!("unknown"), json!("password-v1")] {
        data["authMode"] = invalid;
        fs::write(folder.path(), data.to_string()).unwrap();
        assert!(Store::open(folder.path()).is_err());
        assert!(Store::protected(folder.path()).is_err());
    }
}

#[test]
fn a_legacy_board_gains_an_identity_once_without_changing_receipts_or_versions() {
    let folder = Fixture::new();
    let mut db = folder.open();
    db.commit(Desk, schedule("prior", 1, 1, 12)).unwrap();
    let mut legacy = json!(db.current);
    drop(db);
    legacy.as_object_mut().unwrap().remove("event");
    fs::write(folder.path(), serde_json::to_vec(&legacy).unwrap()).unwrap();
    let migrated = json!(folder.open().current);
    assert_eq!(migrated["event"].as_str().unwrap().len(), 48);
    legacy["event"] = migrated["event"].clone();
    assert_eq!(migrated, legacy);
    let mut db = folder.open();
    assert_eq!(json!(db.current), migrated);
    let replay = db.commit(Desk, schedule("prior", 1, 1, 12)).unwrap();
    assert_eq!(replay["cursor"], 2);
}

#[tokio::test]
async fn same_organizer_on_two_devices_shares_receipts_and_rejects_stale_edits() {
    let folder = Fixture::new();
    let app = folder.app();
    let a = enter(&app, "desk").await;
    let b = enter(&app, "desk").await;
    assert_ne!(a, b);
    let original = || Some(json!(schedule("phone", 1, 1, 12)));
    let (first, replay) = tokio::join!(
        call(&app, "/commit", &a, original()),
        call(&app, "/commit", &b, original())
    );
    assert_eq!(first, replay);
    assert_eq!(first.0, 200);
    assert_eq!(first.1["cursor"], 2);
    assert_eq!(
        call(&app, "/receipt", &b, original()).await,
        (200, json!({"applied":true,"cursor":2}))
    );
    for (key, expected) in [("phone", "request-reused"), ("tablet", "stale-version")] {
        let mut changed = schedule(key, 1, 1, 12);
        changed.command.place = "Tent".into();
        let (status, err) = call(&app, "/commit", &b, Some(json!(changed))).await;
        assert_eq!(status, 409);
        assert_eq!(err["code"], expected);
    }
    let (_, board) = call(&app, "/snapshot", &a, None).await;
    assert_eq!(board["cursor"], 2);
    assert_eq!(board["value"]["events"][0]["place"], "Park");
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
async fn no_template_directory_keeps_the_compiled_client_contract() {
    let folder = Fixture::new();
    let app = folder.app();
    let (status, login) = call(&app, "/login", "", Some(json!({"account":"mira"}))).await;
    assert_eq!(status, 200);
    assert!(login.get("serverViews").is_none());
    assert!(login.get("viewReceipts").is_none());
    let token = login["token"].as_str().unwrap();
    assert_eq!(
        call(&app, "/view/receipt", token, Some(json!({}))).await.0,
        405
    );
    assert_eq!(call(&app, "/snapshot", token, None).await.0, 200);
    for path in ["/desk", "/view"] {
        assert_eq!(call(&app, path, token, None).await.0, 404);
    }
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
    let initial = folder.0.join("initial.json");
    fs::rename(folder.path(), &initial).unwrap();
    fs::create_dir(folder.path()).unwrap();
    assert_eq!(db.commit(Mira, input()).unwrap_err().1, "storage");
    assert_eq!(db.current.cursor, 1);
    assert_eq!(db.current.snapshot(Mira)["value"]["tickets"], json!([]));
    fs::remove_dir(folder.path()).unwrap();
    fs::rename(initial, folder.path()).unwrap();
    let retry = db.commit(Mira, input()).unwrap();
    assert_eq!(retry["cursor"], 2);
    assert_eq!(retry["value"]["tickets"][0]["id"], 108);
}

#[tokio::test]
async fn apple_association_is_public_on_the_configured_https_host_only() {
    let folder = Fixture::new();
    let public = folder.0.join("public");
    let directory = public.join(".well-known");
    fs::create_dir_all(&directory).unwrap();
    let credentials = folder.0.join("accounts.json");
    let source = br#"{"desk":"desk testing phrase"}"#;
    auth::provision(&credentials, source.as_slice(), supported).unwrap();
    let app = router(
        Policy::https("https://events.example.org", 443).unwrap(),
        public.clone(),
        Store::protected(folder.path()).unwrap(),
        Some(auth::Passwords::load(&credentials, &public, supported).unwrap()),
    );
    // Apple's fetch has no session, Origin or credentials.
    let request = |method: &str, host: &str| {
        app.clone().oneshot(
            Request::builder()
                .method(method)
                .uri("/.well-known/apple-app-site-association")
                .header("host", host)
                .body(HttpBody::empty())
                .unwrap(),
        )
    };
    let host = "events.example.org";
    assert_eq!(request("GET", host).await.unwrap().status(), 404);
    let doc = br#"{"webcredentials":{"apps":["ABC123DEF4.com.example.fieldday"]}}"#;
    fs::write(directory.join("apple-app-site-association"), doc).unwrap();
    for method in ["GET", "HEAD"] {
        let response = request(method, host).await.unwrap();
        assert_eq!(response.status(), 200);
        assert_eq!(response.headers()["content-type"], "application/json");
        assert_eq!(response.headers()["x-content-type-options"], "nosniff");
        assert!(!response.headers().contains_key("location"));
        assert!(!response.headers().contains_key("set-cookie"));
        let bytes = to_bytes(response.into_body(), 1024).await.unwrap();
        assert_eq!(
            bytes.as_ref(),
            if method == "GET" { doc.as_slice() } else { &[] }
        );
    }
    assert_eq!(request("POST", host).await.unwrap().status(), 405);
    assert_eq!(
        request("GET", "other.example.org").await.unwrap().status(),
        403
    );
}

#[tokio::test]
async fn apple_association_never_opens_other_hidden_files_or_links() {
    use std::os::unix::fs::symlink;
    let dir = Fixture::new();
    let app = dir.app();
    let path = "/.well-known/apple-app-site-association";
    let directory = dir.0.join(".well-known");
    let file = directory.join("apple-app-site-association");
    fs::create_dir(&directory).unwrap();
    fs::write(&file, "{}").unwrap();
    fs::write(directory.join("private.js"), "{}").unwrap();
    fs::write(directory.join("apple-app-site-association.json"), "{}").unwrap();
    assert_eq!(call(&app, path, "", None).await.0, 200);
    for alias in [
        "/.well-known/private.js",
        "/.well-known/apple-app-site-association.json",
        "//.well-known/apple-app-site-association",
        "/.well-known//apple-app-site-association",
        "/%2ewell-known/apple-app-site-association",
        "/.well-known/../.well-known/apple-app-site-association",
    ] {
        assert_eq!(call(&app, alias, "", None).await.0, 404, "{alias}");
    }
    let private = Fixture::new();
    let other = private.0.join("apple-app-site-association");
    fs::write(&other, "{}").unwrap();
    fs::remove_file(&file).unwrap();
    symlink(&other, &file).unwrap();
    assert_eq!(call(&app, path, "", None).await.0, 404);
    fs::remove_file(&file).unwrap();
    fs::hard_link(&other, &file).unwrap();
    assert_eq!(call(&app, path, "", None).await.0, 404);
    fs::remove_dir_all(&directory).unwrap();
    symlink(&private.0, &directory).unwrap();
    assert_eq!(call(&app, path, "", None).await.0, 404);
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
        ("/event", Value::Null),
        ("/event", json!("")),
        ("/event", json!("a".repeat(47))),
        ("/event", json!("A".repeat(48))),
        ("/event", json!("g".repeat(48))),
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

#[tokio::test]
async fn reconnect_order_selects_one_edit_and_receipts_are_private_to_each_organizer() {
    for (first, second) in [("desk", "studio"), ("studio", "desk")] {
        let folder = Fixture::new();
        let app = folder.app();
        let a = enter(&app, first).await;
        let b = enter(&app, second).await;
        let change = |user: &str, version| {
            let mut input = schedule("session-edit", 1, version, 12);
            input.command.place = user.to_owned();
            json!(input)
        };
        for (who, token) in [(first, &a), (second, &b)] {
            let (_, board) = call(&app, "/snapshot", token, None).await;
            assert_eq!(board["value"]["id"], who);
            assert_eq!(board["value"]["organizer"], true);
            assert_eq!(board["value"]["events"][0]["version"], 1);
            assert_eq!(board["value"]["tickets"].as_array().unwrap().len(), 7);
        }
        // Both editors started at version 1. Only the first save commits.
        let (_, saved) = call(&app, "/commit", &a, Some(change(first, 1))).await;
        assert_eq!(saved["value"]["events"][0]["version"], 2);
        let (code, error) = call(&app, "/commit", &b, Some(change(second, 1))).await;
        assert_eq!((code, &error["code"]), (409, &json!("stale-version")));
        for (token, applied) in [(&a, true), (&b, false)] {
            assert_eq!(
                call(&app, "/receipt", token, Some(change(first, 1))).await,
                (200, json!({"applied":applied,"cursor":2}))
            );
        }
        // Same request key, different authorized owner after explicit review.
        let (_, merged) = call(&app, "/commit", &b, Some(change(second, 2))).await;
        assert_eq!(merged["value"]["events"][0]["place"], second);
        assert_eq!(merged["cursor"], 3);
        drop(app);
        let app = folder.app();
        let a = enter(&app, first).await;
        let b = enter(&app, second).await;
        let before = fs::read(folder.path()).unwrap();
        // A lost receipt is still positive after another edit and restart.
        for (token, original) in [(&a, change(first, 1)), (&b, change(second, 2))] {
            assert_eq!(
                call(&app, "/receipt", token, Some(original)).await,
                (200, json!({"applied":true,"cursor":3}))
            );
        }
        for route in ["/receipt", "/commit"] {
            let (code, error) = call(&app, route, &a, Some(change(second, 2))).await;
            assert_eq!((code, &error["code"]), (409, &json!("request-reused")));
        }
        let (_, replay) = call(&app, "/commit", &a, Some(change(first, 1))).await;
        assert_eq!(replay["cursor"], 3);
        assert_eq!(replay["value"]["events"][0]["place"], second);
        assert_eq!(replay["value"]["events"][0]["version"], 3);
        assert_eq!(fs::read(folder.path()).unwrap(), before);
    }
}

#[tokio::test]
async fn studio_has_organizer_access_and_cannot_claim_a_guest_ticket() {
    let folder = Fixture::new();
    let app = folder.app();
    let studio = enter(&app, "studio").await;
    let guest = enter(&app, "mira").await;
    let booking = json!(book("ticket", 1, "mira@example.test"));
    assert_eq!(
        call(&app, "/commit", &studio, Some(booking.clone()))
            .await
            .0,
        403
    );
    assert_eq!(
        call(&app, "/commit", &guest, Some(booking.clone())).await.0,
        200
    );
    let (_, board) = call(&app, "/snapshot", &studio, None).await;
    assert_eq!(board["value"]["name"], "Studio");
    assert_eq!(board["value"]["tickets"][7]["mine"], false);
    assert_eq!(
        call(&app, "/receipt", &studio, Some(booking)).await,
        (200, json!({"cursor":2,"applied":false}))
    );
    for kind in ["checkin", "undo", "cancel"] {
        let input = json!(command(kind, kind, 108));
        let expected = if kind == "cancel" { 403 } else { 200 };
        assert_eq!(
            call(&app, "/commit", &studio, Some(input)).await.0,
            expected
        );
    }
    for (kind, version) in [("pause", 1), ("open", 2)] {
        let mut cmd = command(kind, kind, 1);
        cmd.command.version = version;
        assert_eq!(
            call(&app, "/commit", &studio, Some(json!(cmd))).await.0,
            200
        );
    }
    assert_eq!(
        call(
            &app,
            "/commit",
            &studio,
            Some(json!(schedule("new", 0, 0, 12)))
        )
        .await
        .0,
        200
    );
}

#[tokio::test]
async fn receipt_lookup_never_mutates_or_reveals_another_accounts_changes() {
    let folder = Fixture::new();
    let app = folder.app();
    let initial = fs::read(folder.path()).unwrap();
    let guest = enter(&app, "rowan").await;
    let other = enter(&app, "mira").await;
    let body = || Some(json!(book("lost", 1, "guest@example.test")));
    assert_eq!(call(&app, "/receipt", "", body()).await.0, 401);
    assert_eq!(
        call(&app, "/receipt", &guest, body()).await,
        (200, json!({"applied":false,"cursor":1}))
    );
    assert_eq!(fs::read(folder.path()).unwrap(), initial);
    assert_eq!(
        call(&app, "/receipt", &guest, Some(json!({"request":"lost"})))
            .await
            .0,
        400
    );
    assert_eq!(
        call(
            &app,
            "/receipt",
            &guest,
            Some(json!(command("", "book", 1)))
        )
        .await
        .0,
        422
    );
    assert_eq!(call(&app, "/commit", &guest, body()).await.0, 200);
    for (token, applied) in [(&guest, true), (&other, false)] {
        assert_eq!(
            call(&app, "/receipt", token, body()).await,
            (200, json!({"applied":applied,"cursor":2}))
        );
    }
    assert_eq!(call(&app, "/logout", &guest, Some(json!({}))).await.0, 204);
    assert_eq!(call(&app, "/receipt", &guest, body()).await.0, 401);
}

#[test]
fn a_recovered_board_must_not_reset_versions_or_accept_malformed_receipts() {
    let folder = Fixture::new();
    let mut db = folder.open();
    db.commit(Desk, schedule("saved", 1, 1, 12)).unwrap();
    let board = json!(db.current);
    drop(db);
    let mut missing_version = board.clone();
    missing_version["events"][0]
        .as_object_mut()
        .unwrap()
        .remove("version");
    let mut bad_receipt = board.clone();
    bad_receipt["receipts"]["Desk/saved"] = json!("corrupt");
    let mut wrong_owner = board.clone();
    wrong_owner["receipts"] = json!({"unknown/saved":"0".repeat(64)});
    let mut organizer_owner = board.clone();
    organizer_owner["tickets"][0]["owner"] = json!("studio");
    for (name, value) in [
        ("missing version", missing_version),
        ("bad receipt", bad_receipt),
        ("unknown owner", wrong_owner),
        ("organizer owner", organizer_owner),
    ] {
        let bytes = serde_json::to_vec(&value).unwrap();
        fs::write(folder.path(), &bytes).unwrap();
        assert!(Store::open(folder.path()).is_err(), "{name} was accepted");
        assert_eq!(fs::read(folder.path()).unwrap(), bytes);
    }
}

#[test]
fn stale_edits_surface_a_conflict_before_revalidating_against_a_changed_program() {
    let folder = Fixture::new();
    let mut db = folder.open();
    db.commit(Desk, schedule("change", 1, 1, 12)).unwrap();
    let mut stale = schedule("old", 1, 1, 12);
    stale.command.title = "Botanical block printing".into();
    assert_eq!(db.commit(Desk, stale).unwrap_err().1, "stale-version");
    let mut invalid = schedule("bad", 0, 2, 12);
    invalid.command.title = "Not an edit".into();
    assert_eq!(db.commit(Desk, invalid).unwrap_err().1, "invalid");
    assert_eq!(db.current.cursor, 2);
}

mod sessions;
