//! The account and event in a resume request are a consistency check only.
//! Return the account authenticated by the server, never the caller's input.
use super::Remembered;
use axum::http::{header, HeaderMap};
use serde::Deserialize;
use std::time::SystemTime;

pub const NATIVE_SESSION: &str = "native-v1";

/// Native credentials travel only on the dedicated HTTPS transport. Browser
/// cookies and origins must not select this response containing a secret.
pub fn is_native_session(headers: &HeaderMap) -> bool {
    let mut kinds = headers.get_all("x-jotwire-session").iter();
    kinds.next().is_some_and(|value| value == NATIVE_SESSION)
        && kinds.next().is_none()
        && !headers.contains_key(header::ORIGIN)
        && !headers.contains_key(header::COOKIE)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DeviceRequest {
    pub session_id: String,
    account: String,
    event: String,
}

impl DeviceRequest {
    pub fn verify<'a>(
        &self,
        store: &'a Remembered,
        event: &str,
        secret: &str,
        kind: &str,
        now: SystemTime,
    ) -> Option<&'a str> {
        let id = store.resolve(&self.session_id, secret, kind, now)?;
        (self.account == id && self.event == event).then_some(id)
    }
}
