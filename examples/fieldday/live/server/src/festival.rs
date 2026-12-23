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
    Studio,
}

impl Account {
    pub fn organizer(self) -> bool {
        matches!(self, Self::Desk | Self::Studio)
    }

    // Keep the original on-disk prefixes independent of display names.
    fn receipt_owner(self) -> &'static str {
        match self {
            Self::Rowan => "Rowan",
            Self::Mira => "Mira",
            Self::Desk => "Desk",
            Self::Studio => "Studio",
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Rowan => "Rowan",
            Self::Mira => "Mira",
            Self::Desk => "Organizer",
            Self::Studio => "Studio",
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
    #[serde(default)]
    version: u32,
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
    // Only a missing ID from a pre-offline file may trigger migration.
    #[serde(default, deserialize_with = "event_id")]
    pub event: String,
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
pub(crate) const HOURS: &[&str] = &[
    "8:00 AM", "9:00 AM", "10:00 AM", "11:00 AM", "12:00 PM", "1:00 PM", "2:00 PM", "3:00 PM",
    "4:00 PM", "5:00 PM", "6:30 PM", "7:00 PM", "8:00 PM",
];

const MAX_RECEIPTS: usize = 10_000;

fn lower_hex(value: &str, len: usize) -> bool {
    value.len() == len
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn event_id<'de, D: serde::Deserializer<'de>>(de: D) -> std::result::Result<String, D::Error> {
    let id = String::deserialize(de)?;
    if !lower_hex(&id, 48) {
        return Err(serde::de::Error::custom("Invalid Fieldday event ID."));
    }
    Ok(id)
}

fn valid_request(id: &str) -> bool {
    (1..=128).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_./:".contains(&b))
}

fn valid_receipt(key: &str, digest: &str) -> bool {
    let Some((owner, request)) = key.split_once('/') else {
        return false;
    };
    [
        Account::Rowan,
        Account::Mira,
        Account::Desk,
        Account::Studio,
    ]
    .iter()
    .any(|user| owner == user.receipt_owner())
        && valid_request(request)
        && lower_hex(digest, 64)
}

impl Festival {
    // Validate durable identity and count invariants before publishing a restored
    // snapshot. Broken files are left untouched for recovery.
    pub fn restorable(&self) -> bool {
        if self.receipts.len() > MAX_RECEIPTS
            || self.cursor as usize != self.receipts.len() + 1
            || self
                .receipts
                .iter()
                .any(|(key, digest)| !valid_receipt(key, digest))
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
                || t.owner.is_some_and(Account::organizer)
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
        let Seed {
            mut events,
            tickets,
        } = serde_json::from_str(include_str!("../../seed.json")).expect("invalid seed");
        // A missing version may only initialize the built-in seed. Restoring
        // a file without versions would silently accept stale offline drafts.
        for event in &mut events {
            event.version = 1;
        }
        let next_ticket = tickets.iter().map(|t| t.id).max().unwrap_or(0) + 1;
        Self {
            event: String::new(),
            cursor: 1,
            events,
            tickets,
            next_ticket,
            receipts: BTreeMap::new(),
        }
    }

    pub fn snapshot(&self, user: Account) -> Value {
        let organizer = user.organizer();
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

    // Lookup and replay must agree on the account, request ID and complete
    // command. An unseen ID yields the key and digest to persist on success.
    fn pending_receipt(&self, user: Account, input: &Commit) -> Result<Option<(String, String)>> {
        if !valid_request(&input.request) {
            return Err(INVALID);
        }
        let key = format!("{}/{}", user.receipt_owner(), input.request);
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
        Ok(Some((key, digest)))
    }

    pub fn applied(&self, user: Account, input: &Commit) -> Result<bool> {
        Ok(self.pending_receipt(user, input)?.is_none())
    }

    // Server views can recover a confirmation without storing the form on
    // the phone. This lookup never authorizes a replay or a new mutation.
    #[cfg(feature = "server-ui")]
    pub fn view_applied(&self, user: Account, request: &str) -> bool {
        self.receipts
            .contains_key(&format!("{}/desk/{request}", user.receipt_owner()))
    }

    // A replay receives the latest authorized projection, never another
    // change or a stale copy of someone's details.
    pub fn prepare(&self, user: Account, input: Commit) -> Result<Option<Self>> {
        let Some((key, digest)) = self.pending_receipt(user, &input)? else {
            return Ok(None);
        };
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
        match cmd.kind.as_str() {
            "book" | "cancel" if user.organizer() => return Err(ROLE),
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
            _ if !user.organizer() => return Err(ROLE),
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
        if create != (cmd.id == 0) || (create && cmd.version != 0) {
            return Err(INVALID);
        }
        // Stale drafts must enter conflict resolution, even if the newer
        // program would now also reject the proposed title or capacity.
        let existing = if create {
            None
        } else {
            let index = self
                .events
                .iter()
                .position(|s| s.id == cmd.id)
                .ok_or(MISSING)?;
            if self.events[index].version != cmd.version {
                return Err(STALE);
            }
            Some(index)
        };
        if !matches!(cmd.seats, 1 | 6 | 12 | 24 | 60 | 120)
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
        if let Some(index) = existing {
            let old = &mut self.events[index];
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
        } else {
            event.id = self.events.iter().map(|s| s.id).max().unwrap_or(0) + 1;
            self.events.push(event);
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
