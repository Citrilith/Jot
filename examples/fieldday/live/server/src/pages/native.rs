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

pub(super) fn response(
    page: edition::Page,
    selection: Selection,
    keep_input: bool,
    transient: bool,
) -> Result<Response> {
    // URLs are made from authorized routes, IDs and fixed filter names.
    // Never echo a POST path, a success notice, a search term or a draft.
    let mut path = "/desk".to_owned();
    if selection.page != "program" || selection.id > 0 || !selection.filter.is_empty() {
        path.push_str(&format!("?page={}", selection.page));
        if selection.id > 0 {
            path.push_str(&format!("&id={}", selection.id));
        }
        if !selection.filter.is_empty() {
            path.push_str(&format!("&filter={}", selection.filter));
        }
    }
    let mut envelope = page.native(&path)?;
    if keep_input {
        envelope["keepInput"] = Value::Bool(true);
    }
    if transient {
        envelope["transient"] = Value::Bool(true);
    }
    Ok((
        [("JOTL-Version", "0.6"), ("Vary", "JOTL-Accept")],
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
    document.render(views, Format::Native).await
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
        if !key(&request) || request.bytes().any(|b| b.is_ascii_uppercase()) {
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
    let document = tokio::task::spawn_blocking(move || {
        let mut db = app.db.lock().map_err(|_| BUSY)?;
        let user = db.account(&headers, auth::Activity::Request)?;
        accepts_ir(&headers)?;
        if query.is_some() {
            return Err(BAD);
        }
        body.map_err(|_| BAD)?.0.save(&mut db, user)
    })
    .await
    .map_err(|_| BUSY)??;
    document.render(views, Format::Native).await
}
