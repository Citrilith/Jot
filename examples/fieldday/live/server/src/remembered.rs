//! Exchange a device credential for a short-lived JotWire access token.
//! The browser holds its secret only in the transport, never in a JSON reply.
use super::*;
use std::time::SystemTime;

mod application;
pub(super) use application::{app_activity, app_forget, app_login, app_partner, app_resume};

const HEADER: &str = "x-jotwire-session";
const BROWSER: &str = "browser-v1";
const APPLICATION: &str = "app-v1";
pub(super) const PARTNER: &str = "citruscon";
use auth::{DeviceRequest as Device, NATIVE_SESSION as NATIVE};

fn kind(headers: &HeaderMap) -> Result<&'static str> {
    if headers.get_all(HEADER).iter().count() != 1 {
        return Err(BAD);
    }
    // The origin guard already requires any supplied Origin to match exactly.
    match headers[HEADER].to_str().map_err(|_| BAD)? {
        BROWSER if !headers.contains_key(header::ORIGIN) => Err(LOCAL),
        BROWSER if !headers.contains_key(header::AUTHORIZATION) => Ok(BROWSER),
        NATIVE if auth::is_native_session(headers) => Ok(NATIVE),
        _ => Err(BAD),
    }
}

fn cookie(app: &App, response: &mut Response, value: &str, seconds: u64) {
    let raw = format!(
        "{}={value}; Path=/session; Max-Age={seconds}; HttpOnly; Secure; SameSite=Strict",
        app.session_cookie
    );
    response
        .headers_mut()
        .insert(header::SET_COOKIE, raw.parse().unwrap());
}

fn browser_secret<'a>(app: &App, headers: &'a HeaderMap) -> Result<&'a str> {
    let mut secret = None;
    for line in headers.get_all(header::COOKIE) {
        for pair in line.to_str().map_err(|_| LOGIN)?.split(';') {
            if let Some((name, value)) = pair.trim().split_once('=') {
                if name == app.session_cookie && secret.replace(value).is_some() {
                    return Err(LOGIN);
                }
            }
        }
    }
    secret.ok_or(LOGIN)
}

fn access(
    app: &App,
    db: &mut Database,
    owner: Principal,
    grant: Option<(&str, u64)>,
) -> Result<serde_json::Value> {
    let now = Instant::now();
    let token = match grant {
        Some((id, left)) => db.sessions.issue_linked_for(owner, now, id, left),
        None => db.sessions.issue(owner, now),
    }
    .ok_or(BUSY)?;
    let user = owner.account();
    let mut reply = json!({
        "id": user, "name": user.name(), "organizer": user.organizer(),
        "token": token, "event": db.store.current.event,
    });
    if matches!(owner, Principal::Application(_)) {
        reply["appLogin"] = json!(1);
    }
    if let Some((id, seconds)) = grant {
        reply["sessionId"] = json!(id);
        reply["resumeSeconds"] = json!(seconds);
    }
    if app.passwords.is_some() {
        let limit = grant.map_or(auth::LIFETIME.as_secs(), |(_, left)| {
            left.min(auth::LIFETIME.as_secs())
        });
        reply["expiresInSeconds"] = json!(limit);
        reply["idleSeconds"] = json!(auth::IDLE.as_secs().min(limit));
    }
    #[cfg(feature = "server-ui")]
    if app.server_views {
        reply["serverViews"] = json!(1);
        reply["viewReceipts"] = json!({
            "version": 1,
            "actions": ["book", "cancel", "create", "edit", "pause", "open", "checkin", "undo"]
        });
    }
    Ok(reply)
}

pub(super) async fn login(
    State(app): State<App>,
    peer: Peer,
    headers: HeaderMap,
    body: Body<Login>,
) -> Result<Response> {
    let request = headers
        .contains_key(HEADER)
        .then(|| kind(&headers))
        .transpose()?;
    if request.is_some() && headers.contains_key(header::AUTHORIZATION) {
        return Err(BAD);
    }
    let login = body.map_err(|_| BAD)?.0;
    let name = login.account.clone();
    let user = authenticate(&app, peer, login).await?;
    let partner = matches!(user, Account::Mira | Account::Rowan)
        && auth::requested_partner(&headers, PARTNER);
    tokio::task::spawn_blocking(move || {
        signed_in(&app, Principal::Event(user), &name, request, partner)
    })
    .await
    .map_err(|_| BUSY)?
}

pub(super) async fn exchange(
    State(app): State<App>,
    headers: HeaderMap,
    body: Body<auth::PartnerRequest>,
) -> Result<Response> {
    if !auth::is_native_session(&headers) || headers.contains_key("x-jotwire-partner") {
        return Err(BAD);
    }
    let claim = body.map_err(|_| BAD)?.0;
    let user = account(&claim.account)
        .filter(|user| matches!(user, Account::Mira | Account::Rowan))
        .ok_or(LOGIN)?;
    tokio::task::spawn_blocking(move || {
        let passwords = app.passwords.as_ref().ok_or(LOGIN)?;
        if !passwords.redeem_partner(
            &claim.account,
            token(&headers)?,
            claim.remember,
            SystemTime::now(),
        ) {
            return Err(LOGIN);
        }
        signed_in(
            &app,
            Principal::Event(user),
            &claim.account,
            claim.remember.then_some(NATIVE),
            false,
        )
    })
    .await
    .map_err(|_| BUSY)?
}

fn signed_in(
    app: &App,
    owner: Principal,
    name: &str,
    request: Option<&str>,
    partner: bool,
) -> Result<Response> {
    let mut db = app.db.lock().map_err(|_| BUSY)?;
    let (mut reply, browser) = if let (Some(kind), Some(store)) = (request, db.remembered.as_mut())
    {
        let grant = store
            .issue(name, kind, SystemTime::now())
            .map_err(|_| BUSY)?;
        let mut reply = match access(
            app,
            &mut db,
            owner,
            Some((&grant.id, auth::REMEMBER_SECONDS)),
        ) {
            Ok(reply) => reply,
            Err(error) => {
                let _ = db
                    .remembered
                    .as_mut()
                    .unwrap()
                    .revoke(&grant.id, &grant.token, kind);
                return Err(error);
            }
        };
        if matches!(kind, NATIVE | APPLICATION) {
            reply["resumeToken"] = json!(grant.token);
            (reply, None)
        } else {
            (reply, Some(grant.token))
        }
    } else {
        (access(app, &mut db, owner, None)?, None)
    };
    drop(db);
    // Partner availability must never prevent the original login.
    if partner {
        if let Some(ticket) = app.passwords.as_ref().and_then(|passwords| {
            passwords.issue_partner(name, PARTNER, request == Some(NATIVE), SystemTime::now())
        }) {
            reply["partnerTicket"] = json!(ticket);
        }
    }
    let mut response = Json(reply).into_response();
    if let Some(secret) = browser {
        cookie(app, &mut response, &secret, auth::REMEMBER_SECONDS);
    }
    Ok(response)
}

fn verify<'a>(
    device: &Device,
    app: &App,
    db: &Database,
    headers: &'a HeaderMap,
    kind: &'static str,
    now: SystemTime,
) -> Result<(Principal, &'a str)> {
    let secret = if matches!(kind, NATIVE | APPLICATION) {
        token(headers)?
    } else {
        browser_secret(app, headers)?
    };
    let id = device
        .verify(
            db.remembered.as_ref().ok_or(LOGIN)?,
            &db.store.current.event,
            secret,
            kind,
            now,
        )
        .ok_or(LOGIN)?;
    let user = account(id).ok_or(LOGIN)?;
    let owner = if kind == APPLICATION {
        Principal::Application(user)
    } else {
        Principal::Event(user)
    };
    Ok((owner, secret))
}

pub(super) async fn resume(
    State(app): State<App>,
    headers: HeaderMap,
    body: Body<Device>,
) -> Result<Response> {
    resume_device(&app, &headers, body.map_err(|_| BAD)?.0, kind(&headers)?)
}

fn resume_device(
    app: &App,
    headers: &HeaderMap,
    device: Device,
    kind: &'static str,
) -> Result<Response> {
    let mut db = app.db.lock().map_err(|_| BUSY)?;
    let now = SystemTime::now();
    let (owner, _) = verify(&device, app, &db, headers, kind, now)?;
    let left = db
        .remembered
        .as_ref()
        .ok_or(LOGIN)?
        .remaining(&device.session_id, now);
    if left == 0 {
        return Err(LOGIN);
    }
    Ok(Json(access(
        app,
        &mut db,
        owner,
        Some((&device.session_id, left)),
    )?)
    .into_response())
}

pub(super) async fn forget(
    State(app): State<App>,
    headers: HeaderMap,
    body: Body<Device>,
) -> Result<Response> {
    let device = body.map_err(|_| BAD)?.0;
    let transport = kind(&headers)?;
    forget_device(app, headers, device, transport).await
}

async fn forget_device(
    app: App,
    headers: HeaderMap,
    device: Device,
    kind: &'static str,
) -> Result<Response> {
    tokio::task::spawn_blocking(move || {
        let mut db = app.db.lock().map_err(|_| BUSY)?;
        let (_, secret) = verify(&device, &app, &db, &headers, kind, SystemTime::now())?;
        if !db
            .remembered
            .as_mut()
            .ok_or(LOGIN)?
            .revoke(&device.session_id, secret, kind)
            .map_err(|_| BUSY)?
        {
            return Err(LOGIN);
        }
        db.sessions.remove_linked(&device.session_id);
        let mut response = StatusCode::NO_CONTENT.into_response();
        if kind == BROWSER {
            cookie(&app, &mut response, "", 0);
        }
        Ok(response)
    })
    .await
    .map_err(|_| BUSY)?
}
