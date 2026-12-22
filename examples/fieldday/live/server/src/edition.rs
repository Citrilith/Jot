//! The server owns the template, HTML and POST policy. The only input from the
//! database is one authenticated snapshot, already projected for its owner.
mod html;

use crate::{festival::HOURS, Result, BUSY, MISSING};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{ErrorKind, Read},
    path::{Path, PathBuf},
};

fn read(root: &Path, name: &str) -> Result<String> {
    let path = root.join(name);
    let meta = path.symlink_metadata().map_err(|_| BUSY)?;
    if !meta.is_file() || meta.len() > 131072 {
        return Err(BUSY);
    }
    let mut data = String::new();
    fs::File::open(path)
        .and_then(|file| file.take(131073).read_to_string(&mut data))
        .map_err(|_| BUSY)?;
    if data.len() > 131072 || data.trim().is_empty() {
        return Err(BUSY);
    }
    Ok(data)
}

fn optional(root: &Path, name: &str) -> Result<Option<String>> {
    match root.join(name).symlink_metadata() {
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(_) => Err(BUSY),
        Ok(_) => read(root, name).map(Some),
    }
}

// Resolve the selector once per request so an atomic swap cannot mix the
// stylesheet of one edition with the layout of another. Only direct, real
// children of the private directory are eligible.
pub(super) fn active(root: &Path) -> Result<PathBuf> {
    let Some(choice) = optional(root, "edition.txt")? else {
        return Ok(root.to_owned());
    };
    let name = choice.trim();
    if !(1..=64).contains(&name.len())
        || !name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
    {
        return Err(BUSY);
    }
    let dir = root.join(name);
    if !dir.symlink_metadata().map_err(|_| BUSY)?.is_dir()
        || dir.canonicalize().map_err(|_| BUSY)? != dir
    {
        return Err(BUSY);
    }
    Ok(dir)
}

fn list<'a>(value: &'a Value, key: &str) -> &'a [Value] {
    value[key].as_array().map_or(&[], Vec::as_slice)
}

fn project(
    page: &str,
    selected: u32,
    filter: &str,
    board: Option<&Value>,
    https: bool,
    notice: &str,
) -> Result<Value> {
    let mut data = json!({
        "notice": notice, "page": page, "https": https,
        "accounts": [
            {"value":"desk","label":"Organizer"}, {"value":"studio","label":"Studio"},
            {"value":"mira","label":"Mira"}, {"value":"rowan","label":"Rowan"}
        ]
    });
    let Some(board) = board else { return Ok(data) };
    let staff = board["organizer"] == true;
    data["name"] = board["name"].clone();
    data["staff"] = json!(staff);
    let raw = list(board, "events");
    let mut events = Vec::new();
    for item in raw {
        let id = item["id"].as_u64().ok_or(BUSY)?;
        let mut e = item.clone();
        let left = item["seats"]
            .as_u64()
            .ok_or(BUSY)?
            .saturating_sub(item["taken"].as_u64().ok_or(BUSY)?);
        e["canBook"] = json!(item["open"] == true && left > 0);
        e["status"] = json!(if item["open"] != true {
            "On hold".into()
        } else {
            match left {
                0 => "Sold out".into(),
                1 => "1 spot left".into(),
                n => format!("{n} spots left"),
            }
        });
        for route in ["organizer", "reserve", "edit"] {
            e[format!("{route}Url")] = json!(format!("/desk?page={route}&id={id}"));
        }
        events.push(e);
    }
    events.sort_by_key(|e| {
        HOURS
            .iter()
            .position(|&s| e["time"] == s)
            .unwrap_or(usize::MAX)
    });
    let current = if selected == 0 {
        events.first()
    } else {
        events.iter().find(|e| e["id"] == selected)
    };
    let submitted = &board["submitted"];
    if matches!(page, "reserve" | "organizer" | "edit" | "create") {
        let mut item = if page == "create" {
            json!({"id":0,"title":"","place":"","time":"9:00 AM","kind":"Workshop","seats":12,"detail":"","version":0})
        } else {
            current.ok_or(MISSING)?.clone()
        };
        if page == "organizer" {
            let search = board["search"].as_str().unwrap_or("").trim();
            let term = search.to_lowercase();
            data["search"] = json!(search);
            let guests: Vec<_> = list(board, "tickets")
                .iter()
                .filter(|t| t["session"] == item["id"])
                .filter(|t| {
                    term.is_empty()
                        || ["name", "email"]
                            .iter()
                            .any(|k| t[*k].as_str().unwrap_or("").to_lowercase().contains(&term))
                        || format!("fd-{}", t["id"]).contains(&term)
                })
                .collect();
            data["guests"] = json!(guests);
            data["hasGuests"] = json!(!guests.is_empty());
            data["attendance"] = json!(format!(
                "{} of {} checked in",
                item["arrived"], item["taken"]
            ));
        }
        data["stale"] = json!(false);
        if page == "reserve" {
            data["registrant"] = json!(submitted["name"].as_str().unwrap_or_default());
            data["email"] = json!(submitted["email"].as_str().unwrap_or_default());
        } else if matches!(page, "edit" | "create") {
            if submitted.is_object() {
                data["stale"] = json!(submitted["version"] != item["version"]);
                for key in ["title", "place", "detail", "time", "seats", "version"] {
                    item[key] = submitted[key].clone();
                }
                item["kind"] = submitted["category"].clone();
            }
            item["size"] = json!(item["seats"].as_u64().ok_or(BUSY)?.to_string());
            let choices = |values: &[&str]| {
                json!(values
                    .iter()
                    .map(|s| json!({"value":s,"label":s}))
                    .collect::<Vec<_>>())
            };
            data["hours"] = choices(HOURS);
            data["sizes"] = choices(&["1", "6", "12", "24", "60", "120"]);
            data["categories"] = choices(&["Music", "Workshop", "Outdoors"]);
            data["editorUrl"] = json!(if page == "create" {
                "/desk/create"
            } else {
                "/desk/edit"
            });
        }
        data["item"] = item;
    }
    if page == "tickets" {
        let mut passes = Vec::new();
        for ticket in list(board, "tickets") {
            let Some(session) = raw.iter().find(|e| e["id"] == ticket["session"]) else {
                return Err(BUSY);
            };
            let mut pass = ticket.clone();
            let id = pass["id"].as_u64().ok_or(BUSY)?;
            pass["code"] = json!(format!("FD-{id}"));
            pass["session"] = session.clone();
            pass["confirm"] = json!(id == selected as u64);
            pass["cancelUrl"] = json!(format!("/desk?page=tickets&id={id}"));
            passes.push(pass);
        }
        data["hasPasses"] = json!(!passes.is_empty());
        data["passes"] = json!(passes);
    }
    data["filters"] = json!(["All", "Outdoors", "Workshop", "Music"].map(|kind| json!({
        "id":kind,"active":filter==kind || (filter.is_empty() && kind=="All"),
        "url":format!("/desk?page=program&filter={kind}")
    })));
    if page == "program" && !matches!(filter, "" | "All") {
        events.retain(|e| e["kind"] == filter);
    }
    data["hasEvents"] = json!(!events.is_empty());
    data["events"] = json!(events);
    Ok(data)
}

pub(super) struct Page {
    directory: PathBuf,
    source: String,
    document: Value,
}

pub(super) fn render(
    root: &Path,
    page: &str,
    selected: u32,
    filter: &str,
    board: Option<&Value>,
    https: bool,
    notice: &str,
) -> Result<Page> {
    let directory = active(root)?;
    let source = read(&directory, "page.jot")?;
    let data = project(page, selected, filter, board, https, notice)?;
    let doc = jot_server_views::render(&source, &data).map_err(|_err| {
        #[cfg(debug_assertions)]
        eprintln!("Fieldday template: {_err:?}");
        BUSY
    })?;
    Ok(Page {
        directory,
        source,
        document: doc,
    })
}

impl Page {
    pub(super) fn html(&self, csrf: &str) -> Result<String> {
        html::document(&self.document, &read(&self.directory, "page.css")?, csrf)
    }

    pub(super) fn native(self, path: &str) -> Result<Value> {
        let style = optional(&self.directory, "native.json")?.unwrap_or_else(|| "{}".into());
        let styles: Value = serde_json::from_str(&style).map_err(|_| BUSY)?;
        let Some(parts) = styles.as_object() else {
            return Err(BUSY);
        };
        if !parts.values().all(Value::is_object) {
            return Err(BUSY);
        }
        // The layout revision deliberately excludes account and event data.
        // It is not a cache validator for the personalized document.
        let mut hash = Sha256::new();
        hash.update((self.source.len() as u64).to_be_bytes());
        hash.update(self.source.as_bytes());
        hash.update(style.as_bytes());
        Ok(json!({
            "version":1, "path":path, "revision":format!("{:x}", hash.finalize()),
            "styles":styles, "document":self.document
        }))
    }
}
