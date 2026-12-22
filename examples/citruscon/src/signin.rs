//! CitrusCon participants share Fieldday's password verifiers, but never
//! its device credentials, access tokens or staff permissions.
use super::*;
use auth::{DeviceRequest, NATIVE_SESSION};
use std::time::SystemTime;

#[cfg(test)]
mod tests;

pub(super) const EVENT: &str = "c17c17c17c17c17c17c17c17c17c17c17c17c17c17c17c17";
pub(super) const PARTNER: &str = "fieldday";

pub(super) struct Phones {
    pub access: auth::Sessions<&'static str>,
    pub remembered: Option<auth::Remembered>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Login {
    account: String,
    password: Option<String>,
}

fn guest_id(account: &str) -> Result<&'static str> {
    match account {
        "mira" => Ok("mira"),
        "rowan" => Ok("rowan"),
        _ => Err(EXPIRED),
    }
}

fn reply(account: &str, token: String, remote: bool, link: Option<(&str, u64)>) -> Value {
    let mut value =
        json!({"id":account,"organizer":false,"token":token,"event":EVENT,"serverViews":1});
    if remote {
        let mut lifetime = auth::LIFETIME.as_secs();
        if let Some((id, left)) = link {
            value["sessionId"] = json!(id);
            value["resumeSeconds"] = json!(left);
            lifetime = lifetime.min(left);
        }
        value["expiresInSeconds"] = json!(lifetime);
        value["idleSeconds"] = json!(auth::IDLE.as_secs().min(lifetime));
    }
    value
}

type Peer = Option<axum::Extension<axum::extract::ConnectInfo<SocketAddr>>>;
pub(super) async fn login(
    State(app): State<App>,
    peer: Peer,
    h: HeaderMap,
    Json(l): Json<Login>,
) -> Result<Json<Value>> {
    let account = guest_id(&l.account)?;
    let remember = h.contains_key("x-jotwire-session");
    if remember && (!auth::is_native_session(&h) || h.contains_key(header::AUTHORIZATION)) {
        return Err(BAD);
    }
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
    } else if l.password.is_some() || remember {
        return Err(BAD);
    }
    tokio::task::spawn_blocking(move || {
        let mut value = signed_in(&app, account, remember)?;
        if auth::requested_partner(&h, PARTNER) {
            if let Some(ticket) = app.passwords.as_ref().and_then(|passwords| {
                passwords.issue_partner(account, PARTNER, remember, SystemTime::now())
            }) {
                value["partnerTicket"] = json!(ticket);
            }
        }
        Ok(Json(value))
    })
    .await
    .map_err(|_| BUSY)?
}

fn signed_in(app: &App, account: &'static str, remember: bool) -> Result<Value> {
    let Phones { access, remembered } = &mut *app.phones.lock().map_err(|_| BUSY)?;
    if let (true, Some(store)) = (remember, remembered) {
        let grant = store
            .issue(account, NATIVE_SESSION, SystemTime::now())
            .map_err(|_| BUSY)?;
        let Some(token) = access.issue_linked(account, Instant::now(), &grant.id) else {
            let _ = store.revoke(&grant.id, &grant.token, NATIVE_SESSION);
            return Err(BUSY);
        };
        let mut value = reply(
            account,
            token,
            true,
            Some((&grant.id, auth::REMEMBER_SECONDS)),
        );
        value["resumeToken"] = json!(grant.token);
        return Ok(value);
    }
    let token = access.issue(account, Instant::now()).ok_or(BUSY)?;
    Ok(reply(account, token, app.passwords.is_some(), None))
}

pub(super) async fn exchange(
    State(app): State<App>,
    h: HeaderMap,
    Json(claim): Json<auth::PartnerRequest>,
) -> Result<Json<Value>> {
    if h.contains_key("x-jotwire-partner") {
        return Err(BAD);
    }
    let account = guest_id(&claim.account)?;
    tokio::task::spawn_blocking(move || {
        let passwords = app.passwords.as_ref().ok_or(EXPIRED)?;
        if !passwords.redeem_partner(account, proof(&h)?, claim.remember, SystemTime::now()) {
            return Err(EXPIRED);
        }
        signed_in(&app, account, claim.remember).map(Json)
    })
    .await
    .map_err(|_| BUSY)?
}

fn proof(h: &HeaderMap) -> Result<&str> {
    if !auth::is_native_session(h) {
        return Err(BAD);
    }
    auth::bearer(h).ok_or(EXPIRED)
}

pub(super) async fn resume(
    State(app): State<App>,
    h: HeaderMap,
    Json(request): Json<DeviceRequest>,
) -> Result<Json<Value>> {
    let Phones { access, remembered } = &mut *app.phones.lock().map_err(|_| BUSY)?;
    let now = SystemTime::now();
    let store = remembered.as_ref().ok_or(EXPIRED)?;
    let account = guest_id(
        request
            .verify(store, EVENT, proof(&h)?, NATIVE_SESSION, now)
            .ok_or(EXPIRED)?,
    )?;
    let id = &request.session_id;
    let left = store.remaining(id, now);
    let token = access
        .issue_linked_for(account, Instant::now(), id, left)
        .ok_or(BUSY)?;
    Ok(Json(reply(account, token, true, Some((id, left)))))
}

pub(super) async fn forget(
    State(app): State<App>,
    h: HeaderMap,
    Json(request): Json<DeviceRequest>,
) -> Result<StatusCode> {
    tokio::task::spawn_blocking(move || {
        let Phones { access, remembered } = &mut *app.phones.lock().map_err(|_| BUSY)?;
        let store = remembered.as_mut().ok_or(EXPIRED)?;
        let secret = proof(&h)?;
        request
            .verify(store, EVENT, secret, NATIVE_SESSION, SystemTime::now())
            .ok_or(EXPIRED)?;
        if !store
            .revoke(&request.session_id, secret, NATIVE_SESSION)
            .map_err(|_| BUSY)?
        {
            return Err(EXPIRED);
        }
        access.remove_linked(&request.session_id);
        Ok(StatusCode::NO_CONTENT)
    })
    .await
    .map_err(|_| BUSY)?
}
