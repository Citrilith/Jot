//! A deliberately small local command set for testing the whole round trip
//! before enabling an external AI service. It does not pretend to use an LLM.
use crate::screen::{Block, Checked, Kind, Plan, Proposal, Row};

pub fn initial() -> Proposal {
    serde_json::from_str(include_str!("initial.json")).expect("valid bundled screen")
}

fn label(value: &str) -> String {
    let mut chars = value.trim().chars();
    match chars.next() {
        Some(head) => head.to_uppercase().chain(chars).collect(),
        None => String::new(),
    }
}

fn after<'a>(text: &'a str, lower: &str, starts: &[&str]) -> Option<&'a str> {
    starts.iter().find_map(|prefix| {
        // Bare nouns must end on a word boundary. “Listen” and
        // “counterfeit” are not requests to replace the current screen.
        let rest = lower.strip_prefix(prefix)?;
        if !prefix.ends_with(' ') && !rest.is_empty() && !rest.starts_with([' ', ':', ',']) {
            return None;
        }
        text.get(prefix.len()..)
            .map(|rest| rest.trim_matches([' ', ':', ',']))
    })
}

fn options(text: &str) -> Vec<Row> {
    text.replace(" and ", ",")
        .replace(" or ", ",")
        .split([',', ';'])
        .map(label)
        .filter(|s| !s.is_empty())
        .map(|label| Row {
            label,
            selected: false,
        })
        .collect()
}

pub fn clear(text: &str) -> bool {
    matches!(
        text.trim()
            .trim_end_matches(['!', '.'])
            .to_lowercase()
            .as_str(),
        "clear" | "clear screen" | "clear the screen" | "clear ui" | "clear the ui" | "start over"
    )
}

pub fn undo(text: &str) -> bool {
    matches!(
        text.trim()
            .trim_end_matches(['!', '.'])
            .to_lowercase()
            .as_str(),
        "undo" | "undo that" | "undo last change" | "go back"
    )
}

pub fn propose(current: &Plan, request: &str) -> Checked<Proposal> {
    let text = request.trim().trim_end_matches(['.', '!']).trim();
    let lower = text.to_lowercase();
    let mut plan = current.clone();
    let mut reply = String::new();
    if matches!(
        lower.as_str(),
        "plan a hike" | "plan a day hike" | "sunday hike" | "show hiking example"
    ) {
        return Ok(Proposal {
            plan: initial().plan,
            reply: "Here’s a hiking checklist and a choice of start times.".into(),
        });
    }
    if let Some(title) = after(
        text,
        &lower,
        &["rename this to ", "title this ", "rename to ", "rename "],
    ) {
        plan.title = label(title);
        reply = format!("Renamed the screen to {}.", plan.title);
    } else if let Some(item) = after(
        text,
        &lower,
        &["check off ", "check ", "uncheck ", "select ", "pick "],
    ) {
        let selected = !lower.starts_with("uncheck ");
        let want = item.to_lowercase();
        let matches: Vec<_> = plan
            .blocks
            .iter()
            .enumerate()
            .filter(|(_, panel)| panel.rows.iter().any(|r| r.label.to_lowercase() == want))
            .map(|(i, _)| i)
            .collect();
        if matches.len() != 1 {
            return Err("Use an exact label that appears in just one section.");
        }
        let panel = &mut plan.blocks[matches[0]];
        for row in &mut panel.rows {
            if row.label.to_lowercase() == want {
                row.selected = selected;
                reply = format!(
                    "{} {}.",
                    if selected { "Selected" } else { "Cleared" },
                    row.label
                );
            } else if selected && panel.kind == Kind::Choice {
                row.selected = false;
            }
        }
    } else if let Some(item) = after(
        text,
        &lower,
        &["add item ", "add an item ", "add to the list "],
    ) {
        let block = plan
            .blocks
            .iter_mut()
            .find(|b| b.kind == Kind::Checklist)
            .ok_or("Create a checklist first.")?;
        block.rows.push(Row {
            label: label(item),
            selected: false,
        });
        reply = format!("Added {item}.");
    } else {
        let create = after(
            text,
            &lower,
            &["create ", "make ", "build ", "start ", "show "],
        );
        let add = after(text, &lower, &["add ", "include "]);
        let base = create.or(add).unwrap_or(text);
        let base = after(base, &base.to_lowercase(), &["me a ", "a ", "an "]).unwrap_or(base);
        let key = base.to_lowercase();
        let block = if let Some(title) = after(
            base,
            &key,
            &["counter for ", "counter called ", "counter", "tally"],
        ) {
            Block {
                kind: Kind::Counter,
                heading: if title.is_empty() {
                    "Count".into()
                } else {
                    label(title)
                },
                body: String::new(),
                value: 0,
                rows: vec![],
            }
        } else if let Some(body) = after(base, &key, &["note that ", "note", "reminder"]) {
            let (heading, body) = body.split_once(':').unwrap_or(("Note", body));
            Block {
                kind: Kind::Note,
                heading: label(heading),
                body: body.trim().into(),
                value: 0,
                rows: vec![],
            }
        } else if let Some(list) = after(
            base,
            &key,
            &[
                "choice of ",
                "choice",
                "options",
                "choose between ",
                "choose ",
            ],
        ) {
            let (heading, list) = list.split_once(':').unwrap_or(("Choose one", list));
            Block {
                kind: Kind::Choice,
                heading: label(heading),
                rows: options(list),
                value: 0,
                body: String::new(),
            }
        } else if let Some(items) = after(
            base,
            &key,
            &[
                "checklist with ",
                "checklist for ",
                "checklist",
                "shopping list",
                "list of ",
                "list",
            ],
        ) {
            let (heading, list) = items.split_once(':').unwrap_or(("To do", items));
            Block {
                kind: Kind::Checklist,
                heading: label(heading),
                rows: options(list),
                value: 0,
                body: String::new(),
            }
        } else {
            return Err(
                "Try “Make a checklist: milk, bread, apples” or “Add a counter for guests”.",
            );
        };
        if add.is_none() {
            plan.title = match block.kind {
                Kind::Checklist if key.starts_with("shopping") => "Shopping list",
                Kind::Checklist => "Checklist",
                Kind::Choice => "Decisions",
                Kind::Note => "Notes",
                Kind::Counter => "Tracker",
            }
            .into();
            plan.blocks.clear();
        }
        reply = format!(
            "{} {}.",
            if add.is_some() { "Added" } else { "Created" },
            block.heading
        );
        plan.blocks.push(block);
    }
    Proposal { plan, reply }.checked()
}
