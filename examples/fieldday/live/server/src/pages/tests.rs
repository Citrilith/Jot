//! In-process browser protocol checks. No listener, browser or account file survives a test.
use super::*;
use crate::{auth, router_with_views, supported, Store};
use axum::{
    body::{to_bytes, Body},
    extract::ConnectInfo,
    http::Request,
};
use std::fs;
use tower::ServiceExt;

mod native;
mod receipts;
mod session;
mod updates;

const HOST: &str = "127.0.0.1:12345";

struct Fixture {
    app: Router,
    root: PathBuf,
    origin: String,
}
impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.root).unwrap();
    }
}

fn field(body: &str, name: &str) -> String {
    let prefix = format!("name={name} value=\"");
    body.split_once(&prefix)
        .unwrap()
        .1
        .split('"')
        .next()
        .unwrap()
        .into()
}

impl Fixture {
    fn new(https: bool) -> Self {
        Self::configured(https, false)
    }

    fn configured(https: bool, confirm_layouts: bool) -> Self {
        use std::os::unix::fs::DirBuilderExt;
        let root = std::env::temp_dir().join(format!("fieldday-pages-{}", random_id().unwrap()));
        fs::DirBuilder::new().mode(0o700).create(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let site = root.join("site");
        fs::create_dir(&site).unwrap();
        let views = root.join("views");
        fs::create_dir(&views).unwrap();
        let source = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../views");
        for file in ["page.jot", "page.css"] {
            fs::copy(source.join(file), views.join(file)).unwrap();
        }
        if https {
            auth::provision(
                &root.join("auth.json"),
                br#"{"desk":"example test passphrase"}"#.as_slice(),
                supported,
            )
            .unwrap();
        }
        let mut fixture = Self {
            app: Router::new(),
            root,
            origin: String::new(),
        };
        fixture.restart(https, confirm_layouts, false);
        fixture
    }

    fn restart(&mut self, https: bool, confirm_layouts: bool, remember: bool) {
        self.app = Router::new();
        let root = &self.root;
        let site = root.join("site");
        let mut views = directory(root.join("views"), &site).unwrap();
        views.confirm_layouts = confirm_layouts;
        let path = root.join("event.json");
        let addr = HOST.parse().unwrap();
        let (policy, store, passwords) = if https {
            let path_auth = root.join("auth.json");
            (
                Policy::https(&format!("https://{HOST}"), 12345).unwrap(),
                Store::protected(path).unwrap(),
                Some(auth::Passwords::load(&path_auth, &site, supported).unwrap()),
            )
        } else {
            (
                Policy::demo(addr).unwrap(),
                Store::open(path).unwrap(),
                None,
            )
        };
        self.origin = policy.origin().to_owned();
        let grants = remember.then(|| {
            auth::Remembered::open(
                &root.join("sessions"),
                &site,
                &self.origin,
                &store.current.event,
                passwords.as_ref().unwrap(),
            )
            .unwrap()
        });
        self.app = router_with_views(policy, site, store, passwords, grants, Some(views))
            .layer(Extension(ConnectInfo(addr)));
    }

    async fn ask(&self, path: &str, cookie: &str, form: Option<&str>) -> (u16, HeaderMap, String) {
        let mut request = Request::builder()
            .uri(path)
            .header("host", HOST)
            .header("cookie", cookie);
        if form.is_some() {
            request = request
                .method("POST")
                .header(header::ORIGIN, &self.origin)
                .header("content-type", "application/x-www-form-urlencoded");
        }
        let response = self
            .app
            .clone()
            .oneshot(
                request
                    .body(Body::from(form.unwrap_or("").to_owned()))
                    .unwrap(),
            )
            .await
            .unwrap();
        let status = response.status().as_u16();
        let headers = response.headers().clone();
        assert_eq!(headers[header::CACHE_CONTROL], "no-store");
        let body = String::from_utf8(
            to_bytes(response.into_body(), 512 * 1024)
                .await
                .unwrap()
                .to_vec(),
        )
        .unwrap();
        (status, headers, body)
    }

    async fn enter(&self, previous: &str, credentials: &str) -> (String, String) {
        let (code, headers, _) = self.ask("/desk/login", previous, Some(credentials)).await;
        assert_eq!(code, 303);
        assert_eq!(headers[header::LOCATION], "/desk");
        let set = headers[header::SET_COOKIE].to_str().unwrap();
        for flag in ["Path=/desk", "HttpOnly", "SameSite=Strict"] {
            assert!(set.contains(flag));
        }
        assert_eq!(
            set.contains("; Secure"),
            self.origin.starts_with("https://")
        );
        let cookie = set.split(';').next().unwrap().to_owned();
        let (code, headers, body) = self.ask("/desk", &cookie, None).await;
        assert_eq!(code, 200);
        assert_eq!(headers[header::REFERRER_POLICY], "same-origin");
        let csp = headers[header::CONTENT_SECURITY_POLICY].to_str().unwrap();
        for rule in [
            "script-src 'none'",
            "form-action 'self'",
            "base-uri 'none'",
            "frame-ancestors 'none'",
        ] {
            assert!(csp.contains(rule));
        }
        assert!(!body.contains(cookie.split_once('=').unwrap().1));
        let csrf = field(&body, "csrf");
        assert!(key(&csrf));
        (cookie, csrf)
    }
}

#[tokio::test]
async fn form_auth_requires_origin_and_uses_a_separate_session_namespace() {
    let f = Fixture::new(true);
    let url = "/desk/login";
    let credentials = "account=desk&password=example+test+passphrase";
    for origin in ["", "null", "https://elsewhere.test"] {
        let mut req = Request::builder()
            .method("POST")
            .uri(url)
            .header("host", HOST)
            .header("content-type", "application/x-www-form-urlencoded");
        if !origin.is_empty() {
            req = req.header("origin", origin);
        }
        let response = f
            .app
            .clone()
            .oneshot(req.body(Body::from(credentials)).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), 403);
    }
    let (code, headers, body) = f
        .ask(url, "", Some("account=desk&password=wrong-password"))
        .await;
    assert_eq!(code, 401);
    assert!(!body.contains("wrong-password") && headers.get(header::SET_COOKIE).is_none());
    let (cookie, csrf) = f.enter("", credentials).await;
    let secret = cookie.split_once('=').unwrap().1;
    let req = Request::builder()
        .uri("/snapshot")
        .header("host", HOST)
        .header("cookie", &cookie)
        .header("authorization", format!("Bearer {secret}"));
    assert_eq!(
        f.app
            .clone()
            .oneshot(req.body(Body::empty()).unwrap())
            .await
            .unwrap()
            .status(),
        401
    );
    assert_eq!(
        f.ask("/desk", &format!("{cookie}; {cookie}"), None).await.0,
        400
    );
    let (code, headers, _) = f
        .ask("/desk/logout", &cookie, Some(&format!("csrf={csrf}")))
        .await;
    assert_eq!(code, 303);
    assert!(headers[header::SET_COOKIE]
        .to_str()
        .unwrap()
        .contains("Max-Age=0"));
    assert_eq!(
        f.ask("/desk/logout", &cookie, Some(&format!("csrf={csrf}")))
            .await
            .0,
        401
    );
    assert!(!f
        .ask("/desk?page=organizer", &cookie, None)
        .await
        .2
        .contains("marin@example.test"));
}

#[tokio::test]
async fn changing_profile_retires_forms_and_mutations_are_idempotent_and_versioned() {
    let f = Fixture::new(false);
    let (guest, first) = f.enter("", "account=mira").await;
    assert_eq!(f.ask("/desk?page=organizer", &guest, None).await.0, 404);
    let mutation = |csrf: &str| format!("id=1&version=1&csrf={csrf}&request={}", "a".repeat(48));
    let url = "/desk/pause";
    assert_eq!(f.ask(url, &guest, Some(&mutation(&first))).await.0, 403);
    let (staff, second) = f.enter(&guest, "account=desk").await;
    assert_ne!(guest, staff);
    assert_ne!(first, second);
    assert_eq!(f.ask(url, &guest, Some(&mutation(&first))).await.0, 401);
    assert_eq!(f.ask(url, &staff, Some(&mutation(&first))).await.0, 403);
    assert_eq!(f.ask(url, &staff, Some("id=1&version=1")).await.0, 403);
    assert_eq!(
        f.ask(url, &staff, Some(&format!("{}&id=2", mutation(&second))))
            .await
            .0,
        400
    );
    for _ in 0..2 {
        assert_eq!(f.ask(url, &staff, Some(&mutation(&second))).await.0, 303);
    }
    assert_eq!(
        f.ask("/desk/open", &staff, Some(&mutation(&second)))
            .await
            .0,
        409
    );
    let data: Value =
        serde_json::from_slice(&fs::read(f.root.join("event.json")).unwrap()).unwrap();
    assert_eq!(data["cursor"], 2);
    assert_eq!(data["events"][0]["open"], false);
    assert_eq!(data["receipts"].as_object().unwrap().len(), 1);
}

#[tokio::test]
async fn only_the_booking_session_can_see_its_success_notice_once() {
    let f = Fixture::new(false);
    let (cookie, csrf) = f.enter("", "account=mira").await;
    let (other, _) = f.enter("", "account=rowan").await;
    let redirect = "/desk?page=tickets&id=0&message=booked";
    let notice = "Your reservation is confirmed.";
    assert!(!f.ask(redirect, &cookie, None).await.2.contains(notice));
    let fields = format!(
        "csrf={csrf}&request={}&id=1&name=Reader&email=reader%40example.test",
        random_id().unwrap()
    );
    let (code, headers, _) = f.ask("/desk/book", &cookie, Some(&fields)).await;
    assert_eq!(code, 303);
    assert_eq!(headers[header::LOCATION], redirect);
    assert!(!f.ask(redirect, &other, None).await.2.contains(notice));
    assert!(f.ask(redirect, &cookie, None).await.2.contains(notice));
    assert!(!f.ask(redirect, &cookie, None).await.2.contains(notice));
}
