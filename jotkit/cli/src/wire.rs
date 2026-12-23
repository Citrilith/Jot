//! Public settings for the opt-in native JotWire host. Only the command
//! line can select Rust input. A manifest never names executable code.
use crate::{project::Project, Options, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Config {
    transport: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    origin: Option<String>,
    // A private trust anchor must be an explicit build input, never a
    // path loaded from a manifest or a certificate chosen by the server.
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    ca_certificate: Option<String>,
    pub bundle_id: String,
    #[serde(default)]
    port: u16,
    #[serde(default)]
    port_variable: String,
    pub screen: String,
    pub resource: String,
    layout: String,
    storage: String,
    collection: String,
    lists: Vec<String>,
    edits: Vec<String>,
    fields: BTreeMap<String, Field>,
    #[serde(skip_serializing_if = "Option::is_none")]
    server_views: Option<ServerViews>,
    title: String,
    symbol: String,
    subtitle: String,
    headline: String,
    detail: String,
    accounts: Vec<Account>,
    #[serde(default)]
    symbols: BTreeMap<String, String>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct ServerViews {
    root: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    updates: Option<UpdateMode>,
    actions: Vec<String>,
    inputs: Vec<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum UpdateMode {
    Automatic,
    Notify,
}

impl ServerViews {
    fn valid(&self) -> bool {
        self.root.strip_prefix('/').is_some_and(key)
            && unique(&self.actions)
            && unique(&self.inputs)
            && !self
                .actions
                .iter()
                .any(|a| matches!(a.as_str(), "login" | "logout"))
            && !self.inputs.iter().any(|a| {
                matches!(
                    a.as_str(),
                    "password" | "account" | "csrf" | "request" | "version" | "id"
                )
            })
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Account {
    id: String,
    name: String,
    organizer: bool,
    label: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Field {
    #[serde(skip_serializing_if = "Option::is_none")]
    values: Option<Vec<Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    max_length: Option<u16>,
}

fn key(s: &str) -> bool {
    (1..=64).contains(&s.len())
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_-".contains(&c))
}

pub(crate) fn valid_bundle_id(id: &str) -> bool {
    id.contains('.') && id.len() <= 155 && !id.contains('_') && id.split('.').all(key)
}

fn unique(keys: &[String]) -> bool {
    let mut known = BTreeSet::new();
    keys.iter().all(|s| key(s) && known.insert(s))
}

// Share the parser without linking the server's TLS stack into the CLI.
#[path = "../../wire-server/src/origin.rs"]
pub(crate) mod origin;
use origin::origin_valid;

const ORIGIN_ERROR: &str = "Use an HTTPS wire origin like https://example.org:4433 with a lowercase host, no credentials, path, query or fragment.";

pub fn parse(value: &Value) -> std::result::Result<Config, String> {
    let w: Config =
        serde_json::from_value(value.clone()).map_err(|e| format!("Invalid wire settings. {e}"))?;
    if w.server_views.as_ref().is_some_and(|v| !v.valid()) {
        return Err("Use a single path like /screens and distinct approved actions and input names in wire.serverViews. The app manages authentication and request IDs.".into());
    }
    if w.transport == "https-v1" {
        if !w.origin.as_deref().is_some_and(origin_valid) {
            return Err(ORIGIN_ERROR.into());
        }
        if value.get("port").is_some() || value.get("portVariable").is_some() {
            return Err(
                "Set the HTTPS port in wire.origin and remove the demo port and portVariable."
                    .into(),
            );
        }
    } else if w.transport != "loopback-demo-v1"
        || w.origin.is_some()
        || w.port == 0
        || !w.port_variable.ends_with("_PORT")
        || !w
            .port_variable
            .bytes()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == b'_')
    {
        return Err("Use wire.transport https-v1 with an origin, or loopback-demo-v1 with a nonzero port and portVariable ending in _PORT.".into());
    }
    if !valid_bundle_id(&w.bundle_id) {
        return Err("Use a dotted Apple bundle identifier for wire.bundleId.".into());
    }
    if !key(&w.screen)
        || !key(&w.storage)
        || !key(&w.layout)
        || !key(&w.collection)
        || !w
            .resource
            .split_once('.')
            .is_some_and(|(a, b)| key(a) && key(b))
    {
        return Err(
            "Check wire.screen, storage, layout, collection and the store.resource name.".into(),
        );
    }
    if w.edits.is_empty()
        || !unique(&w.edits)
        || !unique(&w.lists)
        || w.lists.contains(&w.collection)
    {
        return Err("Use distinct names for wire.edits and for each collection or list.".into());
    }
    let mut accounts = BTreeSet::new();
    if w.accounts.is_empty()
        || !w.accounts.iter().all(|a| {
            key(&a.id)
                && accounts.insert(a.id.to_ascii_lowercase())
                && !a.name.trim().is_empty()
                && !a.label.trim().is_empty()
        })
    {
        return Err("Give each wire.accounts profile a unique ID, name and label.".into());
    }
    if w.fields.is_empty() {
        return Err("Declare the offline field allowlist in wire.fields.".into());
    }
    for (name, field) in &w.fields {
        let valid = match (&field.values, field.max_length) {
            (None, Some(n)) => n > 0,
            (Some(values), None) if !values.is_empty() => {
                let mut seen = BTreeSet::new();
                values.iter().all(|v| seen.insert(v.to_string()))
                    && (values
                        .iter()
                        .all(|v| v.as_str().is_some_and(|s| !s.trim().is_empty()))
                        || values.iter().all(|v| {
                            v.as_i64()
                                .is_some_and(|n| n.unsigned_abs() <= 9007199254740991)
                        }))
            }
            _ => false,
        };
        if !key(name) || matches!(name.as_str(), "id" | "version") || !valid {
            return Err(format!("Invalid wire.fields.{name}. Use a positive maxLength or unique string or integer values. The host supplies id and version."));
        }
    }
    Ok(w)
}

impl Config {
    pub fn remote(&self) -> bool {
        self.transport == "https-v1"
    }
}

pub fn configure(project: &mut Project, opts: &Options) -> Result<()> {
    if opts.wire_origin.is_none() && opts.wire_ca.is_none() {
        return Ok(());
    }
    let wire = project
        .wire
        .as_mut()
        .ok_or("Declare wire in the project manifest first.")?;
    if let Some(origin) = &opts.wire_origin {
        if !origin_valid(origin) {
            return Err(ORIGIN_ERROR.into());
        }
        wire.transport = "https-v1".into();
        wire.origin = Some(origin.clone());
        wire.port = 0;
        wire.port_variable.clear();
    }
    if let Some(path) = &opts.wire_ca {
        if !wire.remote() {
            return Err("--wire-ca needs an HTTPS wire origin.".into());
        }
        let pem = project.inputs.read(path)?;
        let error = "Use one public PEM CA certificate for --wire-ca. Never supply a private key.";
        let encoded = pem
            .trim()
            .strip_prefix("-----BEGIN CERTIFICATE-----")
            .and_then(|s| s.strip_suffix("-----END CERTIFICATE-----"))
            .ok_or(error)?;
        let encoded = encoded.split_ascii_whitespace().collect::<String>();
        if encoded.len() > 65536 || encoded.is_empty() || STANDARD.decode(&encoded).is_err() {
            return Err(error.into());
        }
        // Check the same bytes that we bundle. Never re-open the path.
        use std::{
            io::Write,
            process::{Command, Stdio},
        };
        let mut openssl = Command::new("/usr/bin/openssl")
            .args(["x509", "-noout", "-text", "-checkend", "0"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?;
        openssl.stdin.take().unwrap().write_all(pem.as_bytes())?;
        let output = openssl.wait_with_output()?;
        let text = String::from_utf8_lossy(&output.stdout);
        let mut lines = text.lines();
        let ca = lines.any(|line| line.trim().starts_with("X509v3 Basic Constraints:"))
            && lines
                .next()
                .is_some_and(|line| line.trim().split(',').next() == Some("CA:TRUE"));
        if !output.status.success() || !ca {
            return Err(error.into());
        }
        wire.ca_certificate = Some(encoded);
    }
    Ok(())
}

/// The policy is explicitly trusted in the same way as compiling a local
/// Rust crate. Do not discover or include Rust during check or web builds.
pub fn policy(project: &Project, opts: &Options) -> Result<Option<String>> {
    if !matches!(opts.target.as_str(), "ios-sim-app" | "ios-project") {
        return Ok(None);
    }
    match (&project.wire, &opts.wire_policy) {
        (None, None) => Ok(None),
        (None, Some(_)) => Err("Declare wire in the project manifest before using --wire-policy.".into()),
        (Some(_), None) => Err("This iOS app needs a trusted Rust policy. Pass --wire-policy path/to/policy.rs and omit --persist.".into()),
        (Some(_), Some(file)) => {
            if !project.is_entry() || project.profile != "local" || !file.extension().is_some_and(|s| s=="rs") {
                return Err("Build the project's local main.jot with a trusted Rust .rs policy.".into());
            }
            Ok(Some(project.inputs.read(file)?))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn screen_capabilities_are_local_and_restricted() {
        let mut views = ServerViews {
            root: "/desk".into(),
            updates: None,
            actions: vec!["book".into()],
            inputs: vec!["name".into()],
        };
        let mut json = serde_json::to_value(&views).unwrap();
        assert!(json.get("updates").is_none());
        for mode in ["notify", "automatic", "invalid"] {
            json["updates"] = mode.into();
            assert_eq!(
                serde_json::from_value::<ServerViews>(json.clone()).is_ok(),
                mode != "invalid"
            );
        }
        assert!(views.valid());
        for path in [
            "//elsewhere",
            "https://other.test",
            "/../",
            "/root?x",
            "/%2f",
        ] {
            views.root = path.into();
            assert!(!views.valid());
        }
        views.root = "/desk".into();
        views.actions.push("book".into());
        assert!(!views.valid());
        views.actions = vec!["login".into()];
        assert!(!views.valid());
        views.actions.clear();
        views.inputs.push("password".into());
        assert!(!views.valid());
    }
    #[test]
    fn remote_only_accepts_exact_https_authorities() {
        for good in [
            "https://app.test",
            "https://127.0.0.1:4433",
            "https://[::1]:4433",
        ] {
            assert!(origin_valid(good), "{good}");
        }
        for bad in [
            "http://host",
            "https://",
            "https://user@a.test",
            "https://user:password@host:443",
            "https://host/",
            "https://host?secret",
            "https://host#x",
            "https://host:0",
            "https://host:099",
            "https://host:65536",
            "https://A.test",
            "https://127.1",
            "https://0x7f000001",
            "https://host%2fother",
            "https://bad_host",
            "https://host.",
            "https://a.test\\@b.test",
        ] {
            assert!(!origin_valid(bad), "{bad}");
        }
    }
}
