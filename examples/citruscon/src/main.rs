//! Loopback-only demo. Mira and Rowan are public fictional personas.
mod html;
mod model;
mod ui;

use axum::{
    extract::{DefaultBodyLimit, Path, Query, Request, State},
    http::{header, HeaderMap, StatusCode},
    middleware::{self, Next},
    response::{Html, IntoResponse, Redirect, Response},
    routing::{get, post},
    Form, Json, Router,
};
use model::{Database, Outcome, Session};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    io::Read,
    path::PathBuf,
    sync::{Arc, Mutex},
};
use ui::Route;

type Result<T> = std::result::Result<T, StatusCode>;
const BAD: StatusCode = StatusCode::BAD_REQUEST;
const BUSY: StatusCode = StatusCode::SERVICE_UNAVAILABLE;
const DENIED: StatusCode = StatusCode::FORBIDDEN;
const EXPIRED: StatusCode = StatusCode::UNAUTHORIZED;
const STYLE: &str = concat!(
    include_str!("../views/page.css"),
    "\n",
    include_str!("../views/map.css"),
    "\n",
    include_str!("../views/badge.css")
);
const ARCADE: &str = include_str!("../views/arcade.js");
const BADGE: &str = include_str!("../views/badge.js");
const MOTION: &str = include_str!("../views/motion.js");

fn random_id() -> Result<String> {
    let mut bytes = [0; 24];
    std::fs::File::open("/dev/urandom")
        .and_then(|mut f| f.read_exact(&mut bytes))
        .map_err(|_| BUSY)?;
    Ok(bytes.iter().map(|n| format!("{n:02x}")).collect())
}
fn header_text<'a>(h: &'a HeaderMap, key: &str) -> Option<&'a str> {
    h.get(key)?.to_str().ok()
}
struct Browser {
    user: &'static str,
    csrf: String,
    notice: Option<Outcome>,
}
struct Service {
    origin: String,
    revision: String,
    events: Vec<Session>,
    db: Mutex<Database>,
    browsers: Mutex<HashMap<String, Browser>>,
    phones: Mutex<HashMap<String, &'static str>>,
}
type App = Arc<Service>;
impl Service {
    fn change(
        &self,
        user: &str,
        action: &str,
        resource: u32,
        version: u32,
        key: &str,
        from: Option<Route>,
    ) -> Result<(Route, Outcome)> {
        let (op, id) = match (action, resource >= ui::PLAN) {
            ("book", true) => ("save", resource - ui::PLAN),
            ("cancel", true) => ("unsave", resource - ui::PLAN),
            ("book" | "cancel", false) => (action, resource),
            _ => return Err(BAD),
        };
        if !self.events.iter().any(|s| s.id == id)
            || (op == "cancel") != (version != 0)
            || key.len() != 48
            || !key.bytes().all(|c| c.is_ascii_hexdigit())
        {
            return Err(BAD);
        }
        let mut db = self.db.lock().map_err(|_| BUSY)?;
        // A stale cancellation page must never release a replacement ticket.
        if op == "cancel"
            && db
                .snapshot(user)
                .tickets
                .get(&id)
                .is_some_and(|code| code != &format!("CC-{version:05}"))
        {
            return Ok((
                Route::named("tickets"),
                Outcome {
                    success: false,
                    message: "This ticket has changed. Check your current passes.".into(),
                },
            ));
        }
        let result = db
            .apply(user, op, id, key, &self.events)
            .map_err(|_| BUSY)?;
        let next = match op {
            "save" | "unsave" => from.unwrap_or_else(|| Route::detail(id)),
            "book" if !result.success => Route::detail(id),
            _ => Route::named("tickets"),
        };
        Ok((next, result))
    }
    fn render(
        &self,
        user: &str,
        route: &Route,
        web: bool,
        notice: Option<&Outcome>,
    ) -> Result<Value> {
        let state = self.db.lock().map_err(|_| BUSY)?.snapshot(user);
        ui::document(route, &self.events, &state, user, web, notice)
    }
}
fn cookie(h: &HeaderMap) -> Option<&str> {
    header_text(h, "cookie")?
        .split(';')
        .find_map(|p| p.trim().strip_prefix("citrus="))
}
async fn web(State(app): State<App>, h: HeaderMap, Query(route): Query<Route>) -> Result<Response> {
    route.check(&app.events)?;
    let (id, user, csrf, notice) = {
        let mut browsers = app.browsers.lock().map_err(|_| BUSY)?;
        let id = match cookie(&h).filter(|v| browsers.contains_key(*v)) {
            Some(id) => id.to_owned(),
            None => {
                if browsers.len() >= 1024 {
                    return Err(BUSY);
                }
                let id = random_id()?;
                browsers.insert(
                    id.clone(),
                    Browser {
                        user: "mira",
                        csrf: random_id()?,
                        notice: None,
                    },
                );
                id
            }
        };
        let b = browsers.get_mut(&id).ok_or(BUSY)?;
        (id, b.user, b.csrf.clone(), b.notice.take())
    };
    let doc = app.render(user, &route, true, notice.as_ref())?;
    let page = html::document(&doc, &csrf, &route.url())?;
    let cookie = format!("citrus={id}; Path=/desk; HttpOnly; SameSite=Strict");
    Ok(([(header::SET_COOKIE, cookie)], Html(page)).into_response())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Submission {
    csrf: String,
    from: String,
    id: u32,
    version: u32,
    request: String,
    #[serde(default)]
    search: String,
}
async fn submit(
    State(app): State<App>,
    h: HeaderMap,
    Path(action): Path<String>,
    Form(f): Form<Submission>,
) -> Result<Redirect> {
    if header_text(&h, "origin").is_some_and(|s| s != app.origin) {
        return Err(DENIED);
    }
    let mut browsers = app.browsers.lock().map_err(|_| BUSY)?;
    let b = browsers.get_mut(cookie(&h).ok_or(DENIED)?).ok_or(DENIED)?;
    if f.csrf != b.csrf {
        return Err(DENIED);
    }
    let mut route = Route::parse(&f.from)?;
    route.check(&app.events)?;
    match action.as_str() {
        "find" if route.page.is_empty() && f.id == 0 && f.version == 0 => {
            route.q = f.search.trim().into();
            route.check(&app.events)?;
        }
        "profile" if f.id == 0 && f.version == 0 => {
            b.csrf = random_id()?;
            b.user = if b.user == "mira" { "rowan" } else { "mira" };
            b.notice = Some(Outcome {
                success: true,
                message: format!("Viewing {}’s weekend.", ui::name(b.user)),
            });
        }
        _ => {
            let (next, notice) =
                app.change(b.user, &action, f.id, f.version, &f.request, Some(route))?;
            route = next;
            b.notice = Some(notice);
        }
    }
    Ok(Redirect::to(&route.url()))
}

// The installed demo host accepts a deliberately small set of JotWire operations.
// Only guest profiles participate. The server never accepts a real password.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Login {
    account: String,
}
async fn login(State(app): State<App>, Json(l): Json<Login>) -> Result<Json<Value>> {
    let account = match l.account.as_str() {
        "mira" => "mira",
        "rowan" => "rowan",
        _ => return Err(EXPIRED),
    };
    let token = random_id()?;
    let mut phones = app.phones.lock().map_err(|_| BUSY)?;
    if phones.len() >= 256 {
        return Err(BUSY);
    }
    phones.insert(token.clone(), account);
    Ok(Json(
        json!({"id":account,"organizer":false,"token":token,"event":"c17c17c17c17c17c17c17c17c17c17c17c17c17c17c17c17","serverViews":1}),
    ))
}
fn token(h: &HeaderMap) -> Result<&str> {
    header_text(h, "authorization")
        .and_then(|v| v.strip_prefix("Bearer "))
        .ok_or(EXPIRED)
}
fn guest(app: &App, h: &HeaderMap) -> Result<&'static str> {
    app.phones
        .lock()
        .map_err(|_| BUSY)?
        .get(token(h)?)
        .copied()
        .ok_or(EXPIRED)
}
async fn logout(State(app): State<App>, h: HeaderMap) -> Result<StatusCode> {
    app.phones
        .lock()
        .map_err(|_| BUSY)?
        .remove(token(&h)?)
        .ok_or(EXPIRED)?;
    Ok(StatusCode::NO_CONTENT)
}
async fn snapshot(State(app): State<App>, h: HeaderMap) -> Result<Json<Value>> {
    let user = guest(&app, &h)?;
    let cursor = app.db.lock().map_err(|_| BUSY)?.snapshot(user).cursor;
    Ok(Json(
        json!({"cursor":cursor,"value":{"id":user,"name":ui::name(user),"organizer":false,"events":[],"tickets":[]}}),
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Intent {
    path: String,
    id: u32,
    version: u32,
    request: String,
    fields: HashMap<String, String>,
}
async fn native(
    method: axum::http::Method,
    State(app): State<App>,
    h: HeaderMap,
    Query(route): Query<Route>,
    intent: Option<Json<Intent>>,
) -> Result<Response> {
    let user = guest(&app, &h)?;
    if header_text(&h, "jotl-accept") != Some("0.6") {
        return Err(BAD);
    }
    if header_text(&h, "jotwire-layout").is_some_and(|layout| layout != app.revision) {
        return Ok((StatusCode::CONFLICT, Json(json!({"code":"layout-expired"}))).into_response());
    }
    if !route.q.is_empty() || (method == axum::http::Method::POST) != intent.is_some() {
        return Err(BAD);
    }
    route.check(&app.events)?;
    let mut notice = None;
    let mut route = route;
    if let Some(Json(op)) = intent {
        let action = op.path.strip_prefix("/desk/").ok_or(BAD)?;
        if action == "find" && op.version == 0 && op.fields.len() == 1 {
            route = Route::search(op.fields.get("search").ok_or(BAD)?, op.id)?;
        } else {
            if !op.fields.is_empty() {
                return Err(BAD);
            }
            let (next, result) = app.change(user, action, op.id, op.version, &op.request, None)?;
            route = next;
            notice = Some(result);
        }
    }
    let doc = app.render(user, &route, false, notice.as_ref())?;
    let transient = !route.q.is_empty();
    route.q.clear();
    let styles: Value = serde_json::from_str(ui::NATIVE).map_err(|_| BUSY)?;
    Ok(([("jotl-version","0.6")],Json(json!({"version":1,"path":route.url(),"revision":app.revision,"styles":styles,"document":doc,"transient":transient}))).into_response())
}

async fn local(State(app): State<App>, request: Request, next: Next) -> Response {
    if header_text(request.headers(), "host") != app.origin.strip_prefix("http://") {
        return DENIED.into_response();
    }
    let mut response = next.run(request).await;
    let headers = response.headers_mut();
    headers.insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, "nosniff".parse().unwrap());
    headers.insert(header::CONTENT_SECURITY_POLICY,"default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'".parse().unwrap());
    response
}
#[tokio::main]
async fn main() -> std::io::Result<()> {
    let mut port = 4389u16;
    let mut data = PathBuf::from("target/citruscon.json");
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--port" => {
                port = args
                    .next()
                    .and_then(|v| v.parse().ok())
                    .expect("--port NUMBER")
            }
            "--data" => data = args.next().expect("--data PATH").into(),
            _ => panic!("usage: citruscon [--port NUMBER] [--data PATH]"),
        }
    }
    let mut events: Vec<Session> = serde_json::from_str(ui::CATALOG)?;
    events.sort_by_key(|s| (s.day, s.start, s.id));
    ui::validate_catalog(&events);
    let db = Database::open(data, &events)?;
    let tcp = tokio::net::TcpListener::bind(("127.0.0.1", port)).await?;
    let origin = format!("http://{}", tcp.local_addr()?);
    let revision = format!(
        "{:x}",
        Sha256::digest([ui::PAGE, ui::CATALOG, ui::NATIVE].concat())
    );
    let app = Arc::new(Service {
        origin: origin.clone(),
        revision,
        events,
        db: Mutex::new(db),
        browsers: Mutex::default(),
        phones: Mutex::default(),
    });
    let router = Router::new()
        .route("/", get(|| async { Redirect::to("/desk") }))
        .route("/desk", get(web))
        .route("/desk/{action}", post(submit))
        .route("/login", post(login))
        .route("/logout", post(logout))
        .route("/snapshot", get(snapshot))
        .route("/view", get(native).post(native))
        .route(
            "/style.css",
            get(|| async { ([(header::CONTENT_TYPE, "text/css")], STYLE) }),
        )
        .route(
            "/arcade.js",
            get(|| async { ([(header::CONTENT_TYPE, "text/javascript")], ARCADE) }),
        )
        .route(
            "/badge.js",
            get(|| async { ([(header::CONTENT_TYPE, "text/javascript")], BADGE) }),
        )
        .route(
            "/motion.js",
            get(|| async { ([(header::CONTENT_TYPE, "text/javascript")], MOTION) }),
        )
        .layer(DefaultBodyLimit::max(8192))
        .layer(middleware::from_fn_with_state(app.clone(), local))
        .with_state(app);
    println!("{origin}/desk");
    axum::serve(tcp, router).await
}
