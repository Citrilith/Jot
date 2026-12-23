//! Shared HTTPS, request policy and local account authentication for JotWire.
//! Applications own identity mapping, authorization and persistent event data.
#![forbid(unsafe_code)]

pub mod auth;
pub mod guard;
pub mod origin;
pub mod tls;
