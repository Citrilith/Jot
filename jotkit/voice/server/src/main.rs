//! Single-room reference host for Jot Voice. No database, transcript log,
//! remote code loader or Soniox keys in the app. The default is local demo.
mod config;
mod demo;
mod omnio;
mod screen;
#[cfg(test)]
mod tests;
mod tls;

use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        State,
    },
    http::{HeaderMap, StatusCode},
    response::{Html, IntoResponse, Response},
    routing::get,
    Router,
};
use futures_util::SinkExt;
use omnio::{Interaction, Provider};
use screen::{Action, Checked, Proposal, Request, Room, STALE};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    env,
    net::SocketAddrV4,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    sync::{watch, Semaphore},
    time::timeout,
};

struct Shared {
    id: String,
    room: Mutex<Room>,
    updates: watch::Sender<Value>,
    voice: Arc<Semaphore>,
    clients: Arc<Semaphore>,
    provider: Option<Provider>,
    token: Option<String>,
    address: SocketAddrV4,
    html: String,
}

impl Shared {
    fn new(
        address: SocketAddrV4,
        html: String,
        provider: Option<Provider>,
        token: Option<String>,
    ) -> Arc<Self> {
        let id = random();
        let room = Room::new(id.clone(), demo::initial()).expect("valid example");
        let (updates, _) = watch::channel(room.frame(provider.is_some(), provider.is_some()));
        Arc::new(Self {
            id,
            room: Mutex::new(room),
            updates,
            provider,
            token,
            address,
            html,
            voice: Arc::new(Semaphore::new(1)),
            clients: Arc::new(Semaphore::new(12)),
        })
    }

    fn context(&self) -> (u32, String) {
        let room = self.room.lock().unwrap();
        (room.revision, room.plan.context(room.revision))
    }

    fn commit(&self, update: impl FnOnce(&mut Room) -> Checked<()>) -> Checked<u32> {
        let mut room = self.room.lock().unwrap();
        update(&mut room)?;
        let live = self.provider.is_some();
        self.updates.send_replace(room.frame(live, live));
        println!("Published screen revision {}.", room.revision);
        Ok(room.revision)
    }

    fn change(
        &self,
        session: &str,
        revision: u32,
        action: Action,
        proposed: Option<Proposal>,
    ) -> Checked<u32> {
        self.commit(|room| {
            if !room.current(session, revision) {
                return Err(STALE);
            }
            room.apply(action, proposed)
        })
    }

    fn local(&self, request: Request) -> Checked<()> {
        self.commit(|room| room.request(request, self.provider.is_some()))?;
        Ok(())
    }

    fn allows(&self, headers: &HeaderMap) -> bool {
        let Some(host) = headers.get("host").and_then(|v| v.to_str().ok()) else {
            return false;
        };
        let local =
            self.address.ip().is_loopback() && host == format!("localhost:{}", self.address.port());
        if !local && host != self.address.to_string() {
            return false;
        }
        // A native client may omit Origin. Browsers must originate from this very host.
        headers.get("origin").is_none_or(|v| {
            v.as_bytes() == format!("http://{host}").as_bytes()
                || v.as_bytes() == format!("https://{host}").as_bytes()
        })
    }
}

fn random() -> String {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).expect("system randomness");
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
enum Input {
    Join {
        token: String,
    },
    Change {
        request: Request,
    },
    Start {
        text: Option<String>,
    },
    Text {
        text: String,
    },
    Position {
        output_index: u32,
        played_s: f64,
        done: bool,
    },
    Stop,
}

async fn write(client: &mut WebSocket, data: Value) -> Checked<()> {
    timeout(
        Duration::from_secs(5),
        client.send(Message::Text(data.to_string().into())),
    )
    .await
    .map_err(|_| "Client timed out.")?
    .map_err(|_| "Client closed.")
}

async fn receive(client: &mut WebSocket) -> Option<Message> {
    loop {
        match client.recv().await {
            Some(Ok(msg @ (Message::Text(_) | Message::Binary(_)))) => return Some(msg),
            Some(Ok(Message::Ping(_) | Message::Pong(_))) => (),
            Some(Ok(Message::Close(_))) => {
                // Tungstenite queues the close response when it reads a close frame.
                let _ = timeout(Duration::from_secs(1), client.flush()).await;
                return None;
            }
            _ => return None,
        }
    }
}

async fn command(
    msg: Message,
    live: &mut Option<Interaction>,
    shared: &Arc<Shared>,
) -> Checked<()> {
    let active = |agent: &Interaction| agent.ready && !agent.stopping;
    let input: Input = match msg {
        Message::Binary(b) => {
            if let Some(a) = live.as_mut().filter(|a| active(a)) {
                a.audio(b).await?
            }
            return Ok(());
        }
        Message::Text(s) => serde_json::from_str(&s).map_err(|_| "Unsupported control message.")?,
        _ => return Ok(()),
    };
    match input {
        Input::Join { .. } => Err("Already connected."),
        Input::Change { request } => shared.local(request),
        Input::Start { text } => {
            if live.is_some() {
                return Err("A conversation is already connected.");
            }
            let pending = text.as_deref().map(|s| screen::text(s, 600)).transpose()?;
            println!(
                "{} session requested.",
                if pending.is_some() { "Typed" } else { "Voice" }
            );
            *live = Some(Interaction::open(shared, pending).await?);
            Ok(())
        }
        Input::Stop => {
            if let Some(a) = live {
                a.stop().await
            } else {
                Ok(())
            }
        }
        Input::Text { text } => {
            let agent = live
                .as_mut()
                .filter(|a| active(a))
                .ok_or("Start a conversation first.")?;
            let text = screen::text(&text, 600)?;
            agent.user_text(shared, text).await
        }
        Input::Position {
            output_index,
            played_s,
            done,
        } => {
            if let Some(a) = live.as_mut().filter(|a| active(a)) {
                if !(0.0..=181.0).contains(&played_s) {
                    return Err("Invalid playback position.");
                }
                a.send(json!({"type":"position","output_index":output_index,"played_s":played_s,"done":done})).await?;
            }
            Ok(())
        }
    }
}

async fn connect(mut client: WebSocket, shared: Arc<Shared>) -> Checked<()> {
    let Ok(_slot) = shared.clients.clone().try_acquire_owned() else {
        return Err("Room is full.");
    };
    write(
        &mut client,
        json!({"type":"hello","pair":shared.token.is_some(),"live":shared.provider.is_some()}),
    )
    .await?;
    if let Some(expected) = &shared.token {
        let Ok(Some(Message::Text(line))) =
            timeout(Duration::from_secs(60), receive(&mut client)).await
        else {
            return Err("No pairing code.");
        };
        if !matches!(serde_json::from_str(&line),Ok(Input::Join{token}) if &token == expected) {
            write(&mut client, json!({"type":"denied"})).await?;
            return Err("Invalid pairing code.");
        }
    }
    println!("Device joined the room.");
    let mut changes = shared.updates.subscribe();
    let mut live: Option<Interaction> = None;
    let frame = changes.borrow_and_update().clone();
    write(&mut client, json!({"type":"screen","frame":frame})).await?;
    loop {
        tokio::select! {
            updated = changes.changed() => {
                if updated.is_err() {break}
                let frame = changes.borrow_and_update().clone();
                write(&mut client,json!({"type":"screen","frame":frame})).await?;
                if let Some(agent)=live.as_mut().filter(|a|a.ready && !a.stopping) {
                    agent.screen_changed();
                }
            }
            incoming = receive(&mut client) => {
                let Some(msg) = incoming else {break};
                let starting = matches!(&msg,Message::Text(s) if matches!(serde_json::from_str::<Input>(s),Ok(Input::Start{..})));
                if let Err(message) = command(msg,&mut live,&shared).await {
                    let kind=if starting && live.is_none() {"ended"} else {"error"};
                    if starting {println!("Start failed. {message}");}
                    write(&mut client,json!({"type":kind,"message":message})).await?;
                    if message == STALE {
                        if let Some(agent)=live.as_mut().filter(|a|a.ready && !a.stopping) {
                            agent.screen_changed();
                        }
                        let frame=changes.borrow_and_update().clone();
                        write(&mut client,json!({"type":"screen","frame":frame})).await?;
                    }
                }
                if let Some(meter)=live.as_mut().and_then(Interaction::input_level) {
                    write(&mut client,meter).await?;
                }
            }
            incoming = async { live.as_mut().unwrap().next().await }, if live.is_some() => {
                let reply = match incoming {
                    Ok(Some(msg)) => live.as_mut().unwrap().handle(&shared,msg).await,
                    Ok(None) => live.as_mut().unwrap().sync(&shared).await.map(|_|None),
                    Err(err) => Err(err),
                };
                match reply {
                    Ok(Some(reply)) => {
                        if reply["type"]=="ended" {println!("Conversation ended.");live=None}
                        write(&mut client,reply).await?;
                    }
                    Ok(None) => (),
                    Err(message) => {
                        println!("Conversation ended. {message}");
                        live = None;
                        write(&mut client,json!({"type":"ended","message":message})).await?;
                    }
                }
            }
        }
    }
    if let Some(mut active) = live {
        let _ = active.stop().await;
    }
    Ok(())
}

async fn socket(
    ws: WebSocketUpgrade,
    State(shared): State<Arc<Shared>>,
    headers: HeaderMap,
) -> Response {
    if !shared.allows(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    ws.max_message_size(32768)
        .max_frame_size(32768)
        .on_upgrade(|client| async move {
            let _ = connect(client, shared).await;
        })
}

async fn home(State(shared): State<Arc<Shared>>, headers: HeaderMap) -> Response {
    if !shared.allows(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    (
        [
            ("cache-control", "no-store"),
            ("referrer-policy", "no-referrer"),
            ("x-content-type-options", "nosniff"),
            ("x-frame-options", "DENY"),
        ],
        Html(shared.html.clone()),
    )
        .into_response()
}

fn router(shared: Arc<Shared>) -> Router {
    Router::new()
        .route("/", get(home))
        .route("/session", get(socket))
        .with_state(shared)
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut live = false;
    let mut tls_dir = None;
    let mut key_stdin = false;
    let mut env_file = None;
    let mut initial_stdin = false;
    let mut address: SocketAddrV4 = "127.0.0.1:4317".parse()?;
    let mut args = env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--listen" => {
                address = args
                    .next()
                    .ok_or("Provide a local IPv4 address and port.")?
                    .parse()?
            }
            "--live" => live = true,
            "--key-stdin" => key_stdin = true,
            "--env-file" => {
                env_file = Some(std::path::PathBuf::from(
                    args.next().ok_or("Supply a private .env path.")?,
                ))
            }
            "--initial-stdin" => initial_stdin = true,
            "--tls" => {
                tls_dir = Some(std::path::PathBuf::from(
                    args.next().ok_or("Supply a TLS folder.")?,
                ))
            }
            "--example" => {
                let room = Room::new(String::new(), demo::initial()).expect("valid example");
                let mut example = room.frame(false, false)["screen"].take();
                example["enabled"] = json!(false);
                example["revision"] = json!(0);
                println!("{}", example);
                return Ok(());
            }
            "--help" | "-h" => {
                println!("jot-voice [--listen 127.0.0.1:4317] [--live] [--key-stdin | --env-file file] [--tls folder] [--initial-stdin] [--example]\nDefault demo runs locally. Live mode reads SONIOX_API_KEY, --env-file or --key-stdin.\n--initial-stdin accepts a saved proposal with a new room and empty undo history.\n--example prints the initial offline screen and exits. Use sample data on a private network.");
                return Ok(());
            }
            _ => return Err("Unknown option. Use --help.".into()),
        }
    }
    if !address.ip().is_loopback() && !address.ip().is_private() {
        return Err("Use loopback or a specific private network address.".into());
    }
    if live && !address.ip().is_loopback() && tls_dir.is_none() {
        return Err("Remote live voice requires a local certificate. Use --tls folder.".into());
    }
    if key_stdin && (initial_stdin || env_file.is_some()) {
        return Err("Choose one key source and keep it separate from initial screen input.".into());
    }
    let initial = if initial_stdin {
        use std::io::Read;
        let mut raw = Vec::new();
        std::io::stdin().take(32769).read_to_end(&mut raw)?;
        if raw.len() > 32768 {
            return Err("Initial screen is too large.".into());
        }
        let proposal: Proposal =
            serde_json::from_slice(&raw).map_err(|_| "Invalid initial screen.")?;
        Some(proposal.checked()?)
    } else {
        None
    };
    let provider = if live {
        let key = if let Some(path) = env_file {
            Some(config::key_file(&path)?)
        } else if key_stdin {
            use std::io::Read;
            let mut value = String::new();
            std::io::stdin().take(2049).read_to_string(&mut value)?;
            Some(value.trim().to_owned())
        } else {
            env::var("SONIOX_API_KEY").ok()
        }
        .filter(|s| s.len() <= 2048 && s.bytes().all(|b| b.is_ascii_graphic()))
        .filter(|s| !s.trim().is_empty())
        .ok_or("Set SONIOX_API_KEY on the server for live voice.")?;
        Some(Provider {
            key,
            voice: env::var("JOT_VOICE_NAME").unwrap_or_else(|_| "Maya".into()),
            #[cfg(test)]
            endpoint: omnio::ENDPOINT.into(),
        })
    } else {
        None
    };
    let token = if live || !address.ip().is_loopback() {
        let token = env::var("JOT_VOICE_PAIR").unwrap_or_else(|_| random());
        if !(24..=128).contains(&token.len())
            || !token
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
        {
            return Err(
                "Use 24 to 128 letters, digits, underscores or hyphens in JOT_VOICE_PAIR.".into(),
            );
        }
        if env::var_os("JOT_VOICE_PAIR").is_none() {
            println!("Pair this session with {token}")
        }
        Some(token)
    } else {
        None
    };
    let html = std::fs::read_to_string(env::current_exe()?.with_file_name("Jot Voice.html"))
        .unwrap_or_else(|_| "Jot Voice · Connect with the Jot Voice app.".to_owned());
    let _ = rustls::crypto::ring::default_provider().install_default();
    tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()?
        .block_on(async move {
            let listener = tokio::net::TcpListener::bind(address).await?;
            let local = listener.local_addr()?;
            let address = SocketAddrV4::new(*address.ip(), local.port());
            let protocol = if tls_dir.is_some() { "https" } else { "http" };
            let shared = Shared::new(address, html, provider, token);
            if let Some(proposal) = initial {
                let room = Room::new(shared.id.clone(), proposal).map_err(std::io::Error::other)?;
                shared.updates.send_replace(room.frame(live, live));
                *shared.room.lock().unwrap() = room;
            }
            let app = router(shared);
            let shutdown = async {
                let _ = tokio::signal::ctrl_c().await;
            };
            println!(
                "Jot Voice {} at {protocol}://{address}/",
                if live { "· Soniox" } else { "· local demo" }
            );
            if let Some(dir) = tls_dir {
                let listener = tls::Secure::new(listener, &dir)?;
                axum::serve(listener, app)
                    .with_graceful_shutdown(shutdown)
                    .await
            } else {
                axum::serve(listener, app)
                    .with_graceful_shutdown(shutdown)
                    .await
            }
        })?;
    Ok(())
}
