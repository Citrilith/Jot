//! One local writer. Publish only after the state and receipt have been
//! replaced together. If anything before rename fails, the old file is intact.
use crate::{
    festival::{Account, Commit, Festival},
    Error, Result,
};
use serde_json::Value;
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Write},
    path::PathBuf,
};

pub struct Store {
    _lock: File,
    path: PathBuf,
    pub current: Festival,
}

impl Store {
    pub fn open(path: PathBuf) -> io::Result<Self> {
        let lock = OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(suffix(&path, "lock"))?;
        lock.try_lock()
            .map_err(|_| io::Error::other("Another server owns this event file."))?;
        let current = match File::open(&path) {
            Ok(f) => {
                // 10k bounded request digests and a single bounded board.
                let invalid =
                    || io::Error::new(io::ErrorKind::InvalidData, "Invalid Fieldday event data.");
                if f.metadata()?.len() > 3 * 1024 * 1024 {
                    return Err(invalid());
                }
                let state: Festival = serde_json::from_reader(io::BufReader::new(f))?;
                if !state.restorable() {
                    return Err(invalid());
                }
                state
            }
            Err(e) if e.kind() == io::ErrorKind::NotFound => Festival::seed(),
            Err(e) => return Err(e),
        };
        let mut store = Self {
            _lock: lock,
            path,
            current,
        };
        // An offline queue may outlive this server or its address. Bind it
        // to the event file before any login, even with no prior edits.
        if store.current.event.is_empty() {
            store.current.event = crate::random_id()?;
            store.persist(&store.current)?;
        }
        Ok(store)
    }

    pub fn commit(&mut self, user: Account, input: Commit) -> Result<Value> {
        if let Some(next) = self.current.prepare(user, input)? {
            self.persist(&next).map_err(|_| {
                Error(
                    507,
                    "storage",
                    "Could not store this change. Free disk space and try again.",
                )
            })?;
            self.current = next;
        }
        Ok(self.current.snapshot(user))
    }

    fn persist(&self, next: &Festival) -> io::Result<()> {
        use std::os::unix::fs::OpenOptionsExt;
        let tmp = suffix(&self.path, &crate::random_id()?);
        let mut f = OpenOptions::new()
            .create_new(true)
            .write(true)
            .mode(0o600)
            .open(&tmp)?;
        let write = || -> io::Result<()> {
            f.write_all(&serde_json::to_vec(next)?)?;
            f.sync_all()?;
            drop(f);
            fs::rename(&tmp, &self.path)
        };
        let result = write();
        if result.is_err() {
            let _ = fs::remove_file(&tmp);
        }
        result
    }
}

fn suffix(path: &std::path::Path, extra: &str) -> PathBuf {
    let mut buf = path.as_os_str().to_os_string();
    buf.push(".");
    buf.push(extra);
    buf.into()
}
