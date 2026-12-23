//! Local Jot screens share one transactional model across native and WebAssembly hosts.
//! Markup and scripts are compiled before delivery. The host sends only active event handles.
mod forms;
mod frame;
mod host;
mod interactions;
#[cfg(feature = "observe-preview")]
pub mod outbox;
mod resolution;
pub mod resource;
mod session;
mod validation;
mod wire;

pub use host::{run_endpoint, run_stdio, Endpoint, HostRegistry, Registry};
pub use resolution::{wire_conflicts, wire_resolve};
pub use serde;
use serde::{de::DeserializeOwned, Serialize};
pub use serde_json::{self, json, Value};
pub use session::{PreparedUpdate, Session, SessionGroup, SessionScope};
use unicode_segmentation::UnicodeSegmentation;
pub use wire::WireStatus;

#[derive(Debug, Clone, Serialize)]
pub struct Fault {
    pub code: &'static str,
    pub detail: Value,
}

impl Fault {
    pub fn new(code: &'static str, detail: impl Into<Value>) -> Self {
        Self {
            code,
            detail: detail.into(),
        }
    }

    pub fn unknown(name: &str) -> Self {
        Self::new("unknown-handler", name)
    }

    pub fn application(error: impl Serialize) -> Self {
        Self::new(
            "action-failed",
            serde_json::to_value(error).unwrap_or(Value::Null),
        )
    }
}

/// A generated model or a hand-written Rust implementation.
/// Use owned, cloneable values. External effects belong to the host after commit.
pub trait Model: Default + Clone + Serialize + DeserializeOwned {
    /// Carry surviving in-memory owners across a screen remount or a snapshot restore.
    /// Cold start and a full application reset always start fresh.
    fn retain(&mut self, _previous: &Self, _mount: Mount) {}
    const SCHEMA: &'static str;
    /// A root with session stores waits for the host to establish its owner.
    const REQUIRES_SESSION: bool = false;
    /// Host inputs are read-only to Jot. Replace the entire set or reject it.
    fn replace_props(&mut self, _values: Value) -> Result<(), Fault> {
        Err(Fault::new(
            "no-props",
            "This screen declares no host inputs.",
        ))
    }
    fn waiting_for_props(&self) -> bool {
        false
    }
    /// A trusted host can replace the delivery state of a declared session
    /// resource. Generated fields are transient and scoped to this owner.
    fn replace_wire_status(&mut self, resource: &str, _status: WireStatus) -> Result<(), Fault> {
        Err(Fault::new("unknown-wire-resource", resource))
    }
    fn render(&self) -> Result<Value, Fault>;
    /// Discover asynchronous dependencies while building a candidate frame.
    /// Transports only receive the requests of a successfully published frame.
    fn render_with(&self, _reads: &mut resource::Reads) -> Result<Value, Fault> {
        self.render()
    }
    /// The runtime owns a candidate model while constructing a frame. A
    /// generated component tree may reconcile its private, keyed instances
    /// here. Plain models retain the original read-only rendering contract.
    fn render_frame(&mut self, reads: &mut resource::Reads) -> Result<Value, Fault> {
        self.render_with(reads)
    }
    fn call(&mut self, name: &str, args: &[Value]) -> Result<(), Fault>;
    /// Drain local JotWire intents staged by a synchronous action. Keep this
    /// transient buffer out of snapshots. The host only sees an intent after
    /// the entire candidate frame has passed validation.
    fn take_wire(&mut self) -> Vec<Value> {
        Vec::new()
    }
    /// A press or valid submit can stage one service write instead of completing
    /// immediately. No I/O takes place while the candidate is being validated.
    fn launch(&mut self, name: &str, args: &[Value]) -> Result<Option<resource::Mutation>, Fault> {
        self.call(name, args)?;
        Ok(None)
    }
    /// Continue only the originating action. The runtime owns the write token,
    /// method, continuation name and local variables across suspension.
    fn resume(
        &mut self,
        name: &str,
        _locals: &Value,
        _reply: resource::WriteReply,
    ) -> Result<(), Fault> {
        Err(Fault::unknown(name))
    }
    fn bind(&mut self, name: &str, _value: Value) -> Result<(), Fault> {
        Err(Fault::unknown(name))
    }
    /// Compiled custom validators are pure. The host receives the typed error as JSON.
    fn validate_field(&self, name: &str, _value: Value) -> Result<(), Fault> {
        Err(Fault::unknown(name))
    }
    fn validate(&self) -> Result<(), Fault> {
        Ok(())
    }
}

/// App stores survive all three transitions. Identity changes end both shorter scopes.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Mount {
    Restore,
    Screen,
    Identity,
}

/// Construct one view object by moving its child values into the map.
/// Serializing a completed subtree again for each ancestor is unnecessary.
pub fn object<const N: usize>(entries: [(&str, Value); N]) -> Value {
    Value::Object(
        entries
            .into_iter()
            .map(|(key, value)| (key.to_owned(), value))
            .collect(),
    )
}

pub fn decode<T: DeserializeOwned>(value: Value) -> Result<T, Fault> {
    serde_json::from_value(value).map_err(|e| Fault::new("type-mismatch", e.to_string()))
}

pub fn arg<T: DeserializeOwned>(args: &[Value], index: usize) -> Result<T, Fault> {
    let value = args
        .get(index)
        .ok_or_else(|| Fault::new("missing-argument", index))?;
    decode(value.clone())
}

pub fn length(text: &str) -> i32 {
    text.graphemes(true).count() as i32
}

/// A null reference contributes empty text. Data never becomes markup.
pub fn text(value: Value) -> Result<String, Fault> {
    match value {
        Value::String(s) => Ok(s),
        Value::Null => Ok(String::new()),
        Value::Bool(b) => Ok(b.to_string()),
        Value::Number(n) => Ok(n.to_string()),
        _ => Err(Fault::new("invalid-text", "Choose a scalar field.")),
    }
}
