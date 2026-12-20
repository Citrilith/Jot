//! The model proposes display data. Only this module can issue controls,
//! create event IDs, change a revision, or commit a replacement.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;

pub const STALE: &str = "This screen changed. Try again on the latest version.";
pub type Checked<T> = Result<T, &'static str>;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Checklist,
    Choice,
    Counter,
    Note,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Row {
    pub label: String,
    pub selected: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Block {
    pub kind: Kind,
    pub heading: String,
    pub body: String,
    pub rows: Vec<Row>,
    pub value: u16,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Plan {
    pub title: String,
    pub blocks: Vec<Block>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Proposal {
    pub reply: String,
    pub plan: Plan,
}

pub fn text(value: &str, max: usize) -> Checked<String> {
    let clean = value.trim();
    if clean.is_empty()
        || clean.chars().count() > max
        || clean.chars().any(|c| {
            c.is_control() || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
    {
        Err("Use a shorter, single-line description.")
    } else {
        Ok(clean.to_string())
    }
}

impl Proposal {
    pub fn checked(mut self) -> Checked<Self> {
        self.reply = text(&self.reply, 180)?;
        self.plan.title = text(&self.plan.title, 56)?;
        if !(1..=6).contains(&self.plan.blocks.len()) {
            return Err("A screen can have one to six sections.");
        }
        let mut headings = HashSet::new();
        let mut rows = 0;
        for block in &mut self.plan.blocks {
            block.heading = text(&block.heading, 64)?;
            if !headings.insert(block.heading.to_lowercase()) {
                return Err("Give each section a different heading.");
            }
            if !block.body.is_empty() {
                block.body = text(&block.body, 280)?
            }
            if block.kind != Kind::Counter && block.value != 0 {
                return Err("Only a counter has a value.");
            }
            let count = block.rows.len();
            rows += count;
            let valid = match block.kind {
                Kind::Checklist => (1..=12).contains(&count),
                Kind::Choice => {
                    (2..=6).contains(&count)
                        && block.rows.iter().filter(|r| r.selected).count() <= 1
                }
                Kind::Note => count == 0 && !block.body.is_empty(),
                Kind::Counter => count == 0 && block.value <= 999,
            };
            if !valid || rows > 30 {
                return Err("Try a smaller screen with shorter lists and choices.");
            }
            let mut labels = HashSet::new();
            for row in &mut block.rows {
                row.label = text(&row.label, 72)?;
                if !labels.insert(row.label.to_lowercase()) {
                    return Err("Give each item a distinct label.");
                }
            }
        }
        if !self.plan.fits_state() {
            return Err("This screen is too large to share with voice. Shorten the notes or rows.");
        }
        Ok(self)
    }
}

impl Plan {
    fn blank() -> Self {
        Self {
            title: "New screen".into(),
            blocks: vec![],
        }
    }

    pub fn context(&self, revision: u32) -> String {
        json!({"revision":revision,"plan":self}).to_string()
    }

    // One Soniox state entry accepts 4,000 UTF-8 bytes, including the JSON.
    // Reserve growth for every possible future tap: true -> false, a
    // three-digit counter, and the largest revision the Jot host accepts.
    fn fits_state(&self) -> bool {
        let mut longest = self.clone();
        for block in &mut longest.blocks {
            if block.kind == Kind::Counter {
                block.value = 999;
            }
            for row in &mut block.rows {
                row.selected = false;
            }
        }
        longest.context(i32::MAX as u32).len() <= 4000
    }

    fn tap(&mut self, block: usize, row: usize) -> Checked<String> {
        let panel = self.blocks.get_mut(block).ok_or("Unknown section.")?;
        let response = match panel.kind {
            Kind::Counter => {
                match row {
                    0 if panel.value > 0 => panel.value -= 1,
                    1 if panel.value < 999 => panel.value += 1,
                    _ => return Err("This counter runs from 0 to 999."),
                }
                format!("{} is now {}.", panel.heading, panel.value)
            }
            Kind::Note => return Err("A note has no actions."),
            Kind::Choice => {
                let label = panel.rows.get(row).ok_or("Unknown choice.")?.label.clone();
                for (index, item) in panel.rows.iter_mut().enumerate() {
                    item.selected = row == index
                }
                format!("Selected {label}.")
            }
            Kind::Checklist => {
                let item = panel.rows.get_mut(row).ok_or("Unknown item.")?;
                item.selected = !item.selected;
                format!(
                    "{} {}.",
                    if item.selected {
                        "Checked"
                    } else {
                        "Unchecked"
                    },
                    item.label
                )
            }
        };
        Ok(response)
    }
}

#[derive(Debug, Deserialize)]
#[serde(tag = "op", rename_all = "lowercase", deny_unknown_fields)]
pub enum Action {
    Undo,
    Clear,
    Tap { block: usize, row: usize },
    Turn { text: String },
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    pub session: String,
    pub revision: u32,
    pub action: Action,
}

pub struct Room {
    pub session: String,
    pub revision: u32,
    pub plan: Plan,
    pub reply: String,
    past: Vec<Plan>,
}

impl Room {
    pub fn new(session: String, proposal: Proposal) -> Checked<Self> {
        let proposal = proposal.checked()?;
        Ok(Self {
            session,
            revision: 1,
            plan: proposal.plan,
            reply: proposal.reply,
            past: vec![],
        })
    }

    pub fn current(&self, session: &str, revision: u32) -> bool {
        self.session == session && self.revision == revision
    }

    /// The standalone Wasm demo and the Rust server interpret identical requests.
    pub fn request(&mut self, request: Request, live: bool) -> Checked<()> {
        if !self.current(&request.session, request.revision) {
            return Err(STALE);
        }
        match request.action {
            Action::Turn { text } => {
                if live {
                    return Err("Start a live conversation first.");
                }
                let text = self::text(&text, 600)?;
                if crate::demo::clear(&text) {
                    self.apply(Action::Clear, None)
                } else if crate::demo::undo(&text) {
                    self.apply(Action::Undo, None)
                } else {
                    let next = crate::demo::propose(&self.plan, &text)?;
                    self.apply(Action::Turn { text }, Some(next))
                }
            }
            action => self.apply(action, None),
        }
    }

    pub fn apply(&mut self, action: Action, result: Option<Proposal>) -> Checked<()> {
        // Caller holds the room lock, rechecking both session and revision
        // after any asynchronous work. Validation precedes the only write.
        if self.revision >= i32::MAX as u32 {
            return Err("Start a new session.");
        }
        let undo = matches!(action, Action::Undo);
        let clear = matches!(action, Action::Clear);
        let next = match action {
            Action::Clear => {
                if self.plan.blocks.is_empty() {
                    return Err("The screen is already empty.");
                }
                Proposal {
                    plan: Plan::blank(),
                    reply: "Screen cleared. Tap Undo to bring it back.".into(),
                }
            }
            Action::Undo => Proposal {
                reply: "Undid the last change.".into(),
                plan: self
                    .past
                    .last()
                    .cloned()
                    .ok_or("There is nothing to undo.")?,
            },
            Action::Tap { block, row } => {
                let mut plan = self.plan.clone();
                let reply = plan.tap(block, row)?;
                Proposal { reply, plan }
            }
            Action::Turn { .. } => result.ok_or("No proposed screen was returned.")?,
        };
        let next = if (clear || undo) && next.plan == Plan::blank() {
            next
        } else {
            next.checked()?
        };
        if undo {
            self.past.pop();
        } else if self.plan != next.plan {
            if self.past.len() == 12 {
                self.past.remove(0);
            }
            self.past.push(self.plan.clone());
        }
        self.revision += 1;
        self.plan = next.plan;
        self.reply = next.reply;
        Ok(())
    }

    pub fn frame(&self, ai: bool, voice: bool) -> Value {
        // Index handles have meaning only inside one revision and room.
        // They never come from the agent and are never interpreted as URLs.
        let mut blocks = json!(self.plan.blocks);
        for (i, block) in blocks.as_array_mut().unwrap().iter_mut().enumerate() {
            block["id"] = json!(i);
            for (j, row) in block["rows"].as_array_mut().unwrap().iter_mut().enumerate() {
                row["id"] = json!(j);
            }
        }
        json!({
            "version":1, "session":self.session, "reply":self.reply, "ai":ai, "voice":voice,
            "screen":{"title":self.plan.title, "blocks":blocks, "revision":self.revision,
                      "canUndo":!self.past.is_empty(), "enabled":true}
        })
    }
}
