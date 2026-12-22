//! The script-free desk has its own cookies and grant transport. API and
//! native credentials never count as a desk login.
use super::*;
use std::time::SystemTime;

const KIND: &str = "desk-v1";

#[derive(Default)]
pub(super) struct Cookies {
    pub access: Option<String>,
    device: Option<auth::Grant>,
}

impl Cookies {
    // A logout must forget the device associated with the submitted form.
    // A successful replacement login retires any previous grant in this browser.
    pub fn retire(&self, db: &mut Database, logout: Option<Owner>) -> Result<()> {
        if let Some(token) = &self.access {
            let now = Instant::now();
            let owner = logout.or_else(|| db.pages.account(token, now, auth::Activity::Poll));
            if let Some(store) = &mut db.remembered {
                db.pages
                    .revoke_linked(token, now, store)
                    .map_err(|_| BUSY)?;
            }
            if let Some(owner) = owner {
                db.layouts.remove(owner);
            }
            db.pages.remove(token);
        }
        // A replacement login can arrive after the short session expired.
        if let (None, Some(device), Some(store)) = (logout, &self.device, &mut db.remembered) {
            if store
                .revoke(&device.id, &device.token, KIND)
                .map_err(|_| BUSY)?
            {
                db.pages.remove_linked(&device.id);
            }
        }
        Ok(())
    }
}

impl Views {
    pub(super) fn cookies(&self, headers: &HeaderMap) -> Result<Cookies> {
        let mut cookies = Cookies::default();
        let name_device = format!("{}-device", self.cookie);
        for line in headers.get_all(header::COOKIE) {
            for pair in line.to_str().map_err(|_| BAD)?.split(';') {
                let Some((name, value)) = pair.trim().split_once('=') else {
                    continue;
                };
                if name == self.cookie {
                    if !key(value) || cookies.access.is_some() {
                        return Err(BAD);
                    }
                    cookies.access = Some(value.to_owned());
                } else if self.access.remember && name == name_device {
                    let (id, token) = value.split_once('.').ok_or(BAD)?;
                    if !key(id) || !key(token) || cookies.device.is_some() {
                        return Err(BAD);
                    }
                    cookies.device = Some(auth::Grant {
                        id: id.into(),
                        token: token.into(),
                    });
                }
            }
        }
        Ok(cookies)
    }

    pub(super) fn set_access(
        &self,
        response: &mut Response,
        token: &str,
        lifetime: u64,
    ) -> Result<()> {
        let secure = if self.access.https { "; Secure" } else { "" };
        let age = lifetime.min(auth::LIFETIME.as_secs());
        let value = format!(
            "{}={token}; Path=/desk; HttpOnly; SameSite=Strict; Max-Age={age}{secure}",
            self.cookie
        );
        response
            .headers_mut()
            .append(header::SET_COOKIE, value.parse().map_err(|_| BUSY)?);
        Ok(())
    }

    pub(super) fn redirect(
        &self,
        access: Option<&str>,
        grant: Option<&auth::Grant>,
    ) -> Result<Response> {
        let mut response = Redirect::to("/desk").into_response();
        self.set_access(
            &mut response,
            access.unwrap_or(""),
            if access.is_some() {
                auth::LIFETIME.as_secs()
            } else {
                0
            },
        )?;
        if self.access.remember {
            let (value, age) = grant.map_or_else(
                || (String::new(), 0),
                |g| (format!("{}.{}", g.id, g.token), auth::REMEMBER_SECONDS),
            );
            let cookie = format!(
                "{}-device={value}; Path=/desk; HttpOnly; SameSite=Strict; Max-Age={age}; Secure",
                self.cookie
            );
            response
                .headers_mut()
                .append(header::SET_COOKIE, cookie.parse().map_err(|_| BUSY)?);
        }
        Ok(response)
    }

    async fn initial_layout(
        self: &Arc<Self>,
        app: &App,
        user: Account,
    ) -> Result<Option<Arc<edition::Layout>>> {
        if !self.confirm_layouts {
            return Ok(None);
        }
        let program = {
            let db = app.db.lock().map_err(|_| BUSY)?;
            Document::workspace(&db, user, Selection::parse(None)?)
        };
        self.checked_layout(program).await.map(Some)
    }

    pub(super) async fn resume(
        self: &Arc<Self>,
        app: &App,
        cookies: &Cookies,
    ) -> Result<Option<(String, u64)>> {
        let Some(device) = &cookies.device else {
            return Ok(None);
        };
        let resolve = |db: &Database, now| {
            let store = db.remembered.as_ref()?;
            let user = store.resolve(&device.id, &device.token, KIND, now)?;
            crate::account(user)
        };
        let user = {
            let mut db = app.db.lock().map_err(|_| BUSY)?;
            if cookies.access.as_ref().is_some_and(|token| {
                db.pages
                    .account(token, Instant::now(), auth::Activity::Poll)
                    .is_some()
            }) {
                return Ok(None);
            }
            let Some(user) = resolve(&db, SystemTime::now()) else {
                return Ok(None);
            };
            user
        };
        let layout = self.initial_layout(app, user).await?;
        // Sign-out may have completed while the current layout was checked.
        let mut db = app.db.lock().map_err(|_| BUSY)?;
        let now = SystemTime::now();
        if resolve(&db, now) != Some(user) {
            return Ok(None);
        }
        let left = db
            .remembered
            .as_ref()
            .ok_or(BUSY)?
            .remaining(&device.id, now);
        let token = issue(&mut db, user, layout, Some((&device.id, left)))?;
        Ok(Some((token, left)))
    }
}

fn issue(
    db: &mut Database,
    user: Account,
    layout: Option<Arc<edition::Layout>>,
    device: Option<(&str, u64)>,
) -> Result<String> {
    let owner = Owner {
        user,
        csrf: random_id()
            .map_err(|_| BUSY)?
            .into_bytes()
            .try_into()
            .map_err(|_| BUSY)?,
    };
    let now = Instant::now();
    let token = match device {
        Some((id, left)) => db.pages.issue_linked_for(owner, now, id, left),
        None => db.pages.issue(owner, now),
    }
    .ok_or(BUSY)?;
    if let Some(layout) = layout {
        db.layouts.insert(owner.csrf, layout);
    }
    Ok(token)
}

pub(super) async fn sign_in(
    app: App,
    views: Arc<Views>,
    previous: Cookies,
    peer: Peer,
    fields: Fields,
) -> Result<Response> {
    if fields.remember.is_some() && !views.access.remember {
        return Err(BAD);
    }
    let account = fields.account.trim().to_ascii_lowercase();
    let credentials = Login {
        account: account.clone(),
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
    let layout = views.initial_layout(&app, user).await?;
    tokio::task::spawn_blocking(move || {
        let mut db = app.db.lock().map_err(|_| BUSY)?;
        previous.retire(&mut db, None)?;
        let grant = if fields.remember == Some(true) {
            Some(
                db.remembered
                    .as_mut()
                    .ok_or(BUSY)?
                    .issue(&account, KIND, SystemTime::now())
                    .map_err(|_| BUSY)?,
            )
        } else {
            None
        };
        let link = grant
            .as_ref()
            .map(|g| (g.id.as_str(), auth::REMEMBER_SECONDS));
        let token = issue(&mut db, user, layout, link).inspect_err(|_| {
            if let (Some(store), Some(g)) = (&mut db.remembered, &grant) {
                let _ = store.revoke(&g.id, &g.token, KIND);
            }
        })?;
        views.redirect(Some(&token), grant.as_ref())
    })
    .await
    .map_err(|_| BUSY)?
}
