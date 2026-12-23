//! The server owns the template, HTML and POST policy. The only input from the
//! database is one authenticated snapshot, already projected for its owner.
mod html;

use crate::{festival::HOURS, Result, BUSY, MISSING};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::VecDeque,
    fs,
    io::{ErrorKind, Read},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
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

#[derive(Clone, Copy)]
pub(super) struct Access {
    pub https: bool,
    pub remember: bool,
}

fn project(
    page: &str,
    selected: u32,
    filter: &str,
    board: Option<&Value>,
    access: Access,
    notice: &str,
) -> Result<Value> {
    let mut data = json!({
        "notice": notice, "page": page, "https": access.https,
        "remember": page == "login" && access.remember,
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

// Only trusted files are retained. Projections, user input, rendered documents
// and per-request tokens must never enter the shared layout history.
pub(super) struct Layout {
    pub revision: String,
    source: String,
    css: String,
    styles: Value,
}

impl Layout {
    fn load(root: &Path) -> Result<Self> {
        let directory = active(root)?;
        let source = read(&directory, "page.jot")?;
        let css = read(&directory, "page.css")?;
        let style = optional(&directory, "native.json")?.unwrap_or_else(|| "{}".into());
        let release = optional(&directory, "release.txt")?.unwrap_or_default();
        let styles: Value = serde_json::from_str(&style).map_err(|_| BUSY)?;
        if css.contains('<')
            || !styles
                .as_object()
                .is_some_and(|parts| parts.values().all(Value::is_object))
        {
            return Err(BUSY);
        }
        // Count bytes to delimit fields unambiguously. A release marker lets
        // the operator announce changes that don't affect the view files.
        let mut hash = Sha256::new();
        for bytes in [&source, &css, &style, &release] {
            hash.update((bytes.len() as u64).to_be_bytes());
            hash.update(bytes.as_bytes());
        }
        Ok(Self {
            revision: format!("{:x}", hash.finalize()),
            source,
            css,
            styles,
        })
    }

    pub(super) fn render(
        self: &Arc<Self>,
        page: &str,
        selected: u32,
        filter: &str,
        board: Option<&Value>,
        access: Access,
        notice: &str,
    ) -> Result<Page> {
        let data = project(page, selected, filter, board, access, notice)?;
        let document = jot_server_views::render(&self.source, &data).map_err(|_err| {
            #[cfg(debug_assertions)]
            eprintln!("Fieldday template: {_err:?}");
            BUSY
        })?;
        Ok(Page {
            layout: self.clone(),
            document,
        })
    }
}

pub(super) fn valid_revision(revision: &str) -> bool {
    revision.len() == 64
        && revision
            .bytes()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
}

pub(super) struct Catalog {
    root: PathBuf,
    recent: Mutex<VecDeque<Arc<Layout>>>,
}

impl Catalog {
    pub(super) fn new(root: PathBuf) -> Self {
        Self {
            root,
            recent: Mutex::default(),
        }
    }

    pub(super) fn latest(&self) -> Result<Arc<Layout>> {
        // Resolve the selector and read files outside the history lock.
        let layout = Layout::load(&self.root)?;
        let recent = self.recent.lock().map_err(|_| BUSY)?;
        Ok(recent
            .iter()
            .find(|v| v.revision == layout.revision)
            .cloned()
            .unwrap_or_else(|| Arc::new(layout)))
    }

    // Only remember rendered snapshots. Broken deployments must not evict
    // working layouts or become admissible pins for future mutations.
    pub(super) fn remember(&self, layout: &Arc<Layout>) -> Result<()> {
        let mut recent = self.recent.lock().map_err(|_| BUSY)?;
        recent.retain(|v| v.revision != layout.revision);
        recent.push_front(layout.clone());
        recent.truncate(8);
        Ok(())
    }

    pub(super) fn lookup(&self, revision: &str) -> Result<Arc<Layout>> {
        if !valid_revision(revision) {
            return Err(crate::BAD);
        }
        self.recent
            .lock()
            .map_err(|_| BUSY)?
            .iter()
            .find(|v| v.revision == revision)
            .cloned()
            .ok_or(crate::Error(
                409,
                "layout-expired",
                "This version is no longer available. Update to continue.",
            ))
    }
}

pub(super) struct Page {
    layout: Arc<Layout>,
    document: Value,
}

pub(super) struct Update<'a> {
    pub target: &'a str,
    pub dismissed: bool,
    pub page: &'a str,
    pub filter: &'a str,
}

impl Page {
    pub(super) fn html(&self, csrf: &str, update: Option<Update<'_>>) -> Result<String> {
        html::document(
            &self.document,
            &self.layout.css,
            csrf,
            &self.layout.revision,
            update,
        )
    }

    pub(super) fn native(self, path: &str, available: Option<&str>) -> Result<Value> {
        let mut response = json!({
            "version":1, "path":path, "revision":self.layout.revision,
            "styles":self.layout.styles, "document":self.document
        });
        if let Some(revision) = available {
            response["availableRevision"] = json!(revision);
        }
        Ok(response)
    }
}
