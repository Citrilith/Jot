use super::*;
use serde_json::json;

const FILTERED: &str = "/desk?page=program&filter=Music";
const CHOOSE: &str = "/desk/layout";

fn offer(html: &str) -> String {
    let form = html.split_once("action=\"/desk/layout\"").unwrap().1;
    ["csrf", "current", "target", "page", "filter"]
        .map(|name| format!("{name}={}", field(form, name)))
        .join("&")
}

#[tokio::test]
async fn native_pin_preserves_source_and_styles_across_users_navigation_and_mutations() {
    let f = Fixture::new(false);
    let attendee = f.bearer("mira").await;
    let staff = f.bearer("desk").await;
    let root = f.root.join("views");
    let initial = f.api("/view", &attendee, None, 200).await;
    let pin = &[initial["revision"].as_str().unwrap()];
    assert!(initial.get("availableRevision").is_none());
    fs::write(root.join("page.css"), "body{color:green}").unwrap();
    let css = f.api_pinned("/view", &attendee, None, 200, pin).await;
    assert_ne!(css["availableRevision"], initial["revision"]);
    assert_eq!(css["revision"], initial["revision"]);
    assert_eq!(css["document"], initial["document"]);
    fs::write(root.join("release.txt"), "private release information").unwrap();
    let release = f.api("/view", &attendee, None, 200).await;
    assert_ne!(release["revision"], css["availableRevision"]);
    assert!(!release.to_string().contains("private release information"));
    assert_eq!(release["document"], initial["document"]);
    let source = fs::read_to_string(root.join("page.jot")).unwrap();
    fs::write(
        root.join("page.jot"),
        source.replace("Common Ground", "Open Field"),
    )
    .unwrap();
    fs::write(root.join("native.json"), r#"{"mast":{"color":"green"}}"#).unwrap();
    let active = f.api("/view", &attendee, None, 200).await;
    assert!(active.to_string().contains("Open Field"));
    assert_eq!(active["styles"]["mast"]["color"], "green");
    let op = native::action("pause", 1, 1, json!({}));
    let saved = f.api_pinned("/view", &staff, Some(op), 200, pin).await;
    assert_eq!(saved["revision"], initial["revision"]);
    assert_eq!(saved["availableRevision"], active["revision"]);
    assert_eq!(saved["path"], "/desk?page=organizer&id=1");
    assert_eq!(saved["styles"], json!({}));
    assert!(saved.to_string().contains("Reservations paused."));
    let refreshed = f.api_pinned("/view", &attendee, None, 200, pin).await;
    let body = refreshed.to_string();
    assert!(body.contains("Common Ground") && body.contains("On hold"));
    assert!(!body.contains("marin@example.test"));
    f.api_pinned("/view?page=organizer", &attendee, None, 404, pin)
        .await;
    let applied = f.api("/view", &attendee, None, 200).await;
    assert!(applied.get("availableRevision").is_none());
    assert_eq!(applied["revision"], active["revision"]);
    assert!(applied.to_string().contains("On hold"));
}

#[tokio::test]
async fn malformed_unknown_and_evicted_pins_fail_before_commit() {
    let f = Fixture::new(false);
    let token = f.bearer("desk").await;
    let op = || Some(native::action("pause", 1, 1, json!({})));
    let initial = f.api("/view", &token, None, 200).await;
    let pin = initial["revision"].as_str().unwrap();
    let state = f.root.join("event.json");
    let before = fs::read(&state).unwrap();
    for pins in [
        vec![""],
        vec!["../page.jot"],
        vec![&"A".repeat(64)],
        vec![pin, pin],
    ] {
        f.api_pinned("/view", &token, op(), 400, &pins).await;
    }
    let unknown = "0".repeat(64);
    f.api_pinned("/view", "", op(), 401, &[&unknown]).await;
    assert_eq!(
        f.api_pinned("/view", &token, op(), 409, &[&unknown]).await["code"],
        "layout-expired"
    );
    for release in 1..=8 {
        fs::write(f.root.join("views/release.txt"), release.to_string()).unwrap();
        f.api("/view", &token, None, 200).await;
    }
    for body in [None, op()] {
        let error = f.api_pinned("/view", &token, body, 409, &[pin]).await;
        assert_eq!(error["code"], "layout-expired");
        assert!(error.get("document").is_none());
    }
    assert_eq!(fs::read(state).unwrap(), before);
}

#[tokio::test]
async fn browser_can_dismiss_a_single_release_and_only_apply_the_one_offered() {
    let f = Fixture::configured(false, true);
    let (mira, csrf) = f.enter("", "account=mira").await;
    let (other, _) = f.enter("", "account=mira").await;
    let release = f.root.join("views/release.txt");
    let style = f.root.join("views/page.css");
    let state = f.root.join("event.json");
    let before = fs::read(&state).unwrap();
    fs::write(&style, "body{color:green}").unwrap();
    let html = f.ask(FILTERED, &mira, None).await.2;
    assert!(html.contains("role=\"status\">Update available"));
    assert!(!html.contains("body{color:green}"));
    let form = offer(&html);
    assert_eq!(f.ask(CHOOSE, &other, Some(&form)).await.0, 403);
    assert_eq!(
        f.ask(CHOOSE, &mira, Some(&form.replace(&csrf, "bad")))
            .await
            .0,
        403
    );
    assert_eq!(
        f.ask(CHOOSE, &mira, Some(&form.replace("Music", "evil")))
            .await
            .0,
        400
    );
    assert_eq!(
        f.ask(CHOOSE, &mira, Some(&form.replace("program", "organizer")))
            .await
            .0,
        400
    );
    assert_eq!(
        f.ask(CHOOSE, &mira, Some(&format!("{form}&filter=All")))
            .await
            .0,
        400
    );
    let dismiss = format!("{form}&dismiss=true");
    let (code, headers, _) = f.ask(CHOOSE, &mira, Some(&dismiss)).await;
    assert_eq!(code, 303);
    assert_eq!(headers[header::LOCATION], FILTERED);
    let compact = f.ask(FILTERED, &mira, None).await.2;
    assert!(!compact.contains("Update available"));
    assert_eq!(offer(&compact), form);
    assert!(f
        .ask(FILTERED, &other, None)
        .await
        .2
        .contains("Update available"));
    assert!(!f
        .ask("/desk?page=reserve&id=1", &mira, None)
        .await
        .2
        .contains(CHOOSE));
    fs::write(&release, "new marker").unwrap();
    assert_eq!(f.ask(CHOOSE, &mira, Some(&form)).await.0, 303);
    let next = f.ask(FILTERED, &mira, None).await.2;
    assert!(next.contains("Update available"));
    assert!(!next.contains("body{color:green}"));
    assert!(!next.contains("new marker"));
    assert_eq!(f.ask(CHOOSE, &mira, Some(&offer(&next))).await.0, 303);
    let applied = f.ask(FILTERED, &mira, None).await.2;
    assert!(applied.contains("body{color:green}"));
    assert!(!applied.contains(CHOOSE));
    let (new, _) = f.enter(&other, "account=rowan").await;
    assert!(!f.ask(FILTERED, &new, None).await.2.contains(CHOOSE));
    assert_eq!(f.ask(CHOOSE, &other, Some(&form)).await.0, 401);
    assert_eq!(fs::read(&state).unwrap(), before);
}

#[tokio::test]
async fn broken_rollout_and_rollback_leave_pinned_screen_and_form_drafts_intact() {
    let f = Fixture::configured(false, true);
    let (cookie, csrf) = f.enter("", "account=mira").await;
    let token = f.bearer("mira").await;
    let initial = f.api("/view", &token, None, 200).await;
    let pin = &[initial["revision"].as_str().unwrap()];
    let root = f.root.join("views");
    let path = root.join("page.jot");
    let source = fs::read_to_string(&path).unwrap();
    fs::write(&path, source.replace("Common Ground", "New Festival")).unwrap();
    let good = offer(&f.ask("/desk", &cookie, None).await.2);
    let draft = format!(
        "csrf={csrf}&request={}&id=1&name=Unsaved&email=bad",
        random_id().unwrap()
    );
    let (status, _, error) = f.ask("/desk/book", &cookie, Some(&draft)).await;
    assert!((400..500).contains(&status));
    assert!(error.contains("Unsaved") && error.contains("Common Ground"));
    assert!(!error.contains(CHOOSE));
    fs::write(&path, ">> document:\n  > heading.1: Broken").unwrap();
    assert_eq!(f.ask(CHOOSE, &cookie, Some(&good)).await.0, 303);
    f.api("/view", &token, None, 503).await;
    assert_eq!(f.api_pinned("/view", &token, None, 200, pin).await, initial);
    let html = f.ask("/desk", &cookie, None).await.2;
    assert!(html.contains("Common Ground") && !html.contains(CHOOSE));
    fs::write(&path, &source).unwrap();
    fs::write(root.join("edition.txt"), "../site").unwrap();
    assert_eq!(f.api_pinned("/view", &token, None, 200, pin).await, initial);
    fs::remove_file(root.join("edition.txt")).unwrap();
    assert_eq!(f.api_pinned("/view", &token, None, 200, pin).await, initial);
    assert!(!f.ask("/desk", &cookie, None).await.2.contains(CHOOSE));
}
