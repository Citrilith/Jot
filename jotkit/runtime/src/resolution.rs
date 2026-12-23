//! One three-way comparison for the offline policy and compiled screen actions.
//! Field names are the declared record keys. Collections and nested records are
//! indivisible fields. An identity mismatch is never a selectable edit.
use serde::{de::DeserializeOwned, Serialize};
use serde_json::{to_value, Value};
use std::collections::BTreeSet;

struct Review {
    merged: Value,
    conflicts: BTreeSet<String>,
}

fn review<T: Serialize>(base: &T, local: &T, shared: &T) -> Option<Review> {
    let base = to_value(base).ok()?;
    let local = to_value(local).ok()?;
    let mut merged = to_value(shared).ok()?;
    let fields = base.as_object()?;
    let mine = local.as_object()?;
    let latest = merged.as_object_mut()?;
    if fields.len() != mine.len() || fields.len() != latest.len() {
        return None;
    }
    let mut conflicts = BTreeSet::new();
    for (key, original) in fields {
        let edited = mine.get(key)?;
        let remote = latest.get_mut(key)?;
        if key == "id" && (edited != original || remote != original) {
            return None;
        }
        if edited == original || edited == remote {
            continue;
        }
        if remote == original {
            *remote = edited.clone();
        } else {
            conflicts.insert(key.clone());
        }
    }
    Some(Review { merged, conflicts })
}

/// Overlapping fields in stable name order. Resolution also checks identity.
pub fn wire_conflicts<T: Serialize>(base: &T, local: &T, shared: &T) -> Vec<String> {
    review(base, local, shared)
        .map(|r| r.conflicts.into_iter().collect())
        .unwrap_or_default()
}

/// Resolve only with one decision per overlap. Unknown, duplicate or obsolete
/// choices fail even if the other fields could be merged automatically.
pub fn wire_resolve<T: Serialize + DeserializeOwned>(
    base: &T,
    local: &T,
    shared: &T,
    keep_local: &[String],
    use_shared: &[String],
) -> Option<T> {
    let Review {
        mut merged,
        mut conflicts,
    } = review(base, local, shared)?;
    if keep_local.len() + use_shared.len() != conflicts.len() {
        return None;
    }
    for key in keep_local.iter().chain(use_shared) {
        if !conflicts.remove(key) {
            return None;
        }
    }
    if !keep_local.is_empty() {
        let mine = to_value(local).ok()?;
        for key in keep_local {
            merged[key] = mine[key].clone();
        }
    }
    serde_json::from_value(merged).ok()
}
