//! The project key is used only for one TLS WebSocket upgrade on the server.
//! Provider messages are narrowed to the small public protocol before forwarding.
use crate::{
    screen::{Action, Checked, Plan, Proposal},
    Shared,
};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::{HashMap, VecDeque},
    sync::Arc,
    time::Duration,
};
use tokio::{
    net::TcpStream,
    sync::OwnedSemaphorePermit,
    time::{timeout, Instant},
};
use tokio_tungstenite::{
    connect_async,
    tungstenite::{client::IntoClientRequest, Message},
    MaybeTlsStream, WebSocketStream,
};

pub(crate) const ENDPOINT: &str = "wss://interactions-rt.soniox.com/v1/interactions-websocket";
const NETWORK: &str = "The voice service disconnected. Tap to start a new conversation.";
pub const LIMIT: Duration = Duration::from_secs(180);
type Wire = WebSocketStream<MaybeTlsStream<TcpStream>>;

pub struct Provider {
    pub key: String,
    pub voice: String,
    #[cfg(test)]
    pub endpoint: String,
}

pub struct Interaction {
    socket: Wire,
    pub ready: bool,
    pub expires: Instant,
    pending: Option<String>,
    microphone: bool,
    received_audio: bool,
    returned_audio: bool,
    sound_present: bool,
    hearing: bool,
    meter: Option<Value>,
    next_meter: Instant,
    peak: u16,
    sent_revision: u32,
    refresh: Option<Instant>,
    next_sync: Instant,
    text_times: VecDeque<Instant>,
    pub stopping: bool,
    pub calls: Calls,
    _lease: OwnedSemaphorePermit,
}

// Never include response bodies, URLs or authorization values in user-facing errors.
fn unavailable(status: u16) -> &'static str {
    match status {
        401 => "Soniox did not accept the server key. Check the saved US project key on your Mac.",
        402 => "Soniox reported a balance or budget limit.",
        403 => "Check the project region and Interactions write access in Soniox.",
        429 => "Soniox reached a usage limit. Try again later.",
        500..=599 => "Soniox is temporarily unavailable. Try again later.",
        _ => "Check the server’s Soniox configuration, model and voice.",
    }
}

pub(super) fn provider_error(msg: &Value) -> &'static str {
    // Soniox WebSocket errors have error_type and error_code. Their
    // error_message field may include private details, so never forward it.
    match msg["error_type"].as_str().unwrap_or_default() {
        "unauthenticated" => unavailable(401),
        "permission_denied" => unavailable(403),
        "organization_balance_exhausted"
        | "organization_monthly_budget_exhausted"
        | "project_monthly_budget_exhausted" => unavailable(402),
        "limit_exceeded" => unavailable(429),
        "service_unavailable" | "internal_error" => unavailable(503),
        "model_not_available" => "The project does not have access to Omnio v1.",
        "voice_not_found" | "voice_not_ready" | "voice_not_prepared" | "voice_failed" => {
            "The selected Soniox voice is unavailable."
        }
        _ => unavailable(
            msg["error_code"]
                .as_u64()
                .and_then(|n| u16::try_from(n).ok())
                .unwrap_or_default(),
        ),
    }
}

pub fn create(voice: &str, state: String) -> Value {
    let schema: Value =
        serde_json::from_str(include_str!("schema.json")).expect("valid tool schema");
    json!({
        "type":"create", "model":"omnio-v1", "voice":voice,
        "instructions":include_str!("instructions.txt"),
        "typing_enabled":true, "opening":{"mode":"user"},
        "voice_isolation_enabled":false,
        "max_duration_ms": LIMIT.as_millis() as u32,
        "input_audio_format":"pcm_s16le", "input_sample_rate":16000, "input_num_channels":1,
        "output_audio_format":"pcm_s16le", "output_sample_rate":24000,
        "initial_state":{"screen":state},
        "tools":[
            {"type":"function","name":"render_screen","description":"Publish a complete interactive screen using the latest revision. Return the unchanged sections too.","parameters":schema},
            {"type":"function","name":"clear_screen","description":"Clear all visible sections only when explicitly requested. The user can Undo.",
                "parameters":{"type":"object","properties":{"revision":{"type":"integer"}},"required":["revision"],"additionalProperties":false}},
            {"type":"function","name":"undo_change","description":"Undo the most recent change when requested.",
                "parameters":{"type":"object","properties":{"revision":{"type":"integer"}},"required":["revision"],"additionalProperties":false}}
        ]
    })
}

impl Interaction {
    pub async fn open(shared: &Arc<Shared>, pending: Option<String>) -> Checked<Self> {
        let provider = shared
            .provider
            .as_ref()
            .ok_or("Live voice is off. Use the local examples.")?;
        let lease = shared
            .voice
            .clone()
            .try_acquire_owned()
            .map_err(|_| "Another device is using voice. End that conversation first.")?;
        #[cfg(not(test))]
        let url = ENDPOINT;
        #[cfg(test)]
        let url = provider.endpoint.as_str();
        let mut request = url.into_client_request().map_err(|_| NETWORK)?;
        let mut header = format!("Bearer {}", provider.key)
            .parse::<tokio_tungstenite::tungstenite::http::HeaderValue>()
            .map_err(|_| "Check your server’s Soniox configuration.")?;
        header.set_sensitive(true);
        request.headers_mut().insert("Authorization", header);
        let (socket, _) = timeout(Duration::from_secs(8), connect_async(request))
            .await
            .map_err(|_| NETWORK)?
            .map_err(|err| match err {
                tokio_tungstenite::tungstenite::Error::Http(reply) => {
                    unavailable(reply.status().as_u16())
                }
                _ => NETWORK,
            })?;
        let (sent_revision, state) = shared.context();
        let mut agent = Self {
            socket,
            ready: false,
            expires: Instant::now() + Duration::from_secs(12),
            microphone: pending.is_none(),
            received_audio: false,
            returned_audio: false,
            sound_present: false,
            hearing: false,
            meter: None,
            next_meter: Instant::now(),
            peak: 0,
            pending,
            sent_revision,
            refresh: None,
            next_sync: Instant::now(),
            text_times: VecDeque::new(),
            stopping: false,
            calls: Calls::default(),
            _lease: lease,
        };
        agent.send(create(&provider.voice, state)).await?;
        Ok(agent)
    }

    async fn write(&mut self, msg: Message) -> Checked<()> {
        timeout(Duration::from_secs(4), self.socket.send(msg))
            .await
            .map_err(|_| NETWORK)?
            .map_err(|_| NETWORK)
    }

    pub async fn send(&mut self, data: Value) -> Checked<()> {
        self.write(Message::Text(data.to_string().into())).await
    }

    // The phone gets every current frame immediately. Coalesce rapid taps
    // for Omnio, allowing 150 regular states and 20 typed requests per minute.
    // An explicit request always carries the latest screen before the text.
    pub fn screen_changed(&mut self) {
        self.refresh = Some(self.next_sync);
    }

    pub async fn sync(&mut self, shared: &Shared) -> Checked<()> {
        self.refresh = None;
        let (revision, content) = shared.context();
        if self.sent_revision != revision {
            self.send(json!({"type":"state","name":"screen","content":content}))
                .await?;
            self.next_sync = Instant::now() + Duration::from_millis(400);
            self.sent_revision = revision;
        }
        Ok(())
    }

    pub async fn user_text(&mut self, shared: &Shared, text: String) -> Checked<()> {
        let now = Instant::now();
        self.text_times
            .retain(|at| now.duration_since(*at) < Duration::from_secs(60));
        if self.text_times.len() >= 20 {
            return Err("Too many typed requests. Wait a moment before trying again.");
        }
        self.text_times.push_back(now);
        self.sync(shared).await?;
        self.send(json!({"type":"user_text","text":text})).await
    }

    pub async fn audio(&mut self, bytes: axum::body::Bytes) -> Checked<()> {
        if !self.microphone {
            return Err("Microphone input is disabled in a typed conversation.");
        }
        if !self.ready
            || self.stopping
            || bytes.is_empty()
            || bytes.len() > 8192
            || !bytes.len().is_multiple_of(2)
        {
            return Err("Expected a short, mono 16-bit recording.");
        }
        for sample in bytes.chunks_exact(2) {
            self.peak = self
                .peak
                .max(i16::from_le_bytes([sample[0], sample[1]]).unsigned_abs());
        }
        self.write(Message::Binary(bytes)).await?;
        if !self.received_audio {
            self.received_audio = true;
            println!("First microphone packet relayed.");
        }
        if self.peak > 160 && !self.sound_present {
            println!("Microphone signal detected.");
            self.sound_present = true;
        }
        if Instant::now() >= self.next_meter {
            self.meter = Some(json!({"type":"input_level","peak": self.peak}));
            self.next_meter = Instant::now() + Duration::from_millis(160);
            self.peak = 0;
        }
        Ok(())
    }

    pub fn input_level(&mut self) -> Option<Value> {
        self.meter.take()
    }

    pub async fn stop(&mut self) -> Checked<()> {
        if self.stopping {
            return Ok(());
        }
        self.stopping = true;
        self.refresh = None;
        self.expires = Instant::now() + Duration::from_secs(4);
        self.send(json!({"type":"stop"})).await
    }

    pub async fn next(&mut self) -> Checked<Option<Value>> {
        tokio::select! {
            _ = tokio::time::sleep_until(self.refresh.unwrap_or(self.expires)), if self.refresh.is_some() => Ok(None),
            _ = tokio::time::sleep_until(self.expires) => Err("The voice session ended. Start a new one when ready."),
            message = self.socket.next() => match message {
                Some(Ok(Message::Text(s))) if s.len() <= 512 * 1024 =>
                    serde_json::from_str(&s).map(Some).map_err(|_| "Unreadable voice response."),
                Some(Ok(Message::Ping(_) | Message::Pong(_))) => Ok(Some(Value::Null)),
                _ => Err(NETWORK),
            }
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Replacement {
    revision: u32,
    reply: String,
    plan: Plan,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Undo {
    revision: u32,
}

#[derive(Default)]
pub struct Calls {
    outcomes: HashMap<String, Value>,
}

impl Calls {
    pub fn handle(&mut self, shared: &Shared, msg: &Value) -> Checked<Value> {
        let id = msg["call_id"]
            .as_str()
            .filter(|s| !s.is_empty() && s.len() <= 256)
            .ok_or("Missing tool call ID.")?;
        if let Some(cached) = self.outcomes.get(id) {
            return Ok(cached.clone());
        }
        if self.outcomes.len() >= 128 {
            return Err("Start a new conversation to make more changes.");
        }
        let result = match self.execute(shared, msg) {
            Ok(revision) => {
                json!({"type":"tool_result", "call_id":id, "result":format!("Screen updated. Revision {revision}.")})
            }
            Err(message) => json!({"type":"tool_result","call_id":id,"error":message}),
        };
        self.outcomes.insert(id.to_owned(), result.clone());
        Ok(result)
    }

    fn execute(&self, shared: &Shared, msg: &Value) -> Checked<u32> {
        let bad = "Use the documented arguments and current screen revision.";
        let args = msg["arguments"]
            .as_str()
            .filter(|s| s.len() <= 24576)
            .ok_or(bad)?;
        let (revision, action, proposed) = match msg["name"].as_str() {
            Some("render_screen") => {
                let Replacement {
                    revision,
                    reply,
                    plan,
                } = serde_json::from_str(args).map_err(|_| bad)?;
                (
                    revision,
                    Action::Turn {
                        text: String::new(),
                    },
                    Some(Proposal { reply, plan }),
                )
            }
            Some("clear_screen") => {
                let clear: Undo = serde_json::from_str(args).map_err(|_| bad)?;
                (clear.revision, Action::Clear, None)
            }
            Some("undo_change") => {
                let undo: Undo = serde_json::from_str(args).map_err(|_| bad)?;
                (undo.revision, Action::Undo, None)
            }
            _ => return Err("That tool is unavailable."),
        };
        shared.change(&shared.id, revision, action, proposed)
    }
}

// Never forward provider diagnostics, configuration, authorization, or tool
// arguments to the phone. Only captions and PCM output enter the client.
pub fn caption(msg: &Value) -> Option<Value> {
    let kind = msg["type"].as_str()?;
    let index = msg["output_index"].as_u64();
    let text = |s: &Value| {
        s.as_str()
            .unwrap_or_default()
            .chars()
            .take(4096)
            .collect::<String>()
    };
    Some(match kind {
        "user_hearing" => {
            json!({"type":kind,"final":text(&msg["final"]),"nonfinal":text(&msg["nonfinal"])})
        }
        "user_input" => json!({"type":kind,"text":text(&msg["text"])}),
        "agent_output_start" | "agent_output_end" | "agent_output_cancel" => {
            json!({"type":kind,"output_index":index?})
        }
        "agent_output_text" | "agent_output_text_end" | "agent_output_heard" => {
            json!({"type":kind,"output_index":index?,"text":text(&msg["text"])})
        }
        "agent_output_audio" => {
            json!({"type":kind,"output_index":index?,"audio":msg["audio"].as_str()?})
        }
        _ => return None,
    })
}

impl Interaction {
    pub async fn handle(&mut self, shared: &Shared, msg: Value) -> Checked<Option<Value>> {
        let kind = msg["type"].as_str().unwrap_or_default();
        match kind {
            "interaction_ready" if !self.ready && !self.stopping => {
                if msg["input_format"] != "pcm_s16le"
                    || msg["input_sample_rate"] != 16000
                    || msg["input_num_channels"] != 1
                    || msg["output_format"] != "pcm_s16le"
                    || msg["output_sample_rate"] != 24000
                {
                    return Err("The voice service selected an unsupported audio format.");
                }
                println!("Soniox accepted audio settings.");
                self.ready = true;
                self.expires = Instant::now() + LIMIT + Duration::from_secs(3);
                if let Some(text) = self.pending.take() {
                    self.user_text(shared, text).await?;
                } else {
                    self.sync(shared).await?;
                }
                Ok(Some(json!({"type":"ready","inHz":16000,"outHz":24000})))
            }
            "error" => Err(provider_error(&msg)),
            "interaction_ended" => Ok(Some(json!({"type":"ended"}))),
            _ if self.stopping => Ok(None),
            _ if !self.ready => Ok(None),
            "tool_call" => {
                let result = self.calls.handle(shared, &msg)?;
                self.send(result).await?;
                Ok(None)
            }
            "state_rejected" => Err(
                "Voice lost track of this screen. Your changes are safe. Start a new conversation.",
            ),
            "message_rejected" => Err("Soniox declined an update. The screen is still available."),
            "user_text_rejected" => Ok(Some(
                json!({"type":"error","message":"Soniox declined the text. Try a shorter request in a moment."}),
            )),
            "user_hearing"
                if !self.hearing
                    && (msg["final"].as_str().is_some_and(|s| !s.is_empty())
                        || msg["nonfinal"].as_str().is_some_and(|s| !s.is_empty())) =>
            {
                self.hearing = true;
                println!("Soniox returned a speech caption.");
                Ok(caption(&msg))
            }
            "agent_output_audio" if !self.returned_audio => {
                self.returned_audio = true;
                println!("First response audio received.");
                Ok(caption(&msg))
            }
            _ => Ok(caption(&msg)),
        }
    }
}
