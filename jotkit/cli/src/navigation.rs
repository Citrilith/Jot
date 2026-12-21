//! Optional navigation for a local Apple host. The model still owns all actions.
use crate::{project::Project, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Navigation {
    pub title: String,
    root: String,
    #[serde(default)]
    replace: Vec<String>,
    #[serde(default)]
    routes: Vec<Route>,
    #[serde(default)]
    menu: Vec<Item>,
    menu_title: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Route {
    id: String,
    parent: Option<String>,
    title: String,
    back: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Item {
    part: String,
    title: String,
    icon: Option<String>,
    #[serde(default)]
    shortcut: bool,
}

fn label(value: &str, field: &str) -> std::result::Result<(), String> {
    if value.trim().is_empty() || value.chars().any(char::is_control) {
        return Err(format!(
            "Use a nonempty, single-line label for navigation.{field}."
        ));
    }
    Ok(())
}

fn key(value: &str, field: &str) -> std::result::Result<(), String> {
    if value.is_empty()
        || !value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_./-".contains(&b))
    {
        return Err(format!("Invalid navigation.{field} {value:?}. Use a name made of letters, digits, underscores, slashes, dots or dashes."));
    }
    Ok(())
}

pub fn parse(value: &Value) -> std::result::Result<Navigation, String> {
    let nav: Navigation = serde_json::from_value(value.clone())
        .map_err(|error| format!("Invalid navigation settings. {error}"))?;
    label(&nav.title, "title")?;
    key(&nav.root, "root")?;
    if let Some(title) = &nav.menu_title {
        label(title, "menuTitle")?;
    }
    let mut parents = BTreeMap::new();
    for route in &nav.routes {
        key(&route.id, "routes.id")?;
        key(&route.back, "routes.back")?;
        label(&route.title, "routes.title")?;
        let parent = route.parent.as_ref().unwrap_or(&nav.root);
        if route.id == nav.root || parents.insert(&route.id, parent).is_some() {
            return Err(format!(
                "Duplicate navigation route {:?}. Give the root and each route a distinct ID.",
                route.id
            ));
        }
    }
    // Validate each chain once, without recursing through untrusted input.
    let mut connected = BTreeSet::from([&nav.root]);
    for start in parents.keys() {
        let mut id = *start;
        let mut path = BTreeSet::new();
        while !connected.contains(id) {
            if !path.insert(id) {
                return Err(format!(
                    "Navigation cycle at {id:?}. Each parent chain must end at {:?}.",
                    nav.root
                ));
            }
            id = parents.get(id).ok_or_else(|| {
                format!("Unknown navigation parent {id:?} on the path from {start:?}.")
            })?;
        }
        connected.extend(path);
    }
    let mut parts = BTreeSet::new();
    for part in &nav.replace {
        key(part, "replace")?;
        if !parts.insert(part) {
            return Err(format!("Duplicate part {part:?} in navigation.replace."));
        }
    }
    parts.clear();
    for item in &nav.menu {
        key(&item.part, "menu.part")?;
        label(&item.title, "menu.title")?;
        if let Some(icon) = &item.icon {
            key(icon, "menu.icon")?;
        }
        if !parts.insert(&item.part) {
            return Err(format!(
                "Duplicate part {:?} in navigation.menu.",
                item.part
            ));
        }
    }
    Ok(nav)
}

pub fn load(project: &Project) -> Result<Option<Vec<u8>>> {
    Ok(project
        .navigation
        .as_ref()
        .map(serde_json::to_vec)
        .transpose()?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn nested_routes_and_menu_defaults() {
        let nav = parse(&json!({
            "title":"Music", "root":"Home",
            "routes":[{"id":"Edit","title":"Edit","parent":"Album","back":"done"},
                      {"id":"Album","title":"Album","back":"home"}],
            "menu":[{"title":"Albums","part":"albums"}]
        }))
        .unwrap();
        let output = serde_json::to_value(nav).unwrap();
        assert_eq!(output["menu"][0]["shortcut"], false);
        assert_eq!(output["replace"], json!([]));
    }

    #[test]
    fn broken_route_graphs_and_ambiguous_controls_fail_before_packaging() {
        let base = json!({"title":"Music", "root":"Home",
            "routes":[{"id":"A","title":"Albums","back":"home"},
                      {"id":"B","title":"Edit","parent":"A","back":"done"}]});
        for (path, value, expected) in [
            ("/routes/0/id", "Home", "Duplicate"),
            ("/routes/1/id", "A", "Duplicate"),
            ("/routes/1/parent", "B", "cycle"),
            ("/routes/1/parent", "Missing", "Unknown"),
            ("/routes/1/back", "", "back"),
            ("/title", "  ", "title"),
        ] {
            let mut bad = base.clone();
            *bad.pointer_mut(path).unwrap() = json!(value);
            assert!(parse(&bad).err().unwrap().contains(expected));
        }
        let mut bad = base;
        bad["routes"][0]["parent"] = json!("B");
        assert!(parse(&bad).err().unwrap().contains("cycle"));
        bad["routes"] = json!([]);
        bad["menu"] = json!([{"part":"add","title":"One"},{"part":"add","title":"Two"}]);
        assert!(parse(&bad).err().unwrap().contains("Duplicate"));
        bad["menu"] = json!([{"part":"add","title":"One","shortuct":true}]);
        assert!(parse(&bad).err().unwrap().contains("shortuct"));
    }
}
