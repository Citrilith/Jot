// Exercise both transports through the actual auth, guard and access layers.
use super::*;
use std::os::unix::fs::PermissionsExt;

mod application;

const ORIGIN: &str = "https://127.0.0.1:12345";
const KIND: &str = "x-jotwire-session";
const CLIENT: &str = "native-v1";
const WEB: &str = "browser-v1";

impl Fixture {
    fn protected(&self, enabled: bool) -> Router {
        self.protected_with_partner(enabled, None)
    }

    fn protected_with_partner(&self, enabled: bool, partner: Option<&Path>) -> Router {
        let site = self.0.join("site");
        fs::create_dir_all(&site).unwrap();
        fs::set_permissions(&self.0, fs::Permissions::from_mode(0o700)).unwrap();
        let auth = self.0.join("accounts.json");
        if !auth.exists() {
            auth::provision(
                &auth,
                br#"{"desk":"example test password"}"#.as_slice(),
                supported,
            )
            .unwrap();
        }
        let mut passwords = auth::Passwords::load(&auth, &site, supported).unwrap();
        if let Some(dir) = partner {
            passwords = passwords
                .with_partner(dir, &site, "fieldday", "citruscon")
                .unwrap();
        }
        let store = Store::protected(self.path()).unwrap();
        let persistent = enabled.then(|| {
            auth::Remembered::open(
                &self.0.join("sessions.json"),
                &site,
                ORIGIN,
                &store.current.event,
                &passwords,
            )
            .unwrap()
        });
        router_with_views(
            Policy::https(ORIGIN, 12345).unwrap(),
            site,
            store,
            Some(passwords),
            persistent,
            #[cfg(feature = "server-ui")]
            None,
        )
        .layer(axum::Extension(axum::extract::ConnectInfo(
            HOST.parse::<SocketAddr>().unwrap(),
        )))
    }
}

fn paired(root: &Fixture) -> (Router, auth::Passwords) {
    let dir = root.0.join("partner");
    fs::create_dir(&dir).unwrap();
    fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).unwrap();
    let credentials = root.0.join("accounts.json");
    auth::provision(
        &credentials,
        br#"{"desk":"example test password","mira":"guest test passphrase"}"#.as_slice(),
        supported,
    )
    .unwrap();
    let app = root.protected_with_partner(true, Some(&dir));
    let site = root.0.join("site");
    let peer = auth::Passwords::load(&credentials, &site, supported)
        .unwrap()
        .with_partner(&dir, &site, "citruscon", "fieldday")
        .unwrap();
    (app, peer)
}

#[tokio::test]
async fn partner_login_is_native_guest_only_and_cannot_be_chained() {
    use std::time::SystemTime;
    let root = Fixture::new();
    let (app, peer) = paired(&root);
    let partner = ("x-jotwire-partner", "citruscon");
    let guest = json!({"account":"mira","password":"guest test passphrase"});
    for (headers, body) in [
        (vec![partner], login_body()),
        (vec![partner, partner], guest.clone()),
        (
            vec![partner, ("origin", ORIGIN), (KIND, WEB)],
            guest.clone(),
        ),
        (vec![partner, ("cookie", "client=web")], guest.clone()),
    ] {
        let (reply, _) = post_json(&app, "/login", &headers, &body, 200).await;
        assert!(reply.get("partnerTicket").is_none());
    }
    let (reply, _) = post_json(&app, "/login", &[partner], &guest, 200).await;
    assert!(reply.get("resumeToken").is_none());
    let ticket = reply["partnerTicket"].as_str().unwrap();
    assert!(peer.redeem_partner("mira", ticket, false, SystemTime::now()));

    let exchange = "/session/exchange";
    let claim = json!({"account":"mira","remember":true});
    let request = |account| {
        let ticket = peer
            .issue_partner(account, "fieldday", true, SystemTime::now())
            .unwrap();
        format!("Bearer {ticket}")
    };
    let auth = request("mira");
    let bearer = ("authorization", auth.as_str());
    let native = [(KIND, CLIENT), bearer];
    for headers in [
        vec![bearer],
        vec![(KIND, WEB), bearer, ("origin", ORIGIN)],
        vec![(KIND, CLIENT), bearer, ("cookie", "client=web")],
        vec![(KIND, CLIENT), bearer, partner],
    ] {
        post_json(&app, exchange, &headers, &claim, 400).await;
    }
    post_json(
        &app,
        exchange,
        &native,
        &json!({"account":"mira","remember":true,"organizer":true}),
        400,
    )
    .await;
    post_json(
        &app,
        exchange,
        &[(KIND, CLIENT), ("authorization", &request("desk"))],
        &json!({"account":"desk","remember":true}),
        401,
    )
    .await;
    let (issued, cookie) = post_json(&app, exchange, &native, &claim, 200).await;
    assert_eq!(issued["id"], "mira");
    assert_eq!(issued["organizer"], false);
    assert!(cookie.is_none() && issued.get("partnerTicket").is_none());
    assert_ne!(issued["token"], reply["token"]);
    post_json(&app, exchange, &native, &claim, 401).await;
    let proof = format!("Bearer {}", issued["resumeToken"].as_str().unwrap());
    let (resumed, _) = post_json(
        &app,
        "/session/resume",
        &[(KIND, CLIENT), ("authorization", &proof), partner],
        &marker(&issued),
        200,
    )
    .await;
    assert_eq!(resumed["id"], "mira");
    assert!(resumed.get("partnerTicket").is_none());
    for session in [&issued, &resumed] {
        application::deny_partner(&app, session).await;
    }
}

async fn post_json(
    app: &Router,
    path: &str,
    headers: &[(&str, &str)],
    body: &Value,
    expected: u16,
) -> (Value, Option<String>) {
    let mut req = Request::builder()
        .uri(path)
        .method("POST")
        .header("host", HOST)
        .header("content-type", "application/json");
    for &(key, value) in headers {
        req = req.header(key, value);
    }
    let res = app
        .clone()
        .oneshot(req.body(HttpBody::from(body.to_string())).unwrap())
        .await
        .unwrap();
    assert_eq!(res.status().as_u16(), expected, "{path}");
    assert_eq!(res.headers()["cache-control"], "no-store");
    let cookie = res
        .headers()
        .get("set-cookie")
        .map(|v| v.to_str().unwrap().to_owned());
    if expected >= 400 {
        assert!(
            cookie.is_none(),
            "A stale request must not erase a newer login"
        );
    }
    let bytes = to_bytes(res.into_body(), 65536).await.unwrap();
    (
        if bytes.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&bytes).unwrap()
        },
        cookie,
    )
}

fn login_body() -> Value {
    json!({"account":"desk","password":"example test password"})
}

fn marker(reply: &Value) -> Value {
    json!({"sessionId":reply["sessionId"],"account":reply["id"],"event":reply["event"]})
}

#[tokio::test]
async fn only_explicit_password_logins_can_be_remembered() {
    let root = Fixture::new();
    let app = root.protected(false);
    let (reply, cookie) = post_json(&app, "/login", &[(KIND, CLIENT)], &login_body(), 200).await;
    assert!(
        cookie.is_none() && reply.get("resumeToken").is_none() && reply.get("sessionId").is_none()
    );
    drop(app);
    let app = root.protected(true);
    let (reply, cookie) = post_json(&app, "/login", &[], &login_body(), 200).await;
    assert!(cookie.is_none() && reply.get("sessionId").is_none());
    for (headers, code) in [
        (vec![(KIND, WEB)], 403),
        (vec![(KIND, CLIENT), ("origin", ORIGIN)], 400),
        (vec![(KIND, CLIENT), (KIND, CLIENT)], 400),
        (vec![(KIND, "other")], 400),
        (vec![(KIND, WEB), ("origin", "https://other.test")], 403),
    ] {
        post_json(&app, "/login", &headers, &login_body(), code).await;
    }
}

#[tokio::test]
async fn device_restore_survives_restart_and_revocation_is_scoped_and_durable() {
    let root = Fixture::new();
    let app = root.protected(true);
    let (phone, cookie) = post_json(&app, "/login", &[(KIND, CLIENT)], &login_body(), 200).await;
    assert!(cookie.is_none());
    let key = phone["resumeToken"].as_str().unwrap();
    assert_eq!(key.len(), 48);
    assert_ne!(key, phone["token"]);
    assert_eq!(secure(&app, "/snapshot", key, None).await.0, 401);
    let bearer = format!("Bearer {key}");
    let native = [(KIND, CLIENT), ("authorization", bearer.as_str())];
    let password = marker(&phone);
    let (browser, cookie) = post_json(
        &app,
        "/login",
        &[(KIND, WEB), ("origin", ORIGIN)],
        &login_body(),
        200,
    )
    .await;
    assert!(browser.get("resumeToken").is_none());
    let cookie = cookie.unwrap();
    assert!(cookie.starts_with("__Secure-jotwire-12345="));
    for attr in [
        "Path=/session",
        "Max-Age=2592000",
        "HttpOnly",
        "Secure",
        "SameSite=Strict",
    ] {
        assert!(cookie.split("; ").any(|value| value == attr));
    }
    let pair = cookie.split(';').next().unwrap();
    let secret = pair.split_once('=').unwrap().1;
    assert!(!browser.to_string().contains(secret));
    let web = [(KIND, WEB), ("origin", ORIGIN), ("cookie", pair)];
    let data = marker(&browser);
    let resume = "/session/resume";
    let forget = "/session/forget";
    for route in [resume, forget] {
        post_json(&app, route, &[(KIND, WEB), ("cookie", pair)], &data, 403).await;
        post_json(
            &app,
            route,
            &[
                (KIND, WEB),
                ("origin", ORIGIN),
                ("cookie", pair),
                ("cookie", pair),
            ],
            &data,
            401,
        )
        .await;
        post_json(
            &app,
            route,
            &[
                (KIND, CLIENT),
                ("authorization", &format!("Bearer {secret}")),
            ],
            &data,
            401,
        )
        .await;
        post_json(&app, route, &web, &password, 401).await;
        post_json(&app, route, &native, &data, 401).await;
        for field in ["account", "event", "sessionId"] {
            let mut wrong = password.clone();
            wrong[field] = json!("mira");
            post_json(&app, route, &native, &wrong, 401).await;
        }
    }
    drop(app);
    let app = root.protected(true);
    assert_eq!(
        secure(&app, "/snapshot", phone["token"].as_str().unwrap(), None)
            .await
            .0,
        401
    );
    let mut tokens = Vec::new();
    for _ in 0..2 {
        let (reply, cookie) = post_json(&app, resume, &native, &password, 200).await;
        assert!(cookie.is_none() && reply.get("resumeToken").is_none());
        assert_eq!(marker(&reply), password);
        assert_eq!(reply["organizer"], true);
        let access = reply["token"].as_str().unwrap();
        assert_ne!(access, key);
        assert_eq!(secure(&app, "/snapshot", access, None).await.0, 200);
        tokens.push(access.to_owned());
    }
    assert_ne!(tokens[0], tokens[1]);
    post_json(&app, forget, &native, &password, 204).await;
    for token in tokens {
        assert_eq!(secure(&app, "/snapshot", &token, None).await.0, 401);
    }
    drop(app);
    let app = root.protected(true);
    post_json(&app, resume, &native, &password, 401).await;
    let (reply, cookie) = post_json(&app, resume, &web, &data, 200).await;
    assert!(cookie.is_none() && reply.get("resumeToken").is_none());
    assert_eq!(marker(&reply), data);
    let (_, clear) = post_json(&app, forget, &web, &data, 204).await;
    assert!(clear.unwrap().contains("Max-Age=0"));
    post_json(&app, resume, &web, &data, 401).await;
}
