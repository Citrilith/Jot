//! Loopback-only playground for the Fieldday sample accounts.
//! Selecting a demo identity is deliberately public. Never expose this as a
//! production login service. Sessions and credentials stay out of the board.
mod festival;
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
use serde::Deserialize;
use serde_json::json;
use std::{
    collections::HashMap,
    env,
    fs::{self, File},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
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
const LOGIN: Error = Error(401, "session", "Choose a demo account to reconnect.");
const BAD: Error = Error(
    400,
    "invalid",
    "The request does not match the Fieldday contract.",
);
const LOCAL: Error = Error(403, "origin", "Use the local Fieldday address.");
const MISSING: Error = Error(404, "missing", "Page not found.");
const BUSY: Error = Error(503, "unavailable", "The demo server is unavailable.");

fn random_id() -> io::Result<String> {
    let mut bytes = [0u8; 24];
    File::open("/dev/urandom")?.read_exact(&mut bytes)?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

struct StateData {
    site: PathBuf,
    host: String,
    db: Mutex<Database>,
}
struct Database {
    sessions: HashMap<String, (Account, Instant)>,
    store: Store,
}
type App = Arc<StateData>;
impl Database {
    fn account(&self, headers: &HeaderMap) -> Result<Account> {
        let (user, expiry) = self.sessions.get(token(headers)?).ok_or(LOGIN)?;
        if Instant::now() >= *expiry {
            return Err(LOGIN);
        }
        Ok(*user)
    }
}

fn token(headers: &HeaderMap) -> Result<&str> {
    headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .ok_or(LOGIN)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Login {
    account: Account,
}

type Body<T> = std::result::Result<Json<T>, JsonRejection>;

async fn login(State(app): State<App>, body: Body<Login>) -> Result<Response> {
    let account = body.map_err(|_| BAD)?.0.account;
    let mut db = app.db.lock().map_err(|_| BUSY)?;
    let now = Instant::now();
    db.sessions.retain(|_, (_, expiration)| *expiration > now);
    if db.sessions.len() >= 256 {
        return Err(BUSY);
    }
    let token = random_id().map_err(|_| BUSY)?;
    db.sessions.insert(
        token.clone(),
        (account, now + Duration::from_secs(12 * 3600)),
    );
    Ok(Json(json!({
        "id": account,
        "name": account.name(),
        "organizer": account.organizer(),
        "token": token,
        "event": db.store.current.event,
    }))
    .into_response())
}

async fn logout(State(app): State<App>, headers: HeaderMap) -> Result<StatusCode> {
    let mut db = app.db.lock().map_err(|_| BUSY)?;
    db.sessions.remove(token(&headers)?).ok_or(LOGIN)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn snapshot(
    State(app): State<App>,
    headers: HeaderMap,
    RawQuery(query): RawQuery,
) -> Result<Response> {
    let db = app.db.lock().map_err(|_| BUSY)?;
    let user = db.account(&headers)?;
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
    let db = app.db.lock().map_err(|_| BUSY)?;
    let user = db.account(&headers)?;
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
        let user = db.account(&headers)?;
        let value = db.store.commit(user, body.map_err(|_| BAD)?.0)?;
        Ok(Json(value).into_response())
    })
    .await
    .map_err(|_| BUSY)?
}

fn asset(root: &Path, uri: &Uri) -> Result<(PathBuf, &'static str)> {
    let name = match uri.path() {
        "/" => "index.html",
        p => p.trim_start_matches('/'),
    };
    if !name
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b"._-/".contains(&b))
        || name
            .split('/')
            .any(|part| part.is_empty() || part.starts_with('.'))
    {
        return Err(MISSING);
    }
    let content_type = match name.rsplit_once('.') {
        Some(("index", "html")) => "text/html; charset=utf-8",
        Some((_, "js" | "mjs")) => "text/javascript; charset=utf-8",
        Some((_, "css")) => "text/css; charset=utf-8",
        Some((_, "wasm")) => "application/wasm",
        _ => return Err(MISSING),
    };
    let path = root.join(name);
    if path.canonicalize().ok().as_ref() != Some(&path) || !path.is_file() {
        return Err(MISSING);
    }
    Ok((path, content_type))
}

async fn file(State(app): State<App>, uri: Uri) -> Result<Response> {
    let (path, mime) = asset(&app.site, &uri)?;
    let bytes = fs::read(path).map_err(|_| MISSING)?;
    Ok(([(header::CONTENT_TYPE, mime)], bytes).into_response())
}

async fn guard(State(app): State<App>, request: Request, next: Next) -> Response {
    let headers = request.headers();
    // A link from another page may navigate to the public welcome screen.
    // Do not grant that exception to fetches, APIs, assets, frames or POSTs.
    let welcome = request.method() == "GET"
        && request.uri().path() == "/"
        && headers
            .get("sec-fetch-mode")
            .is_some_and(|v| v == "navigate")
        && headers
            .get("sec-fetch-dest")
            .is_some_and(|v| v == "document");
    let local = headers.get_all(header::HOST).iter().count() == 1
        && headers
            .get(header::HOST)
            .is_some_and(|v| v == app.host.as_str())
        && headers
            .get_all(header::ORIGIN)
            .iter()
            .all(|v| v == format!("http://{}", app.host).as_str())
        && (welcome
            || !headers
                .get("sec-fetch-site")
                .is_some_and(|v| v == "cross-site"));
    let mut response = if local {
        next.run(request).await
    } else {
        LOCAL.into_response()
    };
    let headers = response.headers_mut();
    headers.insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, "nosniff".parse().unwrap());
    headers.insert(header::X_FRAME_OPTIONS, "DENY".parse().unwrap());
    response
}

fn routes(host: String, site: PathBuf, store: Store) -> Router {
    let app = Arc::new(StateData {
        site,
        host,
        db: Mutex::new(Database {
            sessions: HashMap::new(),
            store,
        }),
    });
    Router::new()
        .route("/login", post(login))
        .route("/logout", post(logout))
        .route("/snapshot", get(snapshot))
        .route("/commit", post(commit))
        .route("/receipt", post(receipt))
        .fallback(get(file))
        .layer(DefaultBodyLimit::max(8 * 1024))
        .layer(middleware::from_fn_with_state(app.clone(), guard))
        .with_state(app)
}

#[tokio::main(worker_threads = 2)]
async fn main() -> std::result::Result<(), Box<dyn std::error::Error>> {
    let mut args = env::args().skip(1);
    let (mut port, mut site, mut data) = (0u16, None, None);
    let usage = "Usage: fieldday-server --site PUBLIC_DIRECTORY --data STATE_FILE [--port PORT]";
    while let Some(name) = args.next() {
        let value = args.next().ok_or(usage)?;
        match name.as_str() {
            "--site" => site = Some(PathBuf::from(value)),
            "--data" => data = Some(PathBuf::from(value)),
            "--port" => port = value.parse()?,
            _ => return Err(usage.into()),
        }
    }
    let site = site.ok_or(usage)?.canonicalize()?;
    if !site.join("index.html").is_file() {
        return Err("Build the Fieldday site first.".into());
    }
    let data = env::current_dir()?.join(data.ok_or(usage)?);
    let parent = data.parent().ok_or(usage)?;
    fs::create_dir_all(parent)?;
    if parent.canonicalize()?.starts_with(&site) || data.is_symlink() {
        return Err("Choose a regular state file outside the public site.".into());
    }
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port)).await?;
    let host = listener.local_addr()?.to_string();
    let app = routes(host.clone(), site, Store::open(data)?);
    println!("http://{host}/");
    io::stdout().flush()?;
    axum::serve(listener, app).await?;
    Ok(())
}
