//! A paired app has a single issuer. Even though its host uses the existing
//! native transport, an event-only grant can never become an app grant.
use super::*;

fn native(headers: &HeaderMap) -> Result<()> {
    if !auth::is_native_session(headers) || headers.contains_key("x-jotwire-partner") {
        return Err(BAD);
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct AppLogin {
    account: String,
    password: String,
    remember: bool,
}

pub(crate) async fn app_login(
    State(app): State<App>,
    peer: Peer,
    headers: HeaderMap,
    body: Body<AppLogin>,
) -> Result<Response> {
    native(&headers)?;
    if headers.contains_key(header::AUTHORIZATION) || app.passwords.is_none() {
        return Err(BAD);
    }
    let request = body.map_err(|_| BAD)?.0;
    let login = Login {
        account: request.account.clone(),
        password: Some(request.password),
    };
    let user = authenticate(&app, peer, login).await?;
    tokio::task::spawn_blocking(move || {
        signed_in(
            &app,
            Principal::Application(user),
            &request.account,
            request.remember.then_some(APPLICATION),
            false,
        )
    })
    .await
    .map_err(|_| BUSY)?
}

pub(crate) async fn app_resume(
    State(app): State<App>,
    headers: HeaderMap,
    body: Body<Device>,
) -> Result<Response> {
    native(&headers)?;
    resume_device(&app, &headers, body.map_err(|_| BAD)?.0, APPLICATION)
}

pub(crate) async fn app_forget(
    State(app): State<App>,
    headers: HeaderMap,
    body: Body<Device>,
) -> Result<Response> {
    native(&headers)?;
    forget_device(app, headers, body.map_err(|_| BAD)?.0, APPLICATION).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Destination {
    account: String,
    partner: String,
}

impl Destination {
    fn authorize(
        &self,
        sessions: &mut auth::Sessions<Principal>,
        bearer: &str,
        now: Instant,
        activity: Activity,
    ) -> Result<()> {
        if self.partner != PARTNER {
            return Err(BAD);
        }
        // Inspect without renewing first. Hold the same lock across the
        // identity check and update, using a single timestamp for both.
        let Some(Principal::Application(user @ (Account::Mira | Account::Rowan))) =
            sessions.account(bearer, now, Activity::Poll)
        else {
            return Err(LOGIN);
        };
        if account(&self.account) != Some(user) {
            return Err(LOGIN);
        }
        if matches!(activity, Activity::Request) {
            sessions
                .account(bearer, now, Activity::Request)
                .ok_or(LOGIN)?;
        }
        Ok(())
    }
}

pub(crate) async fn app_activity(
    State(app): State<App>,
    headers: HeaderMap,
    body: Body<Destination>,
) -> Result<StatusCode> {
    native(&headers)?;
    let request = body.map_err(|_| BAD)?.0;
    let mut db = app.db.lock().map_err(|_| BUSY)?;
    request.authorize(
        &mut db.sessions,
        token(&headers)?,
        Instant::now(),
        Activity::Request,
    )?;
    Ok(StatusCode::NO_CONTENT)
}

pub(crate) async fn app_partner(
    State(app): State<App>,
    headers: HeaderMap,
    body: Body<Destination>,
) -> Result<Json<serde_json::Value>> {
    native(&headers)?;
    let request = body.map_err(|_| BAD)?.0;
    tokio::task::spawn_blocking(move || {
        let check = || -> Result<()> {
            let mut db = app.db.lock().map_err(|_| BUSY)?;
            // Entering a workspace can also be an automatic retry. It does
            // not count as user activity on the primary service.
            request.authorize(
                &mut db.sessions,
                token(&headers)?,
                Instant::now(),
                Activity::Poll,
            )
        };
        check()?;
        // Never hold the event lock over shared-directory operations. Check
        // again before replying in case logout won the race.
        let ticket = app
            .passwords
            .as_ref()
            .ok_or(LOGIN)?
            .issue_partner(&request.account, PARTNER, false, SystemTime::now())
            .ok_or(BUSY)?;
        check()?;
        Ok(Json(json!({"partnerTicket": ticket})))
    })
    .await
    .map_err(|_| BUSY)?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_explicit_matching_guest_activity_renews_idle_never_absolute_lifetime() {
        let mut sessions = auth::Sessions::new(true);
        let start = Instant::now();
        let mid = start + auth::IDLE / 2;
        let request = Destination {
            account: "mira".into(),
            partner: PARTNER.into(),
        };
        let guest = Principal::Application(Account::Mira);
        for (owner, activity, allowed) in [
            (guest, Activity::Poll, true),
            (Principal::Event(Account::Mira), Activity::Request, false),
            (
                Principal::Application(Account::Rowan),
                Activity::Request,
                false,
            ),
            (
                Principal::Application(Account::Desk),
                Activity::Request,
                false,
            ),
        ] {
            let token = sessions.issue(owner, start).unwrap();
            assert_eq!(
                request
                    .authorize(&mut sessions, &token, mid, activity)
                    .is_ok(),
                allowed
            );
            assert!(sessions
                .account(&token, start + auth::IDLE, Activity::Poll)
                .is_none());
        }
        let token = sessions.issue(guest, start).unwrap();
        let wrong = Destination {
            account: "mira".into(),
            partner: "other".into(),
        };
        assert!(wrong
            .authorize(&mut sessions, &token, mid, Activity::Request)
            .is_err());
        assert!(request
            .authorize(&mut sessions, &token, start + auth::IDLE, Activity::Request)
            .is_err());

        let active = sessions.issue(guest, start).unwrap();
        let mut now = mid;
        while now < start + auth::LIFETIME {
            request
                .authorize(&mut sessions, &active, now, Activity::Request)
                .unwrap();
            now += auth::IDLE / 2;
        }
        assert!(request
            .authorize(
                &mut sessions,
                &active,
                start + auth::LIFETIME,
                Activity::Request
            )
            .is_err());
    }
}
