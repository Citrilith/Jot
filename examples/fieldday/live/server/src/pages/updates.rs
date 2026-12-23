//! Browser-only update decisions. Native clients carry their own pin.
//! This state shares the database lock and lifetime of the browser sessions.
use super::*;

#[derive(Clone)]
pub(super) struct Pin {
    pub layout: Arc<edition::Layout>,
    pub dismissed: Option<String>,
}

#[derive(Default)]
pub(crate) struct Layouts(std::collections::VecDeque<([u8; 48], Pin)>);

impl Layouts {
    pub(super) fn insert(&mut self, csrf: [u8; 48], layout: Arc<edition::Layout>) {
        self.0.push_front((
            csrf,
            Pin {
                layout,
                dismissed: None,
            },
        ));
        self.0.truncate(256);
    }

    pub(super) fn remove(&mut self, owner: Owner) {
        self.0.retain(|(key, _)| key != &owner.csrf);
    }

    pub(super) fn get(&mut self, owner: Owner, enabled: bool) -> Result<Option<Pin>> {
        if !enabled {
            return Ok(None);
        }
        self.pin(owner).map(|pin| Some(pin.clone()))
    }

    fn pin(&mut self, owner: Owner) -> Result<&mut Pin> {
        // Keep active sessions ahead of any expired sessions left in this
        // bounded list. Never silently switch if the session lost its pin.
        let index = self
            .0
            .iter()
            .position(|(key, _)| key == &owner.csrf)
            .ok_or(LOGIN)?;
        let item = self.0.remove(index).ok_or(LOGIN)?;
        self.0.push_front(item);
        Ok(&mut self.0.front_mut().ok_or(LOGIN)?.1)
    }
}

impl Selection {
    // Don't offer a reload inside a draft, a search or a cancellation.
    pub(super) fn update_allowed(&self) -> bool {
        self.id == 0 && matches!(self.page.as_str(), "program" | "tickets")
    }
}

impl Views {
    pub(super) async fn checked_layout(
        self: &Arc<Self>,
        document: Document,
    ) -> Result<Arc<edition::Layout>> {
        let server = self.clone();
        let permit = server.slots.clone().try_acquire_owned().map_err(|_| BUSY)?;
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            let layout = server.catalog.latest()?;
            document.preview(&layout, server.access, true)?;
            server.catalog.remember(&layout)?;
            Ok(layout)
        })
        .await
        .map_err(|_| BUSY)?
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Choice {
    csrf: String,
    current: String,
    target: String,
    page: String,
    filter: String,
    #[serde(default)]
    dismiss: bool,
}

impl Choice {
    pub(super) async fn submit(self, app: App, views: Arc<Views>, token: &str) -> Result<Response> {
        let selection = Selection {
            page: self.page,
            filter: self.filter,
            ..Selection::default()
        };
        let document = {
            let mut db = app.db.lock().map_err(|_| BUSY)?;
            let owner = db
                .pages
                .account(token, Instant::now(), auth::Activity::Request)
                .ok_or(LOGIN)?;
            if owner.csrf != self.csrf.as_bytes() {
                return Err(LOCAL);
            }
            if !selection.update_allowed()
                || !selection.allowed(owner.user)
                || !selection.valid_filter()
                || !edition::valid_revision(&self.current)
                || !edition::valid_revision(&self.target)
            {
                return Err(BAD);
            }
            Document::workspace(&db, owner.user, selection)
        };
        let destination = document.selection.path();
        let redirect = || Redirect::to(&destination).into_response();
        // A deployment can change after the prompt. Recheck the offered
        // destination off-lock; a stale button can never accept another build.
        let Ok(latest) = views.checked_layout(document).await else {
            return Ok(redirect());
        };
        if self.target != latest.revision || self.current == self.target {
            return Ok(redirect());
        }
        let mut db = app.db.lock().map_err(|_| BUSY)?;
        let owner = db
            .pages
            .account(token, Instant::now(), auth::Activity::Poll)
            .ok_or(LOGIN)?;
        let pin = db.layouts.pin(owner)?;
        if self.current == pin.layout.revision {
            if self.dismiss {
                pin.dismissed = Some(self.target);
            } else {
                *pin = Pin {
                    layout: latest,
                    dismissed: None,
                };
            }
        }
        Ok(redirect())
    }
}
