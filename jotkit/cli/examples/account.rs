//! Local service for the three-screen JotKit example. Fixture identities
//! exercise session lifetimes only. This example does not authenticate users.
use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    response::Html,
    routing::get,
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    io::Write,
    sync::{Arc, Mutex},
};

#[derive(Default)]
struct Stats {
    profiles: usize,
    lists: usize,
    saves: usize,
}
struct Account {
    name: String,
    stats: Stats,
}
type Accounts = Arc<Mutex<BTreeMap<&'static str, Account>>>;
type Reply = Result<Json<Value>, (StatusCode, Json<Value>)>;
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Edit {
    name: String,
}

fn identity(headers: &HeaderMap) -> Result<&'static str, (StatusCode, Json<Value>)> {
    match headers.get("x-jot-example").and_then(|v| v.to_str().ok()) {
        Some("a") => Ok("a"),
        Some("b") => Ok("b"),
        _ => Err((
            StatusCode::BAD_REQUEST,
            Json(json!({"code":"bad_fixture","message":"Unknown example account."})),
        )),
    }
}

async fn user(State(accounts): State<Accounts>, headers: HeaderMap) -> Reply {
    let id = identity(&headers)?;
    let mut data = accounts.lock().unwrap();
    let a = data.get_mut(id).unwrap();
    a.stats.profiles += 1;
    Ok(Json(json!({"id":id,"name":a.name})))
}

async fn update(
    State(accounts): State<Accounts>,
    headers: HeaderMap,
    Json(edit): Json<Edit>,
) -> Reply {
    let id = identity(&headers)?;
    let name = edit.name.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut data = accounts.lock().unwrap();
    data.get_mut(id).unwrap().stats.saves += 1;
    if !(2..=64).contains(&name.chars().count()) {
        return Err((
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({"code":"length","message":"Enter a name with 2 to 64 characters."})),
        ));
    }
    if headers.get("x-jot-reject").is_some_and(|v| v == "1")
        || data
            .iter()
            .any(|(other, u)| *other != id && u.name.eq_ignore_ascii_case(&name))
    {
        return Err((
            StatusCode::CONFLICT,
            Json(json!({"code":"taken","message":"That name is taken."})),
        ));
    }
    let a = data.get_mut(id).unwrap();
    a.name = name;
    Ok(Json(json!({"id":id,"name":a.name})))
}

async fn list(State(accounts): State<Accounts>, headers: HeaderMap, uri: axum::http::Uri) -> Reply {
    let id = identity(&headers)?;
    let mut data = accounts.lock().unwrap();
    data.get_mut(id).unwrap().stats.lists += 1;
    let title = if uri.path() == "/activity" {
        "Updated a task"
    } else {
        "A new comment"
    };
    Ok(Json(json!([{"id":format!("{id}-1"),"title":title}])))
}

async fn stats(State(accounts): State<Accounts>, headers: HeaderMap) -> Reply {
    let id = identity(&headers)?;
    let data = accounts.lock().unwrap();
    let stats = &data[id].stats;
    Ok(Json(
        json!({"profiles":stats.profiles,"lists":stats.lists,"saves":stats.saves}),
    ))
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let page = std::env::args_os()
        .nth(1)
        .map(std::fs::read_to_string)
        .transpose()?
        .unwrap_or_else(|| "JotKit profile test service".into());
    let accounts: Accounts = Arc::new(Mutex::new(
        [("a", "Sam"), ("b", "Bea")]
            .into_iter()
            .map(|(id, name)| {
                (
                    id,
                    Account {
                        name: name.into(),
                        stats: Stats::default(),
                    },
                )
            })
            .collect(),
    ));
    let app = Router::new()
        .route("/", get(move || async move { Html(page) }))
        .route("/profile", get(user).patch(update))
        .route("/notifications", get(list))
        .route("/activity", get(list))
        .route("/stats", get(stats))
        .with_state(accounts);
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await?;
    println!("http://{}", listener.local_addr()?);
    std::io::stdout().flush()?;
    axum::serve(listener, app).await?;
    Ok(())
}
