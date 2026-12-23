//! Fieldday's data-only JotWire envelope. Native requests use existing API
//! sessions. They cannot sign in, select accounts or submit web credentials.
use super::*;
use axum::Json;

fn accepts_ir(headers: &HeaderMap) -> Result<()> {
    if headers.contains_key("jotl-accept")
        && !headers.get_all("jotl-accept").iter().any(|value| {
            value
                .to_str()
                .is_ok_and(|list| list.split(',').any(|v| v.trim() == "0.6"))
        })
    {
        return Err(Error(
            406,
            "unsupported-version",
            "This screen requires Jot IR 0.6.",
        ));
    }
    Ok(())
}

// An explicit pin is a lookup, never a file name or a request to
// upgrade. Hold the snapshot through the entire request, including commits.
fn pinned(views: &Views, headers: &HeaderMap) -> Result<Option<Arc<edition::Layout>>> {
    let mut values = headers.get_all("jotwire-layout").iter();
    let Some(value) = values.next() else {
        return Ok(None);
    };
    if values.next().is_some() {
        return Err(BAD);
    }
    views
        .catalog
        .lookup(value.to_str().map_err(|_| BAD)?)
        .map(Some)
}

pub(super) fn response(
    page: edition::Page,
    available: Option<&str>,
    selection: Selection,
    keep_input: bool,
    transient: bool,
) -> Result<Response> {
    let mut envelope = page.native(&selection.path(), available)?;
    if keep_input {
        envelope["keepInput"] = Value::Bool(true);
    }
    if transient {
        envelope["transient"] = Value::Bool(true);
    }
    Ok((
        [
            ("JOTL-Version", "0.6"),
            ("Vary", "JOTL-Accept, JotWire-Layout"),
        ],
        Json(envelope),
    )
        .into_response())
}

pub(super) async fn show(
    State(app): State<App>,
    Extension(views): Extension<Arc<Views>>,
    headers: HeaderMap,
    RawQuery(query): RawQuery,
) -> Result<Response> {
    let document = {
        let mut db = app.db.lock().map_err(|_| BUSY)?;
        let activity = if headers.get("jotwire-poll").is_some_and(|v| v == "1") {
            auth::Activity::Poll
        } else {
            auth::Activity::Request
        };
        let user = db.account(&headers, activity)?;
        accepts_ir(&headers)?;
        let mut selection = Selection::parse(query.as_deref())?;
        if !selection.allowed(user) {
            return Err(MISSING);
        }
        // Native notices only come from the action response itself.
        selection.message.clear();
        Document::workspace(&db, user, selection)
    };
    let pin = pinned(&views, &headers)?;
    document.render(views, Format::Native(pin)).await
}

fn request_id(request: &str) -> bool {
    key(request) && !request.bytes().any(|b| b.is_ascii_uppercase())
}

#[derive(Deserialize)]
#[serde(untagged, deny_unknown_fields)]
pub(super) enum Lookup {
    Receipt { event: String, request: String },
}

// Read the durable record even if the original layout has expired. A
// negative answer only describes this instant: a POST may still be in flight.
pub(super) async fn receipt(
    State(app): State<App>,
    headers: HeaderMap,
    RawQuery(query): RawQuery,
    body: crate::Body<Lookup>,
) -> Result<Response> {
    let mut db = app.db.lock().map_err(|_| BUSY)?;
    let user = db.account(&headers, auth::Activity::Poll)?;
    let Lookup::Receipt { event, request } = body.map_err(|_| BAD)?.0;
    let state = &db.store.current;
    if query.is_some() || event != state.event || !request_id(&request) {
        return Err(BAD);
    }
    let applied = state.view_applied(user, &request);
    Ok(
        Json(serde_json::json!({ "event": event, "request": request, "applied": applied }))
            .into_response(),
    )
}

// An untagged struct variant requires a JSON object. A plain serde struct
// also accepts a positional array and would dispatch malformed submissions.
#[derive(Deserialize)]
#[serde(untagged, deny_unknown_fields)]
pub(super) enum Submission {
    Form {
        path: String,
        request: String,
        id: u32,
        version: u32,
        fields: Input,
    },
}

#[derive(Deserialize)]
#[serde(untagged, deny_unknown_fields)]
pub(super) enum Input {
    Empty {},
    Search {
        search: String,
    },
    Reservation {
        name: String,
        email: String,
    },
    Session {
        title: String,
        place: String,
        detail: String,
        time: String,
        category: String,
        seats: String,
    },
}

impl Submission {
    fn save(self, db: &mut Database, user: Account) -> Result<Document> {
        let Self::Form {
            path,
            request,
            id,
            version,
            fields: input,
        } = self;
        if !request_id(&request) {
            return Err(BAD);
        }
        let op = path.strip_prefix("/desk/").ok_or(BAD)?;
        let mut fields = Fields {
            id,
            version,
            request,
            ..Fields::default()
        };
        if (op == "create") != (id == 0) || matches!(op, "pause" | "open" | "edit") != (version > 0)
        {
            return Err(BAD);
        }
        match (op, input) {
            ("cancel" | "checkin" | "undo" | "pause" | "open", Input::Empty {}) => (),
            ("find", Input::Search { search }) => fields.search = search,
            ("book", Input::Reservation { name, email }) => {
                fields.name = name;
                fields.email = email;
            }
            (
                "create" | "edit",
                Input::Session {
                    title,
                    place,
                    detail,
                    time,
                    category,
                    seats,
                },
            ) => {
                fields.title = title;
                fields.place = place;
                fields.detail = detail;
                fields.time = time;
                fields.category = category;
                fields.seats = seats.parse().map_err(|_| BAD)?;
            }
            _ => return Err(BAD),
        }
        match save(db, user, op, fields)? {
            Outcome::Saved(selection) => Ok(Document::workspace(db, user, selection)),
            Outcome::Display(document) => Ok(document),
        }
    }
}

pub(super) async fn submit(
    State(app): State<App>,
    Extension(views): Extension<Arc<Views>>,
    headers: HeaderMap,
    RawQuery(query): RawQuery,
    body: crate::Body<Submission>,
) -> Result<Response> {
    let server = views.clone();
    let (document, pin) = tokio::task::spawn_blocking(move || {
        let mut db = app.db.lock().map_err(|_| BUSY)?;
        let user = db.account(&headers, auth::Activity::Request)?;
        accepts_ir(&headers)?;
        if query.is_some() {
            return Err(BAD);
        }
        let pin = pinned(&server, &headers)?;
        let document = body.map_err(|_| BAD)?.0.save(&mut db, user)?;
        Ok((document, pin))
    })
    .await
    .map_err(|_| BUSY)??;
    document.render(views, Format::Native(pin)).await
}
