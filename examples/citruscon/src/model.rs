//! Single-writer storage for the local demo. A receipt and its change always
//! reach disk together. Clients see only their own plans and shared seat totals.
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File, OpenOptions},
    io::{self, Write},
    path::{Path, PathBuf},
};

#[derive(Deserialize, Clone, Debug)]
pub struct Session {
    pub id: u32,
    pub day: u8,
    pub start: u16,
    pub end: u16,
    pub room: String,
    pub title: String,
    pub track: String,
    pub speaker: String,
    pub description: String,
    pub seats: u32,
}

impl Session {
    fn overlaps(&self, other: &Self) -> bool {
        self.day == other.day && self.start < other.end && other.start < self.end
    }
}

#[derive(Debug)]
pub struct Snapshot {
    pub saved: BTreeSet<u32>,
    pub tickets: BTreeMap<u32, String>,
    pub taken: BTreeMap<u32, u32>,
    pub cursor: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Outcome {
    pub success: bool,
    pub message: String,
}

impl Outcome {
    fn denied(message: &str) -> Self {
        Self {
            success: false,
            message: message.into(),
        }
    }
}

#[derive(Clone, Default, Serialize, Deserialize)]
struct Plan {
    saved: BTreeSet<u32>,
    tickets: BTreeMap<u32, String>,
}

#[derive(Clone, Serialize, Deserialize)]
struct Receipt {
    op: String,
    id: u32,
    outcome: Outcome,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct State {
    cursor: u64,
    plans: BTreeMap<String, Plan>,
    receipts: BTreeMap<String, Receipt>,
}

pub struct Database {
    path: PathBuf,
    _lock: File,
    state: State,
}

const MAX_RECEIPTS: usize = 10_000;

fn valid_account(account: &str) -> bool {
    matches!(account, "mira" | "rowan" | "studio" | "desk")
}

fn valid_key(account: &str, request: &str) -> bool {
    valid_account(account)
        && (1..=128).contains(&request.len())
        && request
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_./:".contains(&b))
}

fn valid_op(op: &str) -> bool {
    matches!(op, "save" | "unsave" | "book" | "cancel")
}

impl State {
    fn taken(&self, id: u32) -> u32 {
        self.plans
            .values()
            .filter(|p| p.tickets.contains_key(&id))
            .count() as u32
    }

    fn validate(&self, sessions: &[Session]) -> io::Result<()> {
        let invalid = || {
            io::Error::new(
                io::ErrorKind::InvalidData,
                "Invalid CitrusCon data or schedule.",
            )
        };
        let mut catalog = BTreeMap::new();
        for s in sessions {
            if s.id == 0
                || !matches!(s.day, 1 | 2)
                || s.start >= s.end
                || s.end > 1440
                || s.seats == 0
                || self.taken(s.id) > s.seats
                || catalog.insert(s.id, s).is_some()
            {
                return Err(invalid());
            }
        }
        let mut codes = BTreeSet::new();
        for (owner, plan) in &self.plans {
            if !valid_account(owner) || plan.saved.iter().any(|id| !catalog.contains_key(id)) {
                return Err(invalid());
            }
            let mut reserved: Vec<&Session> = Vec::new();
            for (id, code) in &plan.tickets {
                let s = *catalog.get(id).ok_or_else(invalid)?;
                let serial = code
                    .strip_prefix("CC-")
                    .and_then(|n| n.parse::<u64>().ok())
                    .ok_or_else(invalid)?;
                if serial == 0
                    || serial >= self.cursor
                    || !codes.insert(serial)
                    || reserved.iter().any(|other| s.overlaps(other))
                {
                    return Err(invalid());
                }
                reserved.push(s);
            }
        }
        if self.receipts.len() > MAX_RECEIPTS
            || self.cursor
                != 1 + self.receipts.values().filter(|r| r.outcome.success).count() as u64
            || self.receipts.iter().any(|(key, r)| {
                !key.split_once('/')
                    .is_some_and(|(owner, request)| valid_key(owner, request))
                    || !valid_op(&r.op)
                    || !catalog.contains_key(&r.id)
            })
        {
            return Err(invalid());
        }
        Ok(())
    }

    fn change(&mut self, account: &str, op: &str, s: &Session, sessions: &[Session]) -> Outcome {
        let taken = self.taken(s.id);
        let plan = self.plans.entry(account.into()).or_default();
        let message = match op {
            "save" => {
                plan.saved.insert(s.id);
                "Saved to your schedule."
            }
            "unsave" => {
                plan.saved.remove(&s.id);
                "Bookmark removed."
            }
            "book" => {
                if plan.tickets.contains_key(&s.id) {
                    return Outcome::denied("You already have a ticket for this session.");
                }
                if taken >= s.seats {
                    return Outcome::denied("This session is full. Check back for cancellations.");
                }
                if sessions
                    .iter()
                    .any(|other| plan.tickets.contains_key(&other.id) && s.overlaps(other))
                {
                    return Outcome::denied("This overlaps another reservation. Save it instead or cancel the other reservation.");
                }
                plan.tickets.insert(s.id, format!("CC-{:05}", self.cursor));
                "Seat reserved. Your demo ticket is ready."
            }
            "cancel" => {
                if plan.tickets.remove(&s.id).is_none() {
                    return Outcome::denied("You have no ticket for this session.");
                }
                "Reservation canceled. The seat is available again."
            }
            _ => unreachable!("validated operation"),
        };
        self.cursor += 1;
        Outcome {
            success: true,
            message: message.into(),
        }
    }
}

impl Database {
    pub fn open(path: PathBuf, sessions: &[Session]) -> io::Result<Self> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let lock_path = suffix(&path, ".lock");
        if path.is_symlink() || lock_path.is_symlink() {
            return Err(io::Error::other("Use regular CitrusCon files."));
        }
        let lock = private_file()
            .create(true)
            .truncate(false)
            .open(lock_path)?;
        lock.try_lock()
            .map_err(|_| io::Error::other("CitrusCon is already running with this file."))?;
        let state: State = match fs::read(&path) {
            Ok(bytes) => serde_json::from_slice(&bytes)?,
            Err(e) if e.kind() == io::ErrorKind::NotFound => State {
                cursor: 1,
                plans: BTreeMap::new(),
                receipts: BTreeMap::new(),
            },
            Err(e) => return Err(e),
        };
        state.validate(sessions)?;
        Ok(Self {
            path,
            _lock: lock,
            state,
        })
    }

    pub fn snapshot(&self, account: &str) -> Snapshot {
        let plan = self.state.plans.get(account).cloned().unwrap_or_default();
        let mut taken = BTreeMap::new();
        for p in self.state.plans.values() {
            for id in p.tickets.keys() {
                *taken.entry(*id).or_insert(0) += 1;
            }
        }
        Snapshot {
            saved: plan.saved,
            tickets: plan.tickets,
            taken,
            cursor: self.state.cursor,
        }
    }

    pub fn apply(
        &mut self,
        account: &str,
        op: &str,
        id: u32,
        request: &str,
        sessions: &[Session],
    ) -> io::Result<Outcome> {
        if !valid_key(account, request) || !valid_op(op) {
            return Ok(Outcome::denied("Invalid request. Refresh and try again."));
        }
        let Some(session) = sessions.iter().find(|s| s.id == id) else {
            return Ok(Outcome::denied("This session is unavailable."));
        };
        let key = format!("{account}/{request}");
        if let Some(r) = self.state.receipts.get(&key) {
            return Ok(if r.op == op && r.id == id {
                r.outcome.clone()
            } else {
                Outcome::denied("This request ID was used for a different change.")
            });
        }
        // Never evict a receipt and let a late retry undo a newer decision.
        if self.state.receipts.len() >= MAX_RECEIPTS {
            return Err(io::Error::other("CitrusCon demo storage is full."));
        }
        let mut next = self.state.clone();
        let outcome = next.change(account, op, session, sessions);
        next.receipts.insert(
            key,
            Receipt {
                op: op.into(),
                id,
                outcome: outcome.clone(),
            },
        );
        self.persist(&next)?;
        self.state = next;
        Ok(outcome)
    }

    fn persist(&self, next: &State) -> io::Result<()> {
        let temp = suffix(&self.path, &format!(".{}.tmp", std::process::id()));
        let mut file = private_file().create_new(true).open(&temp)?;
        let result = (|| {
            file.write_all(&serde_json::to_vec(next)?)?;
            file.sync_all()?;
            drop(file);
            fs::rename(&temp, &self.path)
        })();
        if result.is_err() {
            let _ = fs::remove_file(temp);
        }
        result
    }
}

fn private_file() -> OpenOptions {
    let mut options = OpenOptions::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.write(true);
    options
}

fn suffix(path: &Path, extra: &str) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(extra);
    name.into()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    struct Fixture {
        path: PathBuf,
        sessions: Vec<Session>,
    }

    impl Fixture {
        fn new() -> Self {
            static NEXT: AtomicUsize = AtomicUsize::new(0);
            let dir = std::env::temp_dir().join(format!(
                "citruscon-test-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&dir).unwrap();
            Self {
                path: dir.join("state.json"),
                sessions: serde_json::from_str(include_str!("../views/sessions.json")).unwrap(),
            }
        }

        fn open(&self) -> Database {
            Database::open(self.path.clone(), &self.sessions).unwrap()
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_file(&self.path);
            let _ = fs::remove_file(suffix(&self.path, ".lock"));
            let _ = fs::remove_dir(self.path.parent().unwrap());
        }
    }

    #[test]
    fn program_has_two_ordered_days_and_no_room_conflicts() {
        let fixture = Fixture::new();
        let program = &fixture.sessions;
        assert_eq!(program.len(), 22);
        assert_eq!(program[2].seats, 1);
        assert_eq!(program[3].end, program[4].start);
        for (index, session) in program.iter().enumerate() {
            assert_eq!(session.id as usize, index + 1);
            assert_eq!(session.day, if index < 11 { 1 } else { 2 });
            assert!(matches!(
                session.track.as_str(),
                "Panels" | "Play" | "Workshops" | "Community"
            ));
            assert!(matches!(
                session.room.as_str(),
                "arcade" | "tabletop" | "forge" | "studio" | "grove" | "summit" | "terrace"
            ));
            for field in [&session.title, &session.speaker, &session.description] {
                assert!(!field.trim().is_empty());
            }
            for earlier in &program[..index] {
                assert!(earlier.day < session.day || earlier.start <= session.start);
                assert!(earlier.room != session.room || !session.overlaps(earlier));
            }
        }
    }

    #[test]
    fn bookmarks_are_independent_and_only_same_day_reservations_conflict() {
        let fixture = Fixture::new();
        let mut db = fixture.open();
        let run = |db: &mut Database, op, id, req| {
            db.apply("mira", op, id, req, &fixture.sessions)
                .unwrap()
                .success
        };
        assert!(run(&mut db, "save", 1, "a"));
        assert!(run(&mut db, "save", 2, "b"));
        assert!(run(&mut db, "book", 1, "c"));
        assert!(!run(&mut db, "book", 1, "d"));
        assert!(!run(&mut db, "book", 2, "e"));
        assert!(run(&mut db, "book", 4, "f"));
        assert!(run(&mut db, "book", 5, "g")); // starts when #4 ends
        assert!(run(&mut db, "book", 12, "sun")); // same time as #1 tomorrow
        assert!(run(&mut db, "cancel", 1, "h"));
        assert_eq!(db.snapshot("mira").saved, BTreeSet::from([1, 2]));
        assert!(run(&mut db, "book", 1, "i"));
        assert!(run(&mut db, "unsave", 1, "j"));
        assert_eq!(db.snapshot("mira").tickets.len(), 4);
        assert_eq!(db.snapshot("mira").saved, BTreeSet::from([2]));
    }

    #[test]
    fn last_seat_and_retries_are_account_scoped_even_after_restart() {
        let fixture = Fixture::new();
        let mut db = fixture.open();
        let apply = |db: &mut Database, user, op, request| {
            db.apply(user, op, 3, request, &fixture.sessions)
                .unwrap()
                .success
        };
        assert!(apply(&mut db, "mira", "book", "1"));
        let pass = db.snapshot("mira").tickets[&3].clone();
        assert!(!apply(&mut db, "rowan", "book", "1"));
        assert!(!apply(&mut db, "rowan", "cancel", "2"));
        assert!(db.snapshot("rowan").tickets.is_empty());
        assert_eq!(db.snapshot("rowan").taken[&3], 1);
        assert!(!apply(&mut db, "mira", "cancel", "1"));
        drop(db);
        let mut db = fixture.open();
        assert_eq!(db.snapshot("mira").tickets[&3], pass);
        assert!(apply(&mut db, "mira", "cancel", "2"));
        assert!(apply(&mut db, "mira", "book", "1")); // late retry, no resurrection
        assert!(db.snapshot("mira").tickets.is_empty());
        assert!(!apply(&mut db, "rowan", "book", "1")); // original denial
        assert!(apply(&mut db, "rowan", "book", "3"));
        assert_ne!(db.snapshot("rowan").tickets[&3], pass);
        assert_eq!(db.snapshot("rowan").cursor, 4);
    }

    #[test]
    fn reject_invalid_inputs_and_incompatible_restores() {
        let mut fixture = Fixture::new();
        let mut db = fixture.open();
        assert!(Database::open(fixture.path.clone(), &fixture.sessions).is_err());
        for (user, op, id, request) in [
            ("guest", "book", 1, "abc"),
            ("desk", "grant", 1, "abc"),
            ("studio", "book", 99, "abc"),
            ("mira", "book", 1, ""),
            ("rowan", "save", 1, "a b"),
        ] {
            assert!(
                !db.apply(user, op, id, request, &fixture.sessions)
                    .unwrap()
                    .success
            );
        }
        assert_eq!(db.snapshot("desk").cursor, 1);
        assert!(
            db.apply("desk", "book", 1, "abc", &fixture.sessions)
                .unwrap()
                .success
        );
        drop(db);
        fixture.sessions.remove(0);
        assert!(Database::open(fixture.path.clone(), &fixture.sessions).is_err());
    }

    #[test]
    fn failed_write_does_not_publish_or_consume_the_request() {
        let fixture = Fixture::new();
        let mut db = fixture.open();
        let book = |db: &mut Database| db.apply("studio", "book", 1, "retry", &fixture.sessions);
        db.path = fixture.path.join("missing-parent.json");
        assert!(book(&mut db).is_err());
        assert!(db.snapshot("studio").tickets.is_empty());
        assert_eq!(db.snapshot("studio").cursor, 1);
        db.path = fixture.path.clone();
        assert!(book(&mut db).unwrap().success);
        assert_eq!(db.snapshot("studio").tickets.len(), 1);
    }
}
