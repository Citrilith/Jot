//! Public settings for the opt-in native JotWire demo. Only the command
//! line can select Rust input. A manifest never names executable code.
use crate::{project::Project, Options, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Config {
    transport: String,
    pub bundle_id: String,
    port: u16,
    port_variable: String,
    pub screen: String,
    pub resource: String,
    layout: String,
    storage: String,
    collection: String,
    lists: Vec<String>,
    edits: Vec<String>,
    fields: BTreeMap<String, Field>,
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

fn unique(keys: &[String]) -> bool {
    let mut known = BTreeSet::new();
    keys.iter().all(|s| key(s) && known.insert(s))
}

pub fn parse(value: &Value) -> std::result::Result<Config, String> {
    let w: Config =
        serde_json::from_value(value.clone()).map_err(|e| format!("Invalid wire settings. {e}"))?;
    if w.transport != "loopback-demo-v1"
        || w.port == 0
        || !w.port_variable.ends_with("_PORT")
        || !w
            .port_variable
            .bytes()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == b'_')
    {
        return Err("Use wire.transport loopback-demo-v1, a nonzero port and a portVariable ending in _PORT.".into());
    }
    if !w.bundle_id.contains('.')
        || w.bundle_id.len() > 155
        || w.bundle_id.contains('_')
        || !w.bundle_id.split('.').all(key)
    {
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
