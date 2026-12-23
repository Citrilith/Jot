use super::*;
use std::time::SystemTime;

const NATIVE: (&str, &str) = (KIND, CLIENT);
const LOGIN_PATH: &str = "/app/login";
const RESUME: &str = "/app/resume";
const FORGET: &str = "/app/forget";
const PARTNER: &str = "/app/partner";
const ACTIVITY: &str = "/app/activity";

fn guest(remember: bool) -> Value {
    json!({"account":"mira","password":"guest test passphrase","remember":remember})
}

fn bearer(reply: &Value, field: &str) -> String {
    format!("Bearer {}", reply[field].as_str().unwrap())
}

fn destination() -> Value {
    json!({"account":"mira","partner":"citruscon"})
}

async fn ticket(app: &Router, reply: &Value, expected: u16) -> Value {
    let proof = bearer(reply, "token");
    let headers = [NATIVE, ("authorization", &proof)];
    let (body, cookie) = post_json(app, PARTNER, &headers, &destination(), expected).await;
    assert!(cookie.is_none());
    body
}

pub(super) async fn deny_partner(app: &Router, reply: &Value) {
    assert!(ticket(app, reply, 401).await.get("partnerTicket").is_none());
    let proof = bearer(reply, "token");
    let headers = [NATIVE, ("authorization", &proof)];
    post_json(app, ACTIVITY, &headers, &destination(), 401).await;
}

#[tokio::test]
async fn app_endpoints_require_configured_native_authentication() {
    let demo = Fixture::new();
    post_json(&demo.app(), LOGIN_PATH, &[NATIVE], &guest(false), 405).await;
    let root = Fixture::new();
    post_json(
        &root.protected(true),
        LOGIN_PATH,
        &[NATIVE],
        &guest(false),
        405,
    )
    .await;
    let root = Fixture::new();
    let (app, _) = paired(&root);
    for headers in [
        vec![],
        vec![NATIVE, NATIVE],
        vec![NATIVE, ("origin", ORIGIN)],
        vec![NATIVE, ("cookie", "session=local")],
        vec![(KIND, WEB), ("origin", ORIGIN)],
        vec![NATIVE, ("x-jotwire-partner", "citruscon")],
    ] {
        for path in [LOGIN_PATH, RESUME, FORGET, PARTNER, ACTIVITY] {
            post_json(&app, path, &headers, &guest(false), 400).await;
        }
    }
    post_json(
        &app,
        LOGIN_PATH,
        &[NATIVE, ("authorization", "Bearer abc")],
        &guest(false),
        400,
    )
    .await;
    let mut bad = guest(true);
    bad["password"] = json!("unaccepted password");
    post_json(&app, LOGIN_PATH, &[NATIVE], &bad, 401).await;
    bad["organizer"] = json!(true);
    post_json(&app, LOGIN_PATH, &[NATIVE], &bad, 400).await;
}

#[tokio::test]
async fn app_grants_and_event_grants_are_not_interchangeable() {
    let root = Fixture::new();
    let (app, peer) = paired(&root);
    let (primary, cookie) = post_json(&app, LOGIN_PATH, &[NATIVE], &guest(true), 200).await;
    assert!(cookie.is_none());
    assert_eq!(primary["appLogin"], 1);
    assert_eq!(primary["id"], "mira");
    assert_eq!(primary["organizer"], false);
    assert!(primary.get("partnerTicket").is_none());
    let proof = bearer(&primary, "resumeToken");
    let device = marker(&primary);
    let headers = [NATIVE, ("authorization", &proof)];
    for path in ["/session/resume", "/session/forget"] {
        post_json(&app, path, &headers, &device, 401).await;
    }
    let credentials = json!({"account":"mira","password":"guest test passphrase"});
    let (event, _) = post_json(&app, "/login", &[NATIVE], &credentials, 200).await;
    let proof = bearer(&event, "resumeToken");
    let event_headers = [NATIVE, ("authorization", &proof)];
    for path in [RESUME, FORGET] {
        post_json(&app, path, &event_headers, &marker(&event), 401).await;
    }
    let (event_resumed, _) = post_json(
        &app,
        "/session/resume",
        &event_headers,
        &marker(&event),
        200,
    )
    .await;
    let (web, _) = post_json(
        &app,
        "/login",
        &[(KIND, WEB), ("origin", ORIGIN)],
        &credentials,
        200,
    )
    .await;
    for ordinary in [&event, &event_resumed, &web] {
        assert!(ordinary.get("appLogin").is_none());
        deny_partner(&app, ordinary).await;
    }
    post_json(&app, PARTNER, &headers, &destination(), 401).await;
    drop(app);
    let app = root.protected_with_partner(true, Some(&root.0.join("partner")));
    let (resumed, cookie) = post_json(&app, RESUME, &headers, &device, 200).await;
    assert!(cookie.is_none() && resumed.get("resumeToken").is_none());
    assert_eq!(resumed["appLogin"], 1);
    assert_eq!(marker(&resumed), device);
    assert_ne!(resumed["token"], primary["token"]);
    assert_eq!(
        secure(&app, "/snapshot", resumed["token"].as_str().unwrap(), None)
            .await
            .0,
        200
    );
    let reply = ticket(&app, &resumed, 200).await;
    assert_eq!(reply.as_object().unwrap().len(), 1);
    let handoff = reply["partnerTicket"].as_str().unwrap();
    assert!(!peer.redeem_partner("mira", handoff, true, SystemTime::now()));
    assert!(peer.redeem_partner("mira", handoff, false, SystemTime::now()));
    assert!(!peer.redeem_partner("mira", handoff, false, SystemTime::now()));
    post_json(&app, FORGET, &headers, &device, 204).await;
    post_json(&app, RESUME, &headers, &device, 401).await;
    deny_partner(&app, &resumed).await;
    post_json(
        &app,
        "/session/resume",
        &event_headers,
        &marker(&event),
        200,
    )
    .await;
}

#[tokio::test]
async fn temporary_app_access_authorizes_only_its_own_guest_until_logout() {
    let root = Fixture::new();
    let (app, peer) = paired(&root);
    let (session, _) = post_json(&app, LOGIN_PATH, &[NATIVE], &guest(false), 200).await;
    assert_eq!(session["appLogin"], 1);
    for key in ["resumeToken", "sessionId", "resumeSeconds", "partnerTicket"] {
        assert!(session.get(key).is_none());
    }
    let proof = bearer(&session, "token");
    let headers = [NATIVE, ("authorization", &proof)];
    for (request, expected) in [
        (json!({"account":"rowan","partner":"citruscon"}), 401),
        (json!({"account":"mira","partner":"fieldday"}), 400),
        (
            json!({"account":"mira","partner":"citruscon","remember":true}),
            400,
        ),
    ] {
        for path in [PARTNER, ACTIVITY] {
            post_json(&app, path, &headers, &request, expected).await;
        }
    }
    let (response, cookie) = post_json(&app, ACTIVITY, &headers, &destination(), 204).await;
    assert!(response.is_null() && cookie.is_none());
    assert_eq!(fs::read_dir(root.0.join("partner")).unwrap().count(), 0);
    let issued = ticket(&app, &session, 200).await;
    assert!(peer.redeem_partner(
        "mira",
        issued["partnerTicket"].as_str().unwrap(),
        false,
        SystemTime::now()
    ));
    post_json(&app, "/logout", &headers, &json!({}), 204).await;
    deny_partner(&app, &session).await;
    let mut staff = login_body();
    staff["remember"] = json!(true);
    let (organizer, _) = post_json(&app, LOGIN_PATH, &[NATIVE], &staff, 200).await;
    assert_eq!(organizer["organizer"], true);
    deny_partner(&app, &organizer).await;
    let proof = bearer(&organizer, "token");
    let headers = [NATIVE, ("authorization", &proof)];
    for path in [PARTNER, ACTIVITY] {
        post_json(
            &app,
            path,
            &headers,
            &json!({"account":"desk","partner":"citruscon"}),
            401,
        )
        .await;
    }
}
