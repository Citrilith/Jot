//! One local writer. Publish only after the state and receipt have been
//! replaced together. If anything before rename fails, the old file is intact.
use crate::{
    festival::{Account, Commit, Festival},
    Error, Result,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Write},
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::PathBuf,
};

// Keep the legacy demo shape. A protected board lives inside an envelope so
// that even an old demo binary cannot ignore an unknown flag and load it.
#[derive(Default, Deserialize, Serialize)]
enum DemoMode {
    #[default]
    #[serde(rename = "demo")]
    Demo,
}

#[derive(Deserialize, Serialize)]
struct Demo<T> {
    #[serde(default, rename = "authMode")]
    mode: DemoMode,
    #[serde(flatten)]
    board: T,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "authMode", deny_unknown_fields)]
enum Protected<T> {
    #[serde(rename = "password-v1")]
    Password { board: T },
}

pub struct Store {
    _lock: File,
    path: PathBuf,
    protected: bool,
    pub current: Festival,
}

impl Store {
    pub fn open(path: PathBuf) -> io::Result<Self> {
        Self::open_for(path, false)
    }

    pub fn protected(path: PathBuf) -> io::Result<Self> {
        Self::open_for(path, true)
    }

    pub fn is_protected(&self) -> bool {
        self.protected
    }

    fn open_for(path: PathBuf, protected: bool) -> io::Result<Self> {
        let lock_path = suffix(&path, "lock");
        if path.is_symlink() || lock_path.is_symlink() {
            return Err(io::Error::other("Use regular event and lock files."));
        }
        let lock = OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .mode(0o600)
            .open(lock_path)?;
        lock.try_lock()
            .map_err(|_| io::Error::other("Another server owns this event file."))?;
        let current = match File::open(&path) {
            Ok(f) => {
                // 10k bounded request digests and a single bounded board.
                let invalid =
                    || io::Error::new(io::ErrorKind::InvalidData, "Invalid Fieldday event data.");
                let info = f.metadata()?;
                if !info.is_file() || info.nlink() != 1 || info.len() > 3 * 1024 * 1024 {
                    return Err(invalid());
                }
                if protected && info.mode() & 0o077 != 0 {
                    return Err(io::Error::new(
                        io::ErrorKind::PermissionDenied,
                        "Use a private event file (mode 600).",
                    ));
                }
                let reader = io::BufReader::new(f);
                let wrong_mode = |_| {
                    io::Error::new(io::ErrorKind::InvalidData, "Invalid event file or authentication mode. Use separate files for demo and password access.")
                };
                let state = if protected {
                    let Protected::Password { board } =
                        serde_json::from_reader::<_, Protected<Festival>>(reader)
                            .map_err(wrong_mode)?;
                    if board.event.is_empty() {
                        return Err(invalid());
                    }
                    board
                } else {
                    serde_json::from_reader::<_, Demo<Festival>>(reader)
                        .map_err(wrong_mode)?
                        .board
                };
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
            protected,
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
        let tmp = suffix(&self.path, &crate::random_id()?);
        let mut f = OpenOptions::new()
            .create_new(true)
            .write(true)
            .mode(0o600)
            .open(&tmp)?;
        let write = || -> io::Result<()> {
            let bytes = if self.protected {
                serde_json::to_vec(&Protected::Password { board: next })?
            } else {
                serde_json::to_vec(&Demo {
                    mode: DemoMode::Demo,
                    board: next,
                })?
            };
            f.write_all(&bytes)?;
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
