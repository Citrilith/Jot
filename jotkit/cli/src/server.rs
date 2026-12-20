//! Only a checked page or an explicitly selected self-contained HTML file is
//! exposed. This server has no generic file route, evaluation endpoint or shell.
use crate::{
    build,
    project::{Files, Inputs, Project},
    web, Options, Result,
};
use axum::{
    extract::State,
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{Html, IntoResponse, Response},
    routing::get,
    Json, Router,
};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::{
    io::Write,
    sync::{Arc, RwLock},
    time::Duration,
};
use tokio::sync::Semaphore;

struct Content {
    html: String,
    revision: u64,
    published: u64,
    issue: Option<String>,
    update: Option<Value>,
}

struct Site {
    port: u16,
    boot: String,
    current: RwLock<Content>,
    template: Option<Template>,
}

/// A read-only template response always uses the selected data file. People
/// viewing the page cannot supply project paths, expressions or filesystem names.
/// Bound concurrent compilers and avoid recompilation on cache hits.
struct Template {
    file: PathBuf,
    data: PathBuf,
    active: Arc<Semaphore>,
    cached: RwLock<Option<(Files, String, Value)>>,
}

impl Template {
    fn build(&self) -> Result<(String, Value)> {
        if let Some((files, page, ir)) = self.cached.read().unwrap().as_ref() {
            if !files.changed() {
                return Ok((page.clone(), ir.clone()));
            }
        }
        let inputs = Inputs::default();
        let project = Project::open(&self.file, &inputs)?;
        if project.profile != "template" {
            return Err("Use --data with a template project.".into());
        }
        let mut compiled = project.compile("build", Some(&self.data))?;
        let ir = compiled["ir"].take();
        let page = web::document(&project.title, &ir)?;
        let files = inputs.files();
        if !files.changed() {
            *self.cached.write().unwrap() = Some((files, page.clone(), ir.clone()));
        }
        Ok((page, ir))
    }
}

impl Site {
    fn allows(&self, headers: &HeaderMap) -> bool {
        let origin = format!("127.0.0.1:{}", self.port);
        let local = format!("localhost:{}", self.port);
        headers
            .get(header::HOST)
            .and_then(|h| h.to_str().ok())
            .is_some_and(|v| v == origin || v == local)
    }
}

fn headers(mut res: Response) -> Response {
    let h = res.headers_mut();
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    h.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    h.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    h.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    res
}

async fn page(State(site): State<Arc<Site>>, request: HeaderMap) -> Response {
    if !site.allows(&request) {
        return StatusCode::FORBIDDEN.into_response();
    }
    if site.template.is_some() {
        return render_template(site, false).await;
    }
    let current = site.current.read().unwrap();
    headers(Html(current.html.clone()).into_response())
}

async fn document(State(site): State<Arc<Site>>, request: HeaderMap) -> Response {
    if !site.allows(&request) {
        return StatusCode::FORBIDDEN.into_response();
    }
    render_template(site, true).await
}

async fn render_template(site: Arc<Site>, ir: bool) -> Response {
    let Some(t) = site.template.as_ref() else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let Ok(permit) = t.active.clone().try_acquire_owned() else {
        return headers(StatusCode::SERVICE_UNAVAILABLE.into_response());
    };
    let rendered = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        site.template.as_ref().unwrap().build()
    })
    .await;
    headers(match rendered {
        Ok(Ok((_, doc))) if ir => Json(doc).into_response(),
        Ok(Ok((html, _))) => Html(html).into_response(),
        e => {
            eprintln!("Template failed: {e:?}");
            (
                StatusCode::SERVICE_UNAVAILABLE,
                "The page could not be rendered.",
            )
                .into_response()
        }
    })
}

async fn revision(State(site): State<Arc<Site>>, request: HeaderMap) -> Response {
    if !site.allows(&request) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let c = site.current.read().unwrap();
    headers(
        Json(json!({"revision":c.revision, "page":c.published, "error":c.issue, "boot":site.boot, "hot":c.update.is_some()})).into_response(),
    )
}

// No inputs, filesystem access or POST. The snapshot never leaves the tab.
async fn update(State(site): State<Arc<Site>>, request: HeaderMap) -> Response {
    if !site.allows(&request) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let c = site.current.read().unwrap();
    if let Some(model) = &c.update {
        headers(Json(json!({"boot":site.boot,"page":c.published,"model":model})).into_response())
    } else {
        headers(StatusCode::NOT_FOUND.into_response())
    }
}

fn live(html: String, page: u64, boot: &str) -> String {
    let script = include_str!("../watch.html")
        .replace("__PAGE__", &page.to_string())
        .replace("__BOOT__", boot);
    if let Some(a) = html.strip_suffix("</body></html>\n") {
        format!("{a}{script}</body></html>\n")
    } else {
        html + &script
    }
}

fn render(opts: &Options) -> (Result<String>, Files, Option<Value>) {
    let mut update = None;
    let mode = if opts.command == "dev" {
        build::Mode::Dev(&mut update)
    } else {
        build::Mode::Serve
    };
    let inputs = Inputs::default();
    let result = if opts.file.extension().is_some_and(|s| s == "html") {
        inputs.read(&opts.file)
    } else {
        Project::open(&opts.file, &inputs)
            .and_then(|p| build::page(&p, opts, mode))
            .map(|p| p.html)
    };
    (result, inputs.files(), update)
}

fn failed(message: &str) -> String {
    format!("<!doctype html><html lang=\"en\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>Jot dev</title><body><h1>Waiting for a valid Jot screen</h1><pre style=\"white-space:pre-wrap\">{}</pre></body></html>\n",web::escape(message))
}

pub async fn run(opts: Options) -> Result<()> {
    let dev = opts.command == "dev";
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", opts.port))
        .await
        .map_err(|err| {
            if err.kind() == std::io::ErrorKind::AddrInUse {
                format!("Port {} is in use. Stop the other server to reuse your saved data, or add --port 0 to get a temporary address.",opts.port)
            } else {
                format!("Could not listen on 127.0.0.1:{} ({err}).",opts.port)
            }
        })?;
    let port = listener.local_addr()?.port();
    let template = opts.data.as_ref().filter(|_| !dev).map(|file| Template {
        file: opts.file.clone(),
        data: file.clone(),
        active: Arc::new(Semaphore::new(4)),
        cached: RwLock::new(None),
    });
    let boot = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)?
        .as_nanos()
        .to_string();
    let (initial, mut files, first_update) = match &template {
        Some(t) => (t.build().map(|(html, _)| html), Files::default(), None),
        None => render(&opts),
    };
    let (html, issue) = match initial {
        Ok(html) => (html, None),
        Err(e) if dev => {
            eprintln!("{e}");
            (failed(&e.to_string()), Some(e.to_string()))
        }
        Err(e) => return Err(e),
    };
    let site = Arc::new(Site {
        port,
        boot: boot.clone(),
        template,
        current: RwLock::new(Content {
            html: if dev { live(html, 1, &boot) } else { html },
            update: first_update,
            revision: 1,
            published: 1,
            issue,
        }),
    });
    let mut app = Router::new()
        .route("/", get(page))
        .route("/index.html", get(page));
    if site.template.is_some() {
        app = app.route("/document.json", get(document));
    }
    if dev {
        app = app
            .route("/_jot/status", get(revision))
            .route("/_jot/update", get(update));
        let site = site.clone();
        let options = Arc::new(opts);
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_millis(220)).await;
                if !files.changed() {
                    continue;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
                let config = options.clone();
                let result = tokio::task::spawn_blocking(move || render(&config)).await;
                let Ok((result, next, update)) = result else {
                    eprintln!("Jot could not complete this build.");
                    continue;
                };
                files = next;
                let mut c = site.current.write().unwrap();
                c.revision += 1;
                match result {
                    Ok(html) => {
                        c.published = c.revision;
                        c.html = live(html, c.revision, &site.boot);
                        c.update = update;
                        c.issue = None;
                        eprintln!("Rebuilt Jot screen.");
                    }
                    Err(e) => {
                        eprintln!("{e}");
                        c.issue = Some(e.to_string());
                    }
                }
            }
        });
    }
    println!(
        "Jot {} at http://127.0.0.1:{port}/",
        if dev { "dev" } else { "serve" }
    );
    std::io::stdout().flush()?;
    axum::serve(listener, app.with_state(site))
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await?;
    Ok(())
}
