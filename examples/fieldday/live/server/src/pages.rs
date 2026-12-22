//! One opt-in layout serves HTML and native apps. Browser forms have a
//! separate session. The native protocol uses only JotWire bearer auth.
use crate::{
    auth, authenticate, edition, festival::Command, random_id, Account, App, Commit, Database,
    Error, Login, Peer, Policy, Result, BAD, BUSY, LOCAL, LOGIN, MISSING,
};
use axum::{
    extract::{Path, RawForm, RawQuery, State},
    http::{header, HeaderMap, StatusCode},
    response::{Html, IntoResponse, Redirect, Response},
    routing::{get, post},
    Extension, Router,
};
use serde::Deserialize;
use serde_json::Value;
use std::{io, path::PathBuf, sync::Arc, time::Instant};
use tokio::sync::Semaphore;

mod native;
mod updates;
pub(super) use updates::Layouts;
use updates::{Choice, Pin};

#[cfg(test)]
mod tests;

#[derive(Clone, Copy)]
pub(super) struct Owner {
    user: Account,
    csrf: [u8; 48],
}

// Never trust a query string as proof that a booking or edit succeeded.
// Keep at most one pending redirect per session, capped at the session limit.
#[derive(Default)]
pub(super) struct Notices(std::collections::VecDeque<([u8; 48], String)>);

impl Notices {
    fn record(&mut self, owner: Owner, query: String) {
        self.0.retain(|(key, _)| key != &owner.csrf);
        self.0.push_front((owner.csrf, query));
        self.0.truncate(256);
    }

    fn consume(&mut self, owner: Owner, query: &str) -> bool {
        let index = self
            .0
            .iter()
            .position(|(key, expected)| key == &owner.csrf && expected == query);
        index.and_then(|index| self.0.remove(index)).is_some()
    }
}

pub(super) struct Settings {
    root: PathBuf,
    pub confirm_layouts: bool,
}

struct Views {
    catalog: edition::Catalog,
    confirm_layouts: bool,
    origin: String,
    secure: bool,
    cookie: String,
    slots: Arc<Semaphore>,
}

pub(super) fn directory(root: PathBuf, site: &std::path::Path) -> io::Result<Settings> {
    let root = root.canonicalize()?;
    if !root.is_dir() || root.starts_with(site) || site.starts_with(&root) {
        return Err(io::Error::other(
            "Choose a separate, non-public views directory.",
        ));
    }
    let active = edition::active(&root)
        .map_err(|_| io::Error::other("Choose an existing edition under the views directory."))?;
    for name in ["page.jot", "page.css"] {
        if !active.join(name).symlink_metadata()?.is_file() {
            return Err(io::Error::other(
                "Views require regular page.jot and page.css files.",
            ));
        }
    }
    Ok(Settings {
        root,
        confirm_layouts: false,
    })
}

pub(super) fn routes(policy: &Policy, settings: Settings) -> Router<App> {
    let secure = policy.is_https();
    let prefix = if secure { "__Secure-" } else { "" };
    // Browser cookies do not distinguish ports. Stagger names for concurrent
    // local demos and keep the cookie out of the JSON API's path.
    let port = policy
        .origin()
        .parse::<axum::http::Uri>()
        .ok()
        .and_then(|uri| uri.port_u16())
        .unwrap_or(443);
    let views = Views {
        catalog: edition::Catalog::new(settings.root),
        confirm_layouts: settings.confirm_layouts,
        origin: policy.origin().to_owned(),
        secure,
        cookie: format!("{prefix}fieldday-desk-{port}"),
        slots: Arc::new(Semaphore::new(4)),
    };
    Router::new()
        .route("/desk", get(show))
        .route("/desk/{op}", post(submit))
        .route("/view", get(native::show).post(native::submit))
        .layer(Extension(Arc::new(views)))
}

#[derive(Clone)]
struct Page;

/// Apply after the shared API guard. A no-referrer document can submit forms
/// with Origin: null. Keep the real same-origin header and reject null POSTs.
pub(super) fn headers(mut response: Response) -> Response {
    if response.extensions().get::<Page>().is_some() {
        let headers = response.headers_mut();
        headers.insert(header::REFERRER_POLICY, "same-origin".parse().unwrap());
        headers.insert(header::CONTENT_SECURITY_POLICY,
            "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; frame-ancestors 'none'; form-action 'self'; base-uri 'none'".parse().unwrap());
    }
    response
}

fn key(text: &str) -> bool {
    text.len() == 48 && text.bytes().all(|b| b.is_ascii_hexdigit())
}

impl Views {
    fn credential<'a>(&self, headers: &'a HeaderMap) -> Result<Option<&'a str>> {
        let mut found = None;
        for line in headers.get_all(header::COOKIE) {
            for pair in line.to_str().map_err(|_| BAD)?.split(';') {
                if let Some((name, value)) = pair.trim().split_once('=') {
                    if name == self.cookie && (!key(value) || found.replace(value).is_some()) {
                        return Err(BAD);
                    }
                }
            }
        }
        Ok(found)
    }

    fn redirect(&self, credential: Option<&str>) -> Result<Response> {
        let mut response = Redirect::to("/desk").into_response();
        let secure = if self.secure { "; Secure" } else { "" };
        let age = if credential.is_some() {
            auth::LIFETIME.as_secs()
        } else {
            0
        };
        let value = format!(
            "{}={}; Path=/desk; HttpOnly; SameSite=Strict; Max-Age={age}{secure}",
            self.cookie,
            credential.unwrap_or_default()
        );
        response
            .headers_mut()
            .insert(header::SET_COOKIE, value.parse().map_err(|_| BUSY)?);
        Ok(response)
    }
}

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
struct Selection {
    page: String,
    id: u32,
    filter: String,
    message: String,
}

impl Selection {
    fn valid_filter(&self) -> bool {
        matches!(
            self.filter.as_str(),
            "" | "All" | "Music" | "Workshop" | "Outdoors"
        )
    }

    fn path(&self) -> String {
        // URLs are made from authorized routes, IDs and fixed filter names.
        // Never echo a POST path, a success notice, a search term or a draft.
        let mut path = "/desk".to_owned();
        if self.page != "program" || self.id > 0 || !self.filter.is_empty() {
            path.push_str(&format!("?page={}", self.page));
            if self.id > 0 {
                path.push_str(&format!("&id={}", self.id));
            }
            if !self.filter.is_empty() {
                path.push_str(&format!("&filter={}", self.filter));
            }
        }
        path
    }

    fn parse(query: Option<&str>) -> Result<Self> {
        let mut selection: Self =
            serde_urlencoded::from_str(query.unwrap_or("")).map_err(|_| BAD)?;
        if !selection.valid_filter() {
            return Err(BAD);
        }
        if selection.page.is_empty() {
            selection.page = "program".into();
        }
        Ok(selection)
    }

    fn notice(&self) -> &'static str {
        match self.message.as_str() {
            "booked" => "Your reservation is confirmed.",
            "cancelled" => "Reservation cancelled.",
            "checked" => "Guest checked in.",
            "undone" => "Check-in undone.",
            "paused" => "Reservations paused.",
            "reopened" => "Reservations reopened.",
            "created" => "Session added to the program.",
            "updated" => "Session updated.",
            _ => "",
        }
    }

    fn allowed(&self, user: Account) -> bool {
        match self.page.as_str() {
            "program" => true,
            "tickets" => !user.organizer(),
            "reserve" => !user.organizer() && self.id > 0,
            "organizer" | "create" => user.organizer(),
            "edit" => user.organizer() && self.id > 0,
            _ => false,
        }
    }
}

struct Document {
    selection: Selection,
    board: Option<Value>,
    notice: &'static str,
    status: StatusCode,
}

enum Format {
    Html(Option<Owner>, Option<Pin>),
    Native(Option<Arc<edition::Layout>>),
}

impl Document {
    fn login() -> Self {
        Self {
            selection: Selection {
                page: "login".into(),
                ..Selection::default()
            },
            board: None,
            notice: "",
            status: StatusCode::OK,
        }
    }

    fn workspace(db: &Database, user: Account, selection: Selection) -> Self {
        let mut snapshot = db.store.current.snapshot(user);
        Self {
            notice: selection.notice(),
            selection,
            board: Some(snapshot["value"].take()),
            status: StatusCode::OK,
        }
    }

    fn error(mut self, error: Error) -> Self {
        self.status = StatusCode::from_u16(error.0).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
        self.notice = error.2;
        self
    }

    fn page(&self, layout: &Arc<edition::Layout>, secure: bool) -> Result<edition::Page> {
        layout.render(
            &self.selection.page,
            self.selection.id,
            &self.selection.filter,
            self.board.as_ref(),
            secure,
            self.notice,
        )
    }

    // Probe the actual destination with authorized data before offering a
    // different edition. Never retain the resulting HTML, IR or form tokens.
    fn preview(&self, layout: &Arc<edition::Layout>, secure: bool, html: bool) -> Result<()> {
        let page = self.page(layout, secure)?;
        if html {
            page.html("preview", None)?;
        }
        Ok(())
    }

    async fn render(self, views: Arc<Views>, format: Format) -> Result<Response> {
        let permit = views.slots.clone().try_acquire_owned().map_err(|_| BUSY)?;
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            let pin = match &format {
                Format::Native(layout) => layout.as_ref(),
                Format::Html(_, pin) => pin.as_ref().map(|pin| &pin.layout),
            };
            let html = matches!(format, Format::Html(..));
            let eligible = !html || (self.status.is_success() && self.selection.update_allowed());
            let (page, available) = if let Some(pin) = pin {
                let page = self.page(pin, views.secure)?;
                // A broken or incomplete deployment must not interrupt a
                // working session. Keep editing paths free of notices.
                let next = if eligible {
                    views
                        .catalog
                        .latest()
                        .ok()
                        .filter(|v| v.revision != pin.revision)
                        .filter(|v| self.preview(v, views.secure, html).is_ok())
                } else {
                    None
                };
                if let Some(layout) = &next {
                    views.catalog.remember(layout)?;
                }
                (page, next.map(|v| v.revision.clone()))
            } else {
                let layout = views.catalog.latest()?;
                let page = self.page(&layout, views.secure)?;
                views.catalog.remember(&layout)?;
                (page, None)
            };
            let Format::Html(owner, pin) = format else {
                let transient = self
                    .board
                    .as_ref()
                    .is_some_and(|b| b.get("search").is_some());
                return native::response(
                    page,
                    available.as_deref(),
                    self.selection,
                    !self.status.is_success(),
                    transient,
                );
            };
            let csrf = owner.as_ref().map_or("", |owner| {
                std::str::from_utf8(&owner.csrf).expect("hex CSRF value")
            });
            let update =
                pin.as_ref()
                    .zip(available.as_deref())
                    .map(|(pin, target)| edition::Update {
                        target,
                        dismissed: pin.dismissed.as_deref() == Some(target),
                        page: &self.selection.page,
                        filter: &self.selection.filter,
                    });
            let mut response = (self.status, Html(page.html(csrf, update)?)).into_response();
            response.extensions_mut().insert(Page);
            Ok(response)
        })
        .await
        .map_err(|_| BUSY)?
    }
}

async fn show(
    State(app): State<App>,
    Extension(views): Extension<Arc<Views>>,
    headers: HeaderMap,
    RawQuery(query): RawQuery,
) -> Result<Response> {
    let mut selection = Selection::parse(query.as_deref())?;
    let credential = views.credential(&headers)?;
    let (document, format) = {
        let mut db = app.db.lock().map_err(|_| BUSY)?;
        match credential.and_then(|token| {
            db.pages
                .account(token, Instant::now(), auth::Activity::Request)
        }) {
            None => (Document::login(), Format::Html(None, None)),
            Some(owner) if selection.allowed(owner.user) => {
                if !selection.message.is_empty()
                    && !db.notices.consume(owner, query.as_deref().unwrap_or(""))
                {
                    selection.message.clear();
                }
                let pin = db.layouts.get(owner, views.confirm_layouts)?;
                (
                    Document::workspace(&db, owner.user, selection),
                    Format::Html(Some(owner), pin),
                )
            }
            _ => return Err(MISSING),
        }
    };
    document.render(views, format).await
}

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
struct Fields {
    search: String,
    account: String,
    password: Option<String>,
    csrf: String,
    request: String,
    id: u32,
    version: u32,
    name: String,
    email: String,
    title: String,
    place: String,
    detail: String,
    time: String,
    category: String,
    seats: u32,
}

async fn sign_in(
    app: App,
    views: Arc<Views>,
    previous: Option<&str>,
    peer: Peer,
    fields: Fields,
) -> Result<Response> {
    let credentials = Login {
        account: fields.account.trim().to_ascii_lowercase(),
        password: fields.password,
    };
    let user = match authenticate(&app, peer, credentials).await {
        Ok(user) => user,
        Err(mut error) => {
            if error.0 == 401 {
                error.2 = "Check your account and password and try again.";
            }
            return Document::login()
                .error(error)
                .render(views, Format::Html(None, None))
                .await;
        }
    };
    let layout = if views.confirm_layouts {
        let program = {
            let db = app.db.lock().map_err(|_| BUSY)?;
            Document::workspace(&db, user, Selection::parse(None)?)
        };
        Some(views.checked_layout(program).await?)
    } else {
        None
    };
    let csrf = random_id()
        .map_err(|_| BUSY)?
        .into_bytes()
        .try_into()
        .map_err(|_| BUSY)?;
    let mut db = app.db.lock().map_err(|_| BUSY)?;
    if let Some(previous) = previous {
        if let Some(owner) = db
            .pages
            .account(previous, Instant::now(), auth::Activity::Poll)
        {
            db.layouts.remove(owner);
        }
        db.pages.remove(previous);
    }
    let token = db
        .pages
        .issue(Owner { user, csrf }, Instant::now())
        .ok_or(BUSY)?;
    if let Some(layout) = layout {
        db.layouts.insert(csrf, layout);
    }
    views.redirect(Some(&token))
}

enum Outcome {
    Saved(Selection),
    Display(Document),
}

fn save(db: &mut Database, user: Account, op: &str, fields: Fields) -> Result<Outcome> {
    // A search can contain a guest's email. Keep it out of URLs and receipts.
    if op == "find" {
        if !user.organizer() {
            return Err(LOCAL);
        }
        if fields.id == 0 || fields.search.chars().count() > 200 {
            return Err(BAD);
        }
        let selection = Selection {
            page: "organizer".into(),
            id: fields.id,
            ..Selection::default()
        };
        let mut document = Document::workspace(db, user, selection);
        document.board.as_mut().ok_or(BUSY)?["search"] = Value::String(fields.search);
        return Ok(Outcome::Display(document));
    }
    if !key(&fields.request) {
        return Err(BAD);
    }
    let id = fields.id;
    let mut cmd = Command {
        kind: op.to_owned(),
        id,
        version: fields.version,
        ..Command::default()
    };
    let (page, destination, message) = match op {
        "book" => {
            cmd.name = fields.name;
            cmd.email = fields.email;
            ("reserve", "tickets", "booked")
        }
        "cancel" => ("tickets", "tickets", "cancelled"),
        "checkin" => ("organizer", "organizer", "checked"),
        "undo" => ("organizer", "organizer", "undone"),
        "open" => ("organizer", "organizer", "reopened"),
        "pause" => ("organizer", "organizer", "paused"),
        "edit" | "create" => {
            cmd.title = fields.title;
            cmd.place = fields.place;
            cmd.detail = fields.detail.replace("\r\n", "\n");
            cmd.time = fields.time;
            cmd.category = fields.category;
            cmd.seats = fields.seats;
            (
                op,
                "organizer",
                if op == "create" { "created" } else { "updated" },
            )
        }
        _ => return Err(MISSING),
    };
    let selected = match op {
        "checkin" | "undo" => db.store.current.snapshot(user)["value"]["tickets"]
            .as_array()
            .and_then(|items| items.iter().find(|t| t["id"] == id))
            .and_then(|ticket| ticket["session"].as_u64())
            .unwrap_or_default() as u32,
        "cancel" => 0,
        _ => id,
    };
    let selection = Selection {
        page: page.to_owned(),
        id: selected,
        ..Selection::default()
    };
    if !selection.allowed(user) {
        return Err(Error(
            403,
            "forbidden",
            "This account cannot perform that action.",
        ));
    }
    let submitted = if matches!(op, "book" | "create" | "edit") {
        Some(serde_json::to_value(&cmd).map_err(|_| BUSY)?)
    } else {
        None
    };
    let commit = Commit {
        request: format!("desk/{}", fields.request),
        command: cmd,
    };
    let previous = db.store.current.cursor;
    match db.store.commit(user, commit) {
        Ok(snapshot) => {
            // The id on a tickets URL opens a cancellation confirmation.
            // It must come from an explicit link, never from a session ID.
            let selected = if destination == "tickets" {
                0
            } else if op == "create" && previous != db.store.current.cursor {
                // Only a new create appends an event. A replay doesn't.
                snapshot["value"]["events"]
                    .as_array()
                    .and_then(|events| events.last())
                    .and_then(|row| row["id"].as_u64())
                    .unwrap_or_default() as u32
            } else {
                selected
            };
            Ok(Outcome::Saved(Selection {
                page: destination.into(),
                id: selected,
                message: message.into(),
                ..Selection::default()
            }))
        }
        Err(error) => {
            let mut document = Document::workspace(db, user, selection).error(error);
            if let (Some(board), Some(submitted)) = (&mut document.board, submitted) {
                board["submitted"] = submitted;
            }
            Ok(Outcome::Display(document))
        }
    }
}

async fn submit(
    State(app): State<App>,
    Extension(views): Extension<Arc<Views>>,
    Path(op): Path<String>,
    peer: Peer,
    headers: HeaderMap,
    RawQuery(query): RawQuery,
    body: std::result::Result<RawForm, axum::extract::rejection::RawFormRejection>,
) -> Result<Response> {
    enum BrowserAction {
        Redirect(String),
        Display(Document, Owner, Option<Pin>),
        Logout,
    }
    if query.is_some()
        || headers
            .get(header::ORIGIN)
            .is_none_or(|value| value != views.origin.as_str())
    {
        return Err(LOCAL);
    }
    let body = body.map_err(|_| BAD)?.0;
    let credential = views.credential(&headers)?;
    if op == "layout" && views.confirm_layouts {
        let choice: Choice = serde_urlencoded::from_bytes(&body).map_err(|_| BAD)?;
        return choice.submit(app, views, credential.ok_or(LOGIN)?).await;
    }
    let fields: Fields = serde_urlencoded::from_bytes(&body).map_err(|_| BAD)?;
    if op == "login" {
        return sign_in(app, views, credential, peer, fields).await;
    }
    if fields.password.is_some() || !fields.account.is_empty() {
        return Err(BAD);
    }
    let token = credential.ok_or(LOGIN)?.to_owned();
    // Session and CSRF validation, authorization, version check, idempotency
    // and durable commit are one transaction. Render the response off-lock.
    let confirm_layouts = views.confirm_layouts;
    let action = tokio::task::spawn_blocking(move || {
        let mut db = app.db.lock().map_err(|_| BUSY)?;
        let owner = db
            .pages
            .account(&token, Instant::now(), auth::Activity::Request)
            .ok_or(LOGIN)?;
        if owner.csrf != fields.csrf.as_bytes() {
            return Err(LOCAL);
        }
        if op == "logout" {
            db.layouts.remove(owner);
            db.pages.remove(&token);
            return Ok(BrowserAction::Logout);
        }
        let pin = db.layouts.get(owner, confirm_layouts)?;
        match save(&mut db, owner.user, &op, fields)? {
            Outcome::Display(document) => Ok(BrowserAction::Display(document, owner, pin)),
            Outcome::Saved(s) => {
                let query = format!("page={}&id={}&message={}", s.page, s.id, s.message);
                let url = format!("/desk?{query}");
                db.notices.record(owner, query);
                Ok(BrowserAction::Redirect(url))
            }
        }
    })
    .await
    .map_err(|_| BUSY)?;
    match action {
        Err(Error(401, _, _)) => {
            Document::login()
                .error(LOGIN)
                .render(views, Format::Html(None, None))
                .await
        }
        Err(error) => Err(error),
        Ok(BrowserAction::Display(document, owner, pin)) => {
            document.render(views, Format::Html(Some(owner), pin)).await
        }
        Ok(BrowserAction::Logout) => views.redirect(None),
        Ok(BrowserAction::Redirect(url)) => Ok(Redirect::to(&url).into_response()),
    }
}
