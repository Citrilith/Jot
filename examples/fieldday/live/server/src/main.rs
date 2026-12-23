//! Demo profiles stay on loopback. Every remote connection requires TLS,
//! provisioned credentials and an explicit origin. No fallback to demo.
#[cfg(feature = "server-ui")]
mod edition;
mod festival;
#[cfg(feature = "server-ui")]
mod pages;
mod remembered;
mod store;
#[cfg(test)]
mod tests;

use axum::{
    extract::{rejection::JsonRejection, DefaultBodyLimit, RawQuery, Request, State},
    http::{header, HeaderMap, StatusCode, Uri},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use festival::{Account, Commit};
use jotwire_server::{
    auth::{self, Activity},
    guard::Policy,
    tls,
};
use serde::Deserialize;
use serde_json::json;
use std::{
    env,
    fs::{self, File},
    io::{self, Read, Write},
    net::SocketAddr,
    os::unix::fs::MetadataExt,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Instant,
};
use store::Store;

#[derive(Debug)]
struct Error(u16, &'static str, &'static str);
type Result<T> = std::result::Result<T, Error>;

impl IntoResponse for Error {
    fn into_response(self) -> Response {
        (
            StatusCode::from_u16(self.0).unwrap(),
            Json(json!({"code":self.1,"message":self.2})),
        )
            .into_response()
    }
}
const LOGIN: Error = Error(401, "session", "Sign in to continue.");
const BAD: Error = Error(
    400,
    "invalid",
    "The request does not match the Fieldday contract.",
);
const LOCAL: Error = Error(403, "origin", "Use the configured Fieldday address.");
const MISSING: Error = Error(404, "missing", "Page not found.");
const BUSY: Error = Error(503, "unavailable", "The server is unavailable.");

fn random_id() -> io::Result<String> {
    let mut bytes = [0u8; 24];
    File::open("/dev/urandom")?.read_exact(&mut bytes)?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

struct StateData {
    session_cookie: String,
    site: PathBuf,
    #[cfg(feature = "server-ui")]
    server_views: bool,
    passwords: Option<Arc<auth::Passwords>>,
    db: Mutex<Database>,
}
struct Database {
    remembered: Option<auth::Remembered>,
    sessions: auth::Sessions<Principal>,
    #[cfg(feature = "server-ui")]
    pages: auth::Sessions<pages::Owner>,
    #[cfg(feature = "server-ui")]
    notices: pages::Notices,
    #[cfg(feature = "server-ui")]
    layouts: pages::Layouts,
    store: Store,
}
// Only an app login can request an additional guest workspace. Ordinary
// Fieldday handlers deliberately see the account alone.
#[derive(Clone, Copy)]
enum Principal {
    Event(Account),
    Application(Account),
}
impl Principal {
    fn account(self) -> Account {
        match self {
            Self::Event(account) | Self::Application(account) => account,
        }
    }
}
type App = Arc<StateData>;
impl Database {
    fn account(&mut self, headers: &HeaderMap, activity: Activity) -> Result<Account> {
        self.sessions
            .account(token(headers)?, Instant::now(), activity)
            .map(Principal::account)
            .ok_or(LOGIN)
    }
}

fn token(headers: &HeaderMap) -> Result<&str> {
    auth::bearer(headers).ok_or(LOGIN)
}

fn account(id: &str) -> Option<Account> {
    serde_json::from_value(json!(id)).ok()
}
fn supported(id: &str) -> bool {
    account(id).is_some()
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Login {
    account: String,
    password: Option<String>,
}

type Body<T> = std::result::Result<Json<T>, JsonRejection>;
type Peer = Option<axum::Extension<axum::extract::ConnectInfo<SocketAddr>>>;

async fn auth_mode(State(app): State<App>) -> Response {
    Json(json!({"mode":if app.passwords.is_some() { "password-v1" } else { "demo" }}))
        .into_response()
}

async fn authenticate(app: &App, peer: Peer, login: Login) -> Result<Account> {
    if let Some(passwords) = &app.passwords {
        let axum::Extension(axum::extract::ConnectInfo(peer)) = peer.ok_or(BUSY)?;
        passwords
            .verify(
                peer.ip(),
                &login.account,
                login.password.unwrap_or_default(),
            )
            .await
            .map_err(|error| match error {
                auth::Denied::Invalid => LOGIN,
                auth::Denied::Unavailable => BUSY,
                auth::Denied::Throttled => Error(429, "rate-limit", "Wait before trying again."),
            })?;
    } else if login.password.is_some() {
        return Err(BAD);
    }
    account(&login.account).ok_or(BAD)
}

async fn logout(State(app): State<App>, headers: HeaderMap) -> Result<StatusCode> {
    let mut db = app.db.lock().map_err(|_| BUSY)?;
    if !db.sessions.remove(token(&headers)?) {
        return Err(LOGIN);
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn snapshot(
    State(app): State<App>,
    headers: HeaderMap,
    RawQuery(query): RawQuery,
) -> Result<Response> {
    let mut db = app.db.lock().map_err(|_| BUSY)?;
    // Conditional polls cannot keep an unattended workspace open, even
    // when another organizer publishes a change on every interval.
    let activity = if query.is_some() {
        Activity::Poll
    } else {
        Activity::Request
    };
    let user = db.account(&headers, activity)?;
    let state = &db.store.current;
    if let Some(query) = query {
        let after = query
            .strip_prefix("after=")
            .and_then(|s| s.parse::<u32>().ok())
            .ok_or(BAD)?;
        if after == state.cursor {
            return Ok(StatusCode::NO_CONTENT.into_response());
        }
    }
    Ok(Json(state.snapshot(user)).into_response())
}

// Read-only lookup for a possibly lost reply. False means no commit at
// this cursor. A request still in flight may commit later.
async fn receipt(
    State(app): State<App>,
    headers: HeaderMap,
    body: Body<Commit>,
) -> Result<Response> {
    let mut db = app.db.lock().map_err(|_| BUSY)?;
    let user = db.account(&headers, Activity::Request)?;
    let state = &db.store.current;
    let applied = state.applied(user, &body.map_err(|_| BAD)?.0)?;
    Ok(Json(json!({"applied":applied,"cursor":state.cursor})).into_response())
}

async fn commit(
    State(app): State<App>,
    headers: HeaderMap,
    body: Body<Commit>,
) -> Result<Response> {
    // Identity check, capacity check, durable write and publication share one
    // critical section. Keep fsync off the async executor.
    tokio::task::spawn_blocking(move || {
        let mut db = app.db.lock().map_err(|_| BUSY)?;
        let user = db.account(&headers, Activity::Request)?;
        let value = db.store.commit(user, body.map_err(|_| BAD)?.0)?;
        Ok(Json(value).into_response())
    })
    .await
    .map_err(|_| BUSY)?
}

fn asset_type(name: &str) -> Result<&'static str> {
    if !name
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b"._-/".contains(&b))
        || name
            .split('/')
            .any(|part| part.is_empty() || part.starts_with('.'))
    {
        return Err(MISSING);
    }
    Ok(match name.rsplit_once('.') {
        Some(("index", "html")) => "text/html; charset=utf-8",
        Some((_, "js" | "mjs")) => "text/javascript; charset=utf-8",
        Some((_, "css")) => "text/css; charset=utf-8",
        Some((_, "wasm")) => "application/wasm",
        _ => return Err(MISSING),
    })
}

fn asset(root: &Path, uri: &Uri) -> Result<(PathBuf, &'static str)> {
    let name = match uri.path() {
        "/" => "index.html",
        p => p.trim_start_matches('/'),
    };
    // Permit this single Apple association document without opening the
    // rest of .well-known or relaxing the file and link checks below.
    let content_type = if uri.path() == "/.well-known/apple-app-site-association" {
        "application/json"
    } else {
        asset_type(name)?
    };
    let path = root.join(name);
    let metadata = path.symlink_metadata().map_err(|_| MISSING)?;
    if !metadata.is_file()
        || metadata.nlink() != 1
        || path.canonicalize().ok().as_ref() != Some(&path)
    {
        return Err(MISSING);
    }
    Ok((path, content_type))
}

async fn file(State(app): State<App>, uri: Uri) -> Result<Response> {
    let (path, mime) = asset(&app.site, &uri)?;
    let bytes = fs::read(path).map_err(|_| MISSING)?;
    Ok(([(header::CONTENT_TYPE, mime)], bytes).into_response())
}

async fn guard(State(policy): State<Policy>, request: Request, next: Next) -> Response {
    let response = policy.run(request, next, LOCAL).await;
    #[cfg(feature = "server-ui")]
    let response = pages::headers(response);
    response
}

#[cfg(test)]
fn router(
    policy: Policy,
    site: PathBuf,
    store: Store,
    passwords: Option<auth::Passwords>,
) -> Router {
    router_with_views(
        policy,
        site,
        store,
        passwords,
        None,
        #[cfg(feature = "server-ui")]
        None,
    )
}

fn router_with_views(
    policy: Policy,
    site: PathBuf,
    store: Store,
    passwords: Option<auth::Passwords>,
    remembered: Option<auth::Remembered>,
    #[cfg(feature = "server-ui")] views: Option<pages::Settings>,
) -> Router {
    let remote = passwords.is_some();
    assert_eq!(policy.is_https(), remote);
    assert_eq!(store.is_protected(), remote);

    assert!(remote || remembered.is_none());
    let port = policy
        .origin()
        .parse::<Uri>()
        .unwrap()
        .port_u16()
        .unwrap_or(443);
    #[cfg(feature = "server-ui")]
    let remember_enabled = remembered.is_some();
    let app = Arc::new(StateData {
        session_cookie: format!("__Secure-jotwire-{port}"),
        site,
        #[cfg(feature = "server-ui")]
        server_views: views.is_some(),
        passwords: passwords.map(Arc::new),
        db: Mutex::new(Database {
            remembered,
            sessions: auth::Sessions::new(remote),
            #[cfg(feature = "server-ui")]
            pages: auth::Sessions::new(remote),
            #[cfg(feature = "server-ui")]
            notices: pages::Notices::default(),
            #[cfg(feature = "server-ui")]
            layouts: pages::Layouts::default(),
            store,
        }),
    });
    let api = Router::new()
        .route("/auth-mode", get(auth_mode))
        .route("/login", post(remembered::login))
        .route("/session/exchange", post(remembered::exchange))
        .route("/session/resume", post(remembered::resume))
        .route("/session/forget", post(remembered::forget))
        .route("/logout", post(logout))
        .route("/snapshot", get(snapshot))
        .route("/commit", post(commit))
        .route("/receipt", post(receipt));
    let api = if app
        .passwords
        .as_ref()
        .is_some_and(|passwords| passwords.paired_with("fieldday", remembered::PARTNER))
    {
        api.route("/app/login", post(remembered::app_login))
            .route("/app/resume", post(remembered::app_resume))
            .route("/app/forget", post(remembered::app_forget))
            .route("/app/partner", post(remembered::app_partner))
            .route("/app/activity", post(remembered::app_activity))
    } else {
        api
    };
    #[cfg(feature = "server-ui")]
    let api = if let Some(root) = views {
        api.merge(pages::routes(&policy, root, remember_enabled))
    } else {
        api
    };
    api.fallback(get(file))
        .layer(DefaultBodyLimit::max(8 * 1024))
        .layer(middleware::from_fn_with_state(policy, guard))
        .with_state(app)
}

#[tokio::main(worker_threads = 2)]
async fn main() -> std::result::Result<(), Box<dyn std::error::Error>> {
    let mut args = env::args().skip(1).peekable();
    if args.peek().is_some_and(|value| value == "provision") {
        let usage="Usage: fieldday-server provision --auth-file NEW_FILE (read a JSON account/password map from stdin)";
        args.next();
        if args.next().as_deref() != Some("--auth-file") {
            return Err(usage.into());
        }
        let path = PathBuf::from(args.next().ok_or(usage)?);
        if args.next().is_some() {
            return Err(usage.into());
        }
        auth::provision(&path, io::stdin().lock(), supported)?;
        return Ok(());
    }
    let mut session_file = None;
    let mut partner_dir = None;
    let (mut port, mut site, mut data) = (None, None, None);
    #[cfg(feature = "server-ui")]
    let (mut views, mut confirm_layouts) = (None, false);
    let (mut listen, mut origin, mut cert, mut key, mut credentials) =
        (None, None, None, None, None);
    let usage = "Usage: fieldday-server --site PUBLIC_DIRECTORY --data STATE_FILE [--port DEMO_PORT | --listen IP:PORT --origin https://HOST:PORT --tls-cert CERT --tls-key KEY --auth-file PRIVATE_FILE [--session-file PRIVATE_FILE] [--partner-dir PRIVATE_DIRECTORY]]";
    #[cfg(feature = "server-ui")]
    let usage = &*format!("{usage} [--views TEMPLATE_DIRECTORY [--confirm-layouts]]");
    while let Some(name) = args.next() {
        #[cfg(feature = "server-ui")]
        if name == "--confirm-layouts" && !confirm_layouts {
            confirm_layouts = true;
            continue;
        }
        let value = args.next().ok_or(usage)?;
        match name.as_str() {
            "--site" if site.is_none() => site = Some(PathBuf::from(value)),
            #[cfg(feature = "server-ui")]
            "--views" if views.is_none() => views = Some(PathBuf::from(value)),
            "--data" if data.is_none() => data = Some(PathBuf::from(value)),
            "--port" if port.is_none() => port = Some(value.parse::<u16>()?),
            "--listen" if listen.is_none() => listen = Some(value.parse::<SocketAddr>()?),
            "--origin" if origin.is_none() => origin = Some(value),
            "--tls-cert" if cert.is_none() => cert = Some(PathBuf::from(value)),
            "--tls-key" if key.is_none() => key = Some(PathBuf::from(value)),
            "--session-file" if session_file.is_none() => session_file = Some(PathBuf::from(value)),
            "--partner-dir" if partner_dir.is_none() => partner_dir = Some(PathBuf::from(value)),
            "--auth-file" if credentials.is_none() => credentials = Some(PathBuf::from(value)),
            _ => return Err(usage.into()),
        }
    }
    let site = site.ok_or(usage)?.canonicalize()?;
    if !site.join("index.html").is_file() {
        return Err("Build the Fieldday site first.".into());
    }
    #[cfg(feature = "server-ui")]
    let views = match views {
        Some(root) => {
            let mut settings = pages::directory(root, &site)?;
            settings.confirm_layouts = confirm_layouts;
            Some(settings)
        }
        None if confirm_layouts => return Err(usage.into()),
        None => None,
    };
    let data = env::current_dir()?.join(data.ok_or(usage)?);
    let parent = data.parent().ok_or(usage)?;
    fs::create_dir_all(parent)?;
    if parent.canonicalize()?.starts_with(&site) || data.is_symlink() {
        return Err("Choose a regular state file outside the public site.".into());
    }
    match (listen, origin, cert, key, credentials) {
        (None, None, None, None, None) if session_file.is_none() && partner_dir.is_none() => {
            let listener = tokio::net::TcpListener::bind(("127.0.0.1", port.unwrap_or(0))).await?;
            let policy = Policy::demo(listener.local_addr()?)?;
            let app = router_with_views(
                policy.clone(),
                site,
                Store::open(data)?,
                None,
                None,
                #[cfg(feature = "server-ui")]
                views,
            );
            println!("{}/", policy.origin());
            io::stdout().flush()?;
            axum::serve(listener, app).await?;
        }
        (Some(address), Some(origin), Some(cert), Some(key), Some(credentials))
            if port.is_none() =>
        {
            let policy = Policy::https(&origin, address.port())?;
            let mut passwords = auth::Passwords::load(&credentials, &site, supported)?;
            if let Some(dir) = partner_dir {
                passwords = passwords.with_partner(&dir, &site, "fieldday", remembered::PARTNER)?;
            }
            let tls = tls::load(&cert, &key, &site)?;
            let store = Store::protected(data)?;
            let remembered = session_file
                .map(|path| {
                    auth::Remembered::open(
                        &env::current_dir()?.join(path),
                        &site,
                        policy.origin(),
                        &store.current.event,
                        &passwords,
                    )
                })
                .transpose()?;
            let app = router_with_views(
                policy.clone(),
                site,
                store,
                Some(passwords),
                remembered,
                #[cfg(feature = "server-ui")]
                views,
            );
            let listener = tokio::net::TcpListener::bind(address).await?;
            println!("{}/", policy.origin());
            io::stdout().flush()?;
            tls::serve(listener, tls, app).await?;
        }
        _ => return Err(usage.into()),
    }
    Ok(())
}
