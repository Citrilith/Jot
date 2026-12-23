use super::*;
use serde_json::json;
use std::os::unix::fs::symlink;

impl Fixture {
    pub(super) async fn api(
        &self,
        path: &str,
        token: &str,
        data: Option<Value>,
        status: u16,
    ) -> Value {
        self.api_pinned(path, token, data, status, &[]).await
    }

    pub(super) async fn api_pinned(
        &self,
        path: &str,
        token: &str,
        data: Option<Value>,
        status: u16,
        pins: &[&str],
    ) -> Value {
        let mut request = Request::builder().uri(path).header("host", HOST);
        for pin in pins {
            request = request.header("JotWire-Layout", *pin);
        }
        if !token.is_empty() {
            request = request.header("authorization", format!("Bearer {token}"));
        }
        let body = if let Some(value) = data {
            request = request
                .method("POST")
                .header("content-type", "application/json");
            Body::from(value.to_string())
        } else {
            Body::empty()
        };
        let response = self
            .app
            .clone()
            .oneshot(request.body(body).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), status, "{path}");
        assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
        assert!(!response.headers().contains_key(header::SET_COOKIE));
        let view = path.split('?').next() == Some("/view") && status == 200;
        if view {
            assert_eq!(response.headers()["jotl-version"], "0.6");
        }
        let bytes = to_bytes(response.into_body(), 512 * 1024).await.unwrap();
        if status == 204 {
            return Value::Null;
        }
        let reply: Value = serde_json::from_slice(&bytes).unwrap();
        if view {
            assert_eq!(reply["version"], 1);
            assert_eq!(reply["document"]["jotl"], "0.6");
            assert_eq!(reply["revision"].as_str().unwrap().len(), 64);
            assert!(reply["styles"].is_object());
            assert!(!reply.to_string().contains(token));
        }
        reply
    }

    pub(super) async fn bearer(&self, account: &str) -> String {
        let mut body = json!({"account":account});
        if self.origin.starts_with("https://") {
            body["password"] = json!("example test passphrase");
        }
        let reply = self.api("/login", "", Some(body), 200).await;
        assert_eq!(reply["serverViews"], 1);
        reply["token"].as_str().unwrap().into()
    }
}

pub(super) fn action(op: &str, id: u32, version: u32, fields: Value) -> Value {
    json!({"path":format!("/desk/{op}"), "id":id,"version":version,
        "fields":fields,"request":random_id().unwrap()})
}

#[tokio::test]
async fn native_screen_requires_an_active_bearer_and_rejects_web_session_tokens() {
    let f = Fixture::new(true);
    f.api("/view", "", None, 401).await;
    let (cookie, _) = f
        .enter("", "account=desk&password=example+test+passphrase")
        .await;
    assert_eq!(f.ask("/view", &cookie, None).await.0, 401);
    f.api("/view", cookie.split_once('=').unwrap().1, None, 401)
        .await;
    let token = f.bearer("desk").await;
    let doc = f.api("/view?page=organizer", &token, None, 200).await;
    assert!(doc.to_string().contains("marin@example.test"));
    assert_eq!(doc["path"], "/desk?page=organizer");
    f.api("/view?page=tickets", &token, None, 404).await;
    f.api("/logout", &token, Some(json!({})), 204).await;
    f.api("/view", &token, None, 401).await;
    f.api("/view", &token, Some(action("pause", 1, 1, json!({}))), 401)
        .await;
}

#[tokio::test]
async fn one_edition_switch_changes_both_hosts_without_exposing_source_or_restarting() {
    let f = Fixture::new(false);
    let (cookie, _) = f.enter("", "account=desk").await;
    let token = f.bearer("studio").await;
    let before = f.api("/view", &token, None, 200).await;
    assert_eq!(before["path"], "/desk");
    assert_eq!(before["styles"], json!({}));
    assert!(before.to_string().contains("Common Ground"));
    let data = fs::read(f.root.join("event.json")).unwrap();
    let views = f.root.join("views");
    let alternate = views.join("night-2");
    fs::create_dir(&alternate).unwrap();
    fs::write(
        alternate.join("page.jot"),
        r#">> meta [title="Dusk & Dawn"]
>> document:
  > main:
    > heading.1: Night shift <
    > text: &name <
  < main
<< document
"#,
    )
    .unwrap();
    fs::write(alternate.join("page.css"), "main{background:navy}").unwrap();
    let style = alternate.join("native.json");
    fs::write(&style, r##"{"main":{"background":"#000080"}}"##).unwrap();
    let selector = views.join("edition.txt");
    fs::write(&selector, "night-2\n").unwrap();
    let web = f.ask("/desk", &cookie, None).await.2;
    assert!(web.contains("<title>Dusk &amp; Dawn</title>"));
    assert!(web.contains("Night shift") && web.contains("background:navy"));
    let changed = f.api("/view", &token, None, 200).await;
    assert!(changed.to_string().contains("Night shift"));
    assert!(changed.to_string().contains("Studio"));
    assert!(!changed.to_string().contains("&name"));
    assert_eq!(changed["styles"]["main"]["background"], "#000080");
    assert_ne!(before["revision"], changed["revision"]);
    fs::write(&style, "{}").unwrap();
    let restyled = f.api("/view", &token, None, 200).await;
    assert_ne!(restyled["revision"], changed["revision"]);
    assert_eq!(restyled["document"], changed["document"]);
    fs::write(&style, r#"{"main":"bad"}"#).unwrap();
    f.api("/view", &token, None, 503).await;
    fs::remove_file(&style).unwrap();
    symlink(alternate.join("page.jot"), &style).unwrap();
    f.api("/view", &token, None, 503).await;
    symlink(&alternate, views.join("alias")).unwrap();
    for invalid in ["alias", ".", "../site", "a/b", "missing", ""] {
        fs::write(&selector, invalid).unwrap();
        f.api("/view", &token, None, 503).await;
        assert_eq!(f.ask("/desk", &cookie, None).await.0, 503);
    }
    fs::remove_file(&selector).unwrap();
    assert_eq!(f.api("/view", &token, None, 200).await, before);
    assert_eq!(fs::read(f.root.join("event.json")).unwrap(), data);
}

#[tokio::test]
async fn native_booking_can_be_replayed_and_checked_in_from_the_browser() {
    let f = Fixture::new(false);
    let token = f.bearer("mira").await;
    let other = f.bearer("rowan").await;
    let (cookie, csrf) = f.enter("", "account=studio").await;
    f.api("/view?page=organizer", &token, None, 404).await;
    let before = f
        .api("/view?page=tickets&message=booked", &token, None, 200)
        .await;
    assert!(!before
        .to_string()
        .contains("Your reservation is confirmed."));
    let booking = action(
        "book",
        1,
        0,
        json!({"name":"<Guest>", "email":"reader@example.test"}),
    );
    for _ in 0..2 {
        let reply = f.api("/view", &token, Some(booking.clone()), 200).await;
        assert_eq!(reply["path"], "/desk?page=tickets");
        assert_eq!(reply["revision"], before["revision"]);
        assert!(reply.to_string().contains("Your reservation is confirmed."));
        assert!(reply.to_string().contains("<Guest>"));
    }
    let url = "/view?page=tickets";
    assert!(!f
        .api(url, &other, None, 200)
        .await
        .to_string()
        .contains("reader@example.test"));
    let snapshot = f.api("/snapshot", &token, None, 200).await;
    assert_eq!(snapshot["cursor"], 2);
    let id = &snapshot["value"]["tickets"][0]["id"];
    let roster = f.ask("/desk?page=organizer&id=1", &cookie, None).await.2;
    assert!(roster.contains("&lt;Guest&gt;"));
    let form = format!("csrf={csrf}&id={id}&request={}", random_id().unwrap());
    assert_eq!(f.ask("/desk/checkin", &cookie, Some(&form)).await.0, 303);
    assert!(f
        .api(url, &token, None, 200)
        .await
        .to_string()
        .contains("Checked in"));
}

#[tokio::test]
async fn a_lost_native_response_can_be_retried_after_a_template_repair() {
    let f = Fixture::new(false);
    let token = f.bearer("mira").await;
    let booking = action(
        "book",
        1,
        0,
        json!({"name":"Alex", "email":"alex@example.test"}),
    );
    let path = f.root.join("views/page.jot");
    let valid = fs::read(&path).unwrap();
    fs::write(&path, ">> document:\n  > heading.1: Broken").unwrap();
    let error = f.api("/view", &token, Some(booking.clone()), 503).await;
    assert!(!error.to_string().contains("alex@example.test"));
    // The authorized write already committed. Rendering runs after the lock
    // is released, so retrying the exact same request must be safe.
    assert_eq!(f.api("/snapshot", &token, None, 200).await["cursor"], 2);
    fs::write(&path, valid).unwrap();
    let recovered = f.api("/view", &token, Some(booking), 200).await;
    assert!(recovered
        .to_string()
        .contains("Your reservation is confirmed."));
    let board = f.api("/snapshot", &token, None, 200).await;
    assert_eq!(board["cursor"], 2);
    assert_eq!(board["value"]["tickets"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn native_stale_edit_keeps_the_draft_and_cannot_overwrite_the_newer_change() {
    let f = Fixture::new(false);
    let one = f.bearer("studio").await;
    let two = f.bearer("desk").await;
    let edit = |title| {
        action(
            "edit",
            1,
            1,
            json!({
                "title":title, "time":"9:00 AM", "category":"Workshop",
                "seats":"12", "place":"Eastbank", "detail":"Test session"
            }),
        )
    };
    let updated = f.api("/view", &one, Some(edit("Winner")), 200).await;
    assert_eq!(updated["path"], "/desk?page=organizer&id=1");
    let stale = f.api("/view", &two, Some(edit("Older draft")), 200).await;
    assert_eq!(stale["path"], "/desk?page=edit&id=1");
    assert_eq!(stale["keepInput"], true);
    assert!(stale.to_string().contains("Another organizer changed"));
    assert!(stale.to_string().contains("Older draft"));
    let current = f.api("/snapshot", &two, None, 200).await;
    assert_eq!(current["cursor"], 2);
    assert_eq!(current["value"]["events"][0]["title"], "Winner");
}

#[tokio::test]
async fn malformed_or_unauthorized_native_posts_leave_the_board_unchanged() {
    let f = Fixture::new(false);
    let user = f.bearer("mira").await;
    let token = f.bearer("desk").await;
    let pause = action("pause", 1, 1, json!({}));
    f.api(
        "/view",
        &token,
        Some(json!(["/desk/pause", random_id().unwrap(), 1, 1, {}])),
        400,
    )
    .await;
    f.api("/view", &user, Some(pause.clone()), 403).await;
    f.api("/view?id=1", &token, Some(pause.clone()), 400).await;
    for (key, value) in [
        ("path", json!("/desk/logout")),
        ("path", json!("/desk/login")),
        ("path", json!("https://example.invalid/desk/pause")),
        ("fields", json!({"account":"desk"})),
        ("fields", json!([])),
        ("fields", json!({"csrf":"x"})),
        ("fields", json!({"title":"not a pause field"})),
        ("request", json!("A".repeat(48))),
        ("id", json!("1")),
        ("version", json!(0)),
    ] {
        let mut invalid = pause.clone();
        invalid[key] = value;
        f.api("/view", &token, Some(invalid), 400).await;
    }
    let req = Request::builder()
        .method("POST")
        .uri("/view")
        .header("host", HOST)
        .header("content-type", "application/json")
        .header("authorization", format!("Bearer {token}"))
        .header("jotl-accept", "0.5")
        .body(Body::from(pause.to_string()))
        .unwrap();
    assert_eq!(f.app.clone().oneshot(req).await.unwrap().status(), 406);
    assert_eq!(f.api("/snapshot", &token, None, 200).await["cursor"], 1);
}
