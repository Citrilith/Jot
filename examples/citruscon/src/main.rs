//! Browser demo on loopback, optional authenticated native endpoint on a private network.
mod expo;
use jotwire_server::{
    auth::{self, Activity},
    guard::Policy,
    tls,
};
use std::{net::SocketAddr, time::Instant};
mod html;
mod model;
mod ui;

use axum::{
    extract::{DefaultBodyLimit, Path, Query, RawQuery, Request, State},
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
    include_str!("../views/atlas.css"),
    "\n",
    include_str!("../views/badge.css")
);
const ARCADE: &str = include_str!("../views/arcade.js");
const BADGE: &str = include_str!("../views/badge.js");
const MOTION: &str = include_str!("../views/motion.js");

// These fixed assets only exist on the loopback router. No URL or
// document can select a filesystem path or change the paired phone service.
#[cfg(citruscon_fonts)]
async fn font(Path(name): Path<String>) -> Result<Response> {
    macro_rules! face {
        ($family:literal) => {
            include_bytes!(concat!(
                env!("CITRUSCON_FONT_DIR"),
                "/Citrilith",
                $family,
                "Alpha12-Roman.ttf"
            ))
        };
    }
    let bytes: &'static [u8] = match name.as_str() {
        "text.ttf" => face!("Text"),
        "sprint.ttf" => face!("Sprint"),
        "orbit.ttf" => face!("Orbit"),
        "vale.ttf" => face!("ValeDisplay"),
        _ => return Err(StatusCode::NOT_FOUND),
    };
    Ok((
        [
            ("content-type", "font/ttf"),
            ("cross-origin-resource-policy", "same-origin"),
        ],
        bytes,
    )
        .into_response())
}

async fn stylesheet() -> impl IntoResponse {
    #[cfg(citruscon_fonts)]
    let css = [STYLE, include_str!("../views/fonts.css")].join("\n");
    #[cfg(not(citruscon_fonts))]
    let css = STYLE;
    ([(header::CONTENT_TYPE, "text/css")], css)
}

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
    db: Arc<Mutex<Database>>,
    browsers: Mutex<HashMap<String, Browser>>,
    phones: Mutex<auth::Sessions<&'static str>>,
    passwords: Option<Arc<auth::Passwords>>,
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
        host: ui::Host,
        notice: Option<&Outcome>,
    ) -> Result<Value> {
        let state = self.db.lock().map_err(|_| BUSY)?.snapshot(user);
        ui::document(route, &self.events, &state, user, host, notice)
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
    let doc = app.render(user, &route, ui::Host::Web, notice.as_ref())?;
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
// Guest tickets remain separate from the Fieldday inventory.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Login {
    account: String,
    password: Option<String>,
}
type Peer = Option<axum::Extension<axum::extract::ConnectInfo<SocketAddr>>>;
async fn login(State(app): State<App>, peer: Peer, Json(l): Json<Login>) -> Result<Json<Value>> {
    let account = match l.account.as_str() {
        "mira" => "mira",
        "rowan" => "rowan",
        _ => return Err(EXPIRED),
    };
    if let Some(passwords) = &app.passwords {
        let axum::Extension(axum::extract::ConnectInfo(peer)) = peer.ok_or(BUSY)?;
        passwords
            .verify(peer.ip(), account, l.password.ok_or(EXPIRED)?)
            .await
            .map_err(|e| match e {
                auth::Denied::Throttled => StatusCode::TOO_MANY_REQUESTS,
                auth::Denied::Invalid => EXPIRED,
                auth::Denied::Unavailable => BUSY,
            })?;
    } else if l.password.is_some() {
        return Err(BAD);
    }
    let token = app
        .phones
        .lock()
        .map_err(|_| BUSY)?
        .issue(account, Instant::now())
        .ok_or(BUSY)?;
    let mut reply = json!({"id":account,"organizer":false,"token":token,"event":"c17c17c17c17c17c17c17c17c17c17c17c17c17c17c17c17","serverViews":1});
    if app.passwords.is_some() {
        reply["expiresInSeconds"] = json!(auth::LIFETIME.as_secs());
        reply["idleSeconds"] = json!(auth::IDLE.as_secs());
    }
    Ok(Json(reply))
}
fn guest(app: &App, h: &HeaderMap, conditional: bool) -> Result<&'static str> {
    let activity = if conditional || header_text(h, "jotwire-poll") == Some("1") {
        Activity::Poll
    } else {
        Activity::Request
    };
    app.phones
        .lock()
        .map_err(|_| BUSY)?
        .account(auth::bearer(h).ok_or(EXPIRED)?, Instant::now(), activity)
        .ok_or(EXPIRED)
}
async fn logout(State(app): State<App>, h: HeaderMap) -> Result<StatusCode> {
    if !app
        .phones
        .lock()
        .map_err(|_| BUSY)?
        .remove(auth::bearer(&h).ok_or(EXPIRED)?)
    {
        return Err(EXPIRED);
    }
    Ok(StatusCode::NO_CONTENT)
}
async fn artwork(State(app): State<App>, h: HeaderMap, Path(id): Path<String>) -> Result<Response> {
    guest(&app, &h, false)?;
    let hall = expo::Hall::ALL
        .into_iter()
        .find(|hall| id == hall.slug())
        .ok_or(StatusCode::NOT_FOUND)?;
    Ok(([(header::CONTENT_TYPE, "image/png")], hall.png()).into_response())
}
async fn snapshot(
    State(app): State<App>,
    h: HeaderMap,
    RawQuery(query): RawQuery,
) -> Result<Response> {
    // The native host checks the cursor even while the guest is idle.
    // A conditional read must not extend the session, even when the cursor changes.
    let user = guest(&app, &h, query.is_some())?;
    let cursor = app.db.lock().map_err(|_| BUSY)?.snapshot(user).cursor;
    if let Some(query) = query {
        let after = query
            .strip_prefix("after=")
            .and_then(|n| n.parse::<u64>().ok())
            .ok_or(BAD)?;
        if cursor == after {
            return Ok(StatusCode::NO_CONTENT.into_response());
        }
    }
    Ok(Json(
        json!({"cursor":cursor,"value":{"id":user,"name":ui::name(user),"organizer":false,"events":[],"tickets":[]}}),
    ).into_response())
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
    let user = guest(&app, &h, false)?;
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
    let visuals = header_text(&h, "jotkit-visuals") == Some("1");
    let presentations = visuals && header_text(&h, "jotkit-presentations") == Some("1");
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
            // A bookmark from the native list should keep its day and track.
            // The caller supplies only the validated logical route, never a URL.
            let inline =
                op.id > ui::PLAN && matches!(route.page.as_str(), "" | "plan") && presentations;
            let (next, result) = app.change(
                user,
                action,
                op.id,
                op.version,
                &op.request,
                inline.then(|| route.clone()),
            )?;
            route = next;
            if !inline || !result.success {
                notice = Some(result);
            }
        }
    }
    // Earlier visual hosts reject an atlas with more than 128 points. Omit
    // its controls and artwork together, keeping every directory link intact.
    let host = if presentations {
        ui::Host::Native
    } else {
        ui::Host::NativeDirectory
    };
    let doc = app.render(user, &route, host, notice.as_ref())?;
    let transient = !route.q.is_empty();
    route.q.clear();
    let mut styles: Value = serde_json::from_str(ui::NATIVE).map_err(|_| BUSY)?;
    let mut envelope = json!({"version":1,"path":route.url(),"revision":app.revision,"document":doc,"transient":transient});
    if visuals {
        let mut layers = vec![include_str!("../views/effects.json")];
        if presentations {
            layers.push(include_str!("../views/presentations.json"));
            if route.page == "map" {
                envelope["exhibits"] = expo::footprints();
            }
            if matches!(route.page.as_str(), "" | "plan") && !transient {
                envelope["submitHere"] = json!(true);
            }
        }
        for layer in layers {
            let effects: Value = serde_json::from_str(layer).map_err(|_| BUSY)?;
            for (part, changes) in effects.as_object().ok_or(BUSY)? {
                for (k, value) in changes.as_object().ok_or(BUSY)? {
                    styles[part][k] = value.clone();
                }
            }
        }
        if let Some((part, name)) = match route.page.as_str() {
            "" => Some(("hero", "arcade")),
            "tickets" => Some(("intro", "badge")),
            _ => None,
        } {
            let catalog: Value =
                serde_json::from_str(&expo::MODELS.replace("{guest}", ui::name(user)))
                    .map_err(|_| BUSY)?;
            envelope["scenes"][name] = catalog[name].clone();
            styles[part]["scene"] = json!(name);
        }
        if presentations && route.page == "expo" {
            envelope["atlas"] = expo::atlas(route.expo_hall(), &route.booth);
            styles["atlasBoard"]["atlas"] = json!(true)
        }
    }
    envelope["styles"] = styles;
    Ok(([("jotl-version", "0.6")], Json(envelope)).into_response())
}

fn native_routes() -> Router<App> {
    Router::new()
        .route("/login", post(login))
        .route("/logout", post(logout))
        .route("/snapshot", get(snapshot))
        .route("/view", get(native).post(native))
        .route("/artwork/{id}", get(artwork))
        .layer(DefaultBodyLimit::max(8192))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Phone {
    listen: SocketAddr,
    origin: String,
    cert: PathBuf,
    key: PathBuf,
    credentials: PathBuf,
}
async fn paired(state: App, settings: PathBuf) -> std::io::Result<()> {
    let cfg: Phone = serde_json::from_slice(&std::fs::read(&settings)?)?;
    let policy = Policy::https(&cfg.origin, cfg.listen.port())?;
    // No files are served from disk. Keep a separate empty public root for
    // the shared key and password store's file checks.
    let site = settings.with_extension("public");
    std::fs::create_dir_all(&site)?;
    let passwords = auth::Passwords::load(&cfg.credentials, &site, |s| {
        matches!(s, "mira" | "rowan" | "desk" | "studio")
    })?;
    let tls = tls::load(&cfg.cert, &cfg.key, &site)?;
    let listener = tokio::net::TcpListener::bind(cfg.listen).await?;
    // A separate token store prevents replaying a loopback token over HTTPS.
    let endpoint = Arc::new(Service {
        origin: cfg.origin.clone(),
        revision: state.revision.clone(),
        events: state.events.clone(),
        db: state.db.clone(),
        browsers: Mutex::default(),
        phones: Mutex::new(auth::Sessions::new(true)),
        passwords: Some(Arc::new(passwords)),
    });
    let routes = native_routes()
        .layer(middleware::from_fn(move |req: Request, next: Next| {
            let policy = policy.clone();
            async move { policy.run(req, next, DENIED).await }
        }))
        .with_state(endpoint);
    println!("CitrusCon guest service listening on {}", cfg.origin);
    tls::serve(listener, tls, routes).await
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
    let mut phone: Option<PathBuf> = None;
    let mut data = PathBuf::from("target/citruscon.json");
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--phone" => phone = Some(args.next().expect("--phone PATH").into()),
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
        Sha256::digest(
            [
                ui::PAGE,
                ui::CATALOG,
                ui::NATIVE,
                expo::MODELS,
                expo::BOOTHS,
                expo::Hall::Expo.slug(),
                expo::Hall::Alley.slug(),
                include_str!("../views/effects.json"),
                include_str!("../views/presentations.json")
            ]
            .concat()
        )
    );
    let app = Arc::new(Service {
        origin: origin.clone(),
        revision,
        events,
        db: Arc::new(Mutex::new(db)),
        browsers: Mutex::default(),
        phones: Mutex::new(auth::Sessions::new(false)),
        passwords: None,
    });
    let router = native_routes();
    #[cfg(citruscon_fonts)]
    let router = router.route("/fonts/{name}", get(font));
    let router = router
        .route("/", get(|| async { Redirect::to("/desk") }))
        .route("/desk", get(web))
        .route("/desk/{action}", post(submit))
        .route(
            "/atlas.svg",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "image/svg+xml")],
                    expo::Hall::Expo.svg(),
                )
            }),
        )
        .route(
            "/alley.svg",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "image/svg+xml")],
                    expo::Hall::Alley.svg(),
                )
            }),
        )
        .route(
            "/atlas.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript")],
                    include_str!("../views/atlas.js"),
                )
            }),
        )
        .route("/style.css", get(stylesheet))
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
        .with_state(app.clone());
    println!("{origin}/desk");
    if let Some(phone) = phone {
        tokio::select! {
            result=paired(app,phone)=>result,
            result=async{axum::serve(tcp,router).await}=>result
        }
    } else {
        axum::serve(tcp, router).await
    }
}
