//! The authority computes the whole visible board from one committed revision.
//! Owner IDs, login tokens and replay receipts never enter JotWire.
use crate::{Error, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet};

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Account {
    Rowan,
    Mira,
    Desk,
}

impl Account {
    pub fn name(self) -> &'static str {
        match self {
            Self::Rowan => "Rowan",
            Self::Mira => "Mira",
            Self::Desk => "Organizer",
        }
    }
}

#[derive(Clone, Deserialize, Serialize)]
struct Session {
    id: u32,
    title: String,
    kind: String,
    time: String,
    place: String,
    seats: u32,
    open: bool,
    detail: String,
    #[serde(default = "first")]
    version: u32,
}

fn first() -> u32 {
    1
}

#[derive(Clone, Deserialize, Serialize)]
struct Ticket {
    id: u32,
    session: u32,
    name: String,
    email: String,
    inside: bool,
    // Seed tickets belong to no demo account.
    owner: Option<Account>,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct Festival {
    pub cursor: u32,
    events: Vec<Session>,
    tickets: Vec<Ticket>,
    next_ticket: u32,
    receipts: BTreeMap<String, String>,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Command {
    pub kind: String,
    pub id: u32,
    pub version: u32,
    pub name: String,
    pub email: String,
    pub title: String,
    pub place: String,
    pub time: String,
    pub category: String,
    pub seats: u32,
    pub detail: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Commit {
    pub request: String,
    pub command: Command,
}

const MISSING: Error = Error(404, "missing", "That item is no longer available.");
const ROLE: Error = Error(403, "forbidden", "This account cannot perform that action.");
const STALE: Error = Error(
    409,
    "stale-version",
    "Another organizer changed this session. Reopen it to review the latest details.",
);
const INVALID: Error = Error(422, "invalid", "Check the form details and try again.");
const HOURS: &[&str] = &[
    "8:00 AM", "9:00 AM", "10:00 AM", "11:00 AM", "12:00 PM", "1:00 PM", "2:00 PM", "3:00 PM",
    "4:00 PM", "5:00 PM", "6:30 PM", "7:00 PM", "8:00 PM",
];

const MAX_RECEIPTS: usize = 10_000;

impl Festival {
    // Validate durable identity and count invariants before publishing a restored
    // snapshot. Broken files are left untouched for recovery.
    pub fn restorable(&self) -> bool {
        if self.receipts.len() > MAX_RECEIPTS
            || self.cursor as usize != self.receipts.len() + 1
            || self.next_ticket == 0
            || self.next_ticket > Self::seed().next_ticket + self.cursor - 1
            || self.events.is_empty()
        {
            return false;
        }
        let mut vacancies = HashMap::new();
        for s in &self.events {
            if s.id == 0
                || s.id as usize > self.events.len()
                || s.version == 0
                || s.version > self.cursor
                || !HOURS.contains(&s.time.as_str())
                || !matches!(s.seats, 1 | 6 | 12 | 24 | 60 | 120)
                || vacancies.insert(s.id, s.seats).is_some()
            {
                return false;
            }
        }
        let mut ids = HashSet::new();
        let mut emails = HashSet::new();
        for t in &self.tickets {
            let Some(seats) = vacancies.get_mut(&t.session) else {
                return false;
            };
            if *seats == 0
                || t.id == 0
                || t.id >= self.next_ticket
                || !ids.insert(t.id)
                || t.owner == Some(Account::Desk)
                || !emails.insert((t.session, t.email.to_lowercase()))
            {
                return false;
            }
            *seats -= 1;
        }
        self.fits()
    }

    fn fits(&self) -> bool {
        serde_json::to_vec(&self.snapshot(Account::Desk))
            .unwrap()
            .len()
            <= 63 * 1024
    }

    pub fn seed() -> Self {
        #[derive(Deserialize)]
        struct Seed {
            events: Vec<Session>,
            tickets: Vec<Ticket>,
        }
        let Seed { events, tickets } =
            serde_json::from_str(include_str!("../../seed.json")).expect("invalid seed");
        let next_ticket = tickets.iter().map(|t| t.id).max().unwrap_or(0) + 1;
        Self {
            cursor: 1,
            events,
            tickets,
            next_ticket,
            receipts: BTreeMap::new(),
        }
    }

    pub fn snapshot(&self, user: Account) -> Value {
        let organizer = user == Account::Desk;
        let events: Vec<_> = self
            .events
            .iter()
            .map(|event| {
                let mut row = json!(event);
                let booked = self.tickets.iter().filter(|t| t.session == event.id);
                row["taken"] = json!(booked.clone().count());
                row["arrived"] = json!(booked.filter(|t| t.inside).count());
                row
            })
            .collect();
        let tickets: Vec<_> = self
            .tickets
            .iter()
            .filter(|t| organizer || t.owner == Some(user))
            .map(|t| {
                json!({"id":t.id, "session":t.session, "name":t.name, "email":t.email,
                            "inside":t.inside, "mine":t.owner == Some(user)})
            })
            .collect();
        json!({"cursor":self.cursor, "value":{"id":user, "name":user.name(), "organizer":organizer, "events":events, "tickets":tickets}})
    }

    // Return None for a known success. A replay receives the latest authorized
    // projection, never another change or a stale copy of someone's details.
    pub fn prepare(&self, user: Account, input: Commit) -> Result<Option<Self>> {
        if !(1..=128).contains(&input.request.len())
            || !input
                .request
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_./:".contains(&b))
        {
            return Err(INVALID);
        }
        let key = format!("{user:?}/{}", input.request);
        let digest = format!(
            "{:x}",
            Sha256::digest(serde_json::to_vec(&input.command).unwrap())
        );
        if let Some(prior) = self.receipts.get(&key) {
            if prior != &digest {
                return Err(Error(
                    409,
                    "request-reused",
                    "That request ID was already used for a different change.",
                ));
            }
            return Ok(None);
        }
        // Never silently evict old receipts and allow a late double booking.
        if self.receipts.len() >= MAX_RECEIPTS {
            return Err(Error(
                409,
                "history-full",
                "This demo has reached its change limit.",
            ));
        }
        let mut next = self.clone();
        next.apply(user, input.command)?;
        next.cursor += 1;
        next.receipts.insert(key, digest);
        // The organizer view includes every ticket. Leave room for the envelope
        // and possible differences in authorized account names.
        if !next.fits() {
            return Err(Error(
                409,
                "board-full",
                "The event has reached this demo's shared board size limit.",
            ));
        }
        Ok(Some(next))
    }

    fn apply(&mut self, user: Account, cmd: Command) -> Result<()> {
        use Account::Desk;
        match cmd.kind.as_str() {
            "book" | "cancel" if user == Desk => return Err(ROLE),
            "book" => {
                let session = self.events.iter().find(|s| s.id == cmd.id).ok_or(MISSING)?;
                if !session.open {
                    return Err(Error(
                        409,
                        "paused",
                        "Reservations are paused for this session.",
                    ));
                }
                let name = field(&cmd.name, 80)?;
                let email = field(&cmd.email, 200)?.to_lowercase();
                let (local, domain) = email.split_once('@').ok_or(INVALID)?;
                if local.is_empty()
                    || domain.contains('@')
                    || email.chars().any(char::is_whitespace)
                    || domain
                        .split('.')
                        .any(|p| p.is_empty() || p.starts_with('-') || p.ends_with('-'))
                {
                    return Err(INVALID);
                }
                let booked = self.tickets.iter().filter(|t| t.session == session.id);
                if booked.clone().any(|t| t.email == email) {
                    return Err(Error(
                        409,
                        "duplicate",
                        "This email already has a seat for this session.",
                    ));
                }
                if booked.count() >= session.seats as usize {
                    return Err(Error(
                        409,
                        "sold-out",
                        "The last seat was just reserved. Choose another session.",
                    ));
                }
                self.tickets.push(Ticket {
                    id: self.next_ticket,
                    session: session.id,
                    name,
                    email,
                    inside: false,
                    owner: Some(user),
                });
                self.next_ticket += 1;
            }
            "cancel" => {
                let idx = self
                    .tickets
                    .iter()
                    .position(|t| t.id == cmd.id && t.owner == Some(user))
                    .ok_or(MISSING)?;
                if self.tickets[idx].inside {
                    return Err(Error(
                        409,
                        "checked-in",
                        "Checked-in tickets cannot be cancelled.",
                    ));
                }
                self.tickets.remove(idx);
            }
            _ if user != Desk => return Err(ROLE),
            "checkin" | "undo" => {
                let ticket = self
                    .tickets
                    .iter_mut()
                    .find(|t| t.id == cmd.id)
                    .ok_or(MISSING)?;
                let inside = cmd.kind == "checkin";
                if inside == ticket.inside {
                    return Err(Error(
                        409,
                        "arrival-changed",
                        "That guest's check-in status has already changed.",
                    ));
                }
                ticket.inside = inside;
            }
            "pause" | "open" => {
                let event = self
                    .events
                    .iter_mut()
                    .find(|s| s.id == cmd.id)
                    .ok_or(MISSING)?;
                if cmd.version != event.version || event.open == (cmd.kind == "open") {
                    return Err(STALE);
                }
                event.open = cmd.kind == "open";
                event.version += 1;
            }
            "create" | "edit" => self.schedule(cmd)?,
            _ => return Err(INVALID),
        }
        Ok(())
    }

    fn schedule(&mut self, cmd: Command) -> Result<()> {
        let create = cmd.kind == "create";
        if create != (cmd.id == 0)
            || !matches!(cmd.seats, 1 | 6 | 12 | 24 | 60 | 120)
            || !matches!(cmd.category.as_str(), "Music" | "Workshop" | "Outdoors")
            || !HOURS.contains(&cmd.time.as_str())
        {
            return Err(INVALID);
        }
        let title = field(&cmd.title, 64)?;
        if self.events.iter().any(|s| {
            s.id != cmd.id && s.time == cmd.time && s.title.to_lowercase() == title.to_lowercase()
        }) {
            return Err(Error(
                409,
                "duplicate",
                "A session with this title already starts at that time.",
            ));
        }
        let mut event = Session {
            id: cmd.id,
            title,
            place: field(&cmd.place, 60)?,
            kind: cmd.category,
            time: cmd.time,
            seats: cmd.seats,
            open: true,
            detail: field(&cmd.detail, 320)?,
            version: 1,
        };
        if create {
            event.id = self.events.iter().map(|s| s.id).max().unwrap_or(0) + 1;
            self.events.push(event);
        } else {
            let old = self
                .events
                .iter_mut()
                .find(|s| s.id == cmd.id)
                .ok_or(MISSING)?;
            if cmd.version != old.version {
                return Err(STALE);
            }
            if self.tickets.iter().filter(|t| t.session == cmd.id).count() > event.seats as usize {
                return Err(Error(
                    409,
                    "capacity",
                    "Capacity cannot be less than the number of reservations.",
                ));
            }
            event.open = old.open;
            event.version = old.version + 1;
            *old = event;
        }
        Ok(())
    }
}

fn field(value: &str, limit: usize) -> Result<String> {
    let trimmed = value.trim();
    if trimmed.is_empty()
        || trimmed.chars().count() > limit
        || trimmed.chars().any(|c| c.is_control() && c != '\n')
    {
        return Err(INVALID);
    }
    Ok(trimmed.to_owned())
}
