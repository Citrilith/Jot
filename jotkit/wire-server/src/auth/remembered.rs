//! Server-side device grants. Only a fresh login extends the absolute deadline.
use super::{private_file, random_token, token_valid, Passwords};
use ring::hmac;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeSet,
    fs::{self, File},
    io::{self, Read, Write},
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use zeroize::Zeroizing;

#[cfg(test)]
mod tests;

pub const REMEMBER_SECONDS: u64 = 30 * 24 * 60 * 60;
const MAX_GRANTS: usize = 256;
const MAX_PER_ACCOUNT: usize = 32;
const MAX_BYTES: u64 = 512 * 1024;

/// Returned once to the authenticated client. Neither field is an access token.
pub struct Grant {
    /// Public identifier for this device grant. Possession does not authorize access.
    pub id: String,
    /// Private credential. Keep it out of logs, models and URLs.
    pub token: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Snapshot {
    version: u8,
    scope: [u8; 32],
    rows: Vec<Entry>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    id_hash: [u8; 32],
    proof: [u8; 32],
    account: String,
    kind: String,
    issued: u64,
}

impl Entry {
    // Bind the verifier to its metadata so editing or copying a row cannot
    // substitute another owner, transport, deadline or server generation.
    fn context(&self, scope: &[u8; 32]) -> io::Result<Vec<u8>> {
        Ok(serde_json::to_vec(&(
            scope,
            self.id_hash,
            &self.account,
            &self.kind,
            self.issued,
        ))?)
    }

    fn remaining(&self, now: u64) -> u64 {
        now.checked_sub(self.issued)
            .map_or(0, |age| REMEMBER_SECONDS.saturating_sub(age))
    }
}

/// Keep one writer per file. Serialize issue, renewal and logout with access
/// token operations. Opening or changing the store performs blocking file I/O.
pub struct Remembered {
    path: PathBuf,
    lock: File,
    current: Option<File>,
    accounts: BTreeSet<String>,
    data: Snapshot,
}

fn invalid() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "Invalid JotWire grant store.")
}

fn random() -> io::Result<String> {
    random_token().ok_or_else(|| io::Error::other("Secure randomness unavailable."))
}

fn valid_kind(kind: &str) -> bool {
    !kind.is_empty() && kind.len() <= 64 && kind.bytes().all(|b| b.is_ascii_graphic())
}

fn seconds(now: SystemTime) -> io::Result<u64> {
    Ok(now
        .duration_since(UNIX_EPOCH)
        .map_err(|_| invalid())?
        .as_secs())
}

fn create(path: &Path) -> io::Result<File> {
    File::options()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
}

impl Remembered {
    /// Use a dedicated file in an owner-only directory outside the served site.
    /// Reprovisioning accounts or changing origin or event retires all grants.
    pub fn open(
        path: &Path,
        site: &Path,
        origin: &str,
        event: &str,
        passwords: &Passwords,
    ) -> io::Result<Self> {
        if !crate::origin::origin_valid(origin) || event.is_empty() {
            return Err(invalid());
        }
        let parent = path.parent().ok_or_else(invalid)?;
        let dir = if parent.as_os_str().is_empty() {
            Path::new(".")
        } else {
            parent
        }
        .canonicalize()?;
        if dir.starts_with(site.canonicalize()?) || dir.metadata()?.mode() & 0o077 != 0 {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "Keep grants in a private directory (mode 700) outside the site.",
            ));
        }
        let path = dir.join(path.file_name().ok_or_else(invalid)?);
        let mut lock_name = path.as_os_str().to_owned();
        lock_name.push(".lock");
        let lock_path = Path::new(&lock_name);
        let lock = match create(lock_path) {
            Ok(file) => file,
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => private_file(lock_path, site)?,
            Err(e) => return Err(e),
        };
        lock.try_lock()
            .map_err(|_| io::Error::other("Cannot lock grant store."))?;
        let scope = Sha256::digest(&*Zeroizing::new(serde_json::to_vec(&(
            origin,
            event,
            &passwords.data,
        ))?))
        .into();
        let mut store = Self {
            path,
            lock,
            current: None,
            accounts: passwords.data.accounts.keys().cloned().collect(),
            data: Snapshot {
                version: 1,
                scope,
                rows: Vec::new(),
            },
        };
        match private_file(&store.path, site) {
            Ok(file) => {
                let mut bytes = Vec::new();
                (&file).take(MAX_BYTES + 1).read_to_end(&mut bytes)?;
                if bytes.len() as u64 > MAX_BYTES {
                    return Err(invalid());
                }
                let data: Snapshot = serde_json::from_slice(&bytes).map_err(|_| invalid())?;
                if data.version != 1 || data.rows.len() > MAX_GRANTS {
                    return Err(invalid());
                }
                store.current = Some(file);
                if data.scope == scope {
                    let mut seen = BTreeSet::new();
                    for row in &data.rows {
                        if !store.accounts.contains(&row.account)
                            || !valid_kind(&row.kind)
                            || !seen.insert(row.id_hash)
                        {
                            return Err(invalid());
                        }
                    }
                    store.data = data;
                    return Ok(store);
                }
            }
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(e) => return Err(e),
        }
        store.replace(Vec::new())?;
        Ok(store)
    }

    /// Issue only following a successful password check. Live devices are
    /// never silently evicted when a quota is reached.
    pub fn issue(&mut self, account: &str, kind: &str, now: SystemTime) -> io::Result<Grant> {
        if !self.accounts.contains(account) || !valid_kind(kind) {
            return Err(invalid());
        }
        let issued = seconds(now)?;
        let mut rows = self.data.rows.clone();
        rows.retain(|row| row.remaining(issued) > 0);
        if rows.len() >= MAX_GRANTS
            || rows.iter().filter(|row| row.account == account).count() >= MAX_PER_ACCOUNT
        {
            return Err(io::Error::other("Too many remembered devices."));
        }
        let grant = Grant {
            id: random()?,
            token: random()?,
        };
        let mut entry = Entry {
            id_hash: Sha256::digest(&grant.id).into(),
            proof: [0; 32],
            account: account.to_owned(),
            kind: kind.to_owned(),
            issued,
        };
        let key = hmac::Key::new(hmac::HMAC_SHA256, grant.token.as_bytes());
        let proof = hmac::sign(&key, &entry.context(&self.data.scope)?);
        entry.proof.copy_from_slice(proof.as_ref());
        rows.push(entry);
        self.replace(rows)?;
        Ok(grant)
    }

    fn find(&self, id: &str) -> Option<&Entry> {
        if !token_valid(id) {
            return None;
        }
        let hash: [u8; 32] = Sha256::digest(id).into();
        self.data.rows.iter().find(|row| row.id_hash == hash)
    }

    fn verified(&self, id: &str, token: &str, kind: &str) -> Option<&Entry> {
        let row = self.find(id)?;
        if !token_valid(token) || row.kind != kind {
            return None;
        }
        let key = hmac::Key::new(hmac::HMAC_SHA256, token.as_bytes());
        hmac::verify(&key, &row.context(&self.data.scope).ok()?, &row.proof).ok()?;
        Some(row)
    }

    pub fn resolve(&self, id: &str, token: &str, kind: &str, now: SystemTime) -> Option<&str> {
        let row = self.verified(id, token, kind)?;
        (row.remaining(seconds(now).ok()?) > 0).then_some(row.account.as_str())
    }

    /// For computing a client deadline after resolve. Does not authenticate.
    pub fn remaining(&self, id: &str, now: SystemTime) -> u64 {
        self.find(id)
            .zip(seconds(now).ok())
            .map_or(0, |(row, now)| row.remaining(now))
    }

    /// On success also call Sessions::remove_linked before allowing new requests.
    pub fn revoke(&mut self, id: &str, token: &str, kind: &str) -> io::Result<bool> {
        let Some(row) = self.verified(id, token, kind) else {
            return Ok(false);
        };
        self.remove(row.id_hash)
    }

    pub(super) fn remove(&mut self, id_hash: [u8; 32]) -> io::Result<bool> {
        let mut rows = self.data.rows.clone();
        rows.retain(|item| item.id_hash != id_hash);
        if rows.len() == self.data.rows.len() {
            return Ok(false);
        }
        self.replace(rows)?;
        Ok(true)
    }

    // Commit to memory only after a complete synced snapshot replaces the file.
    fn replace(&mut self, rows: Vec<Entry>) -> io::Result<()> {
        let next = Snapshot {
            version: 1,
            scope: self.data.scope,
            rows,
        };
        let bytes = serde_json::to_vec(&next)?;
        if bytes.len() as u64 > MAX_BYTES {
            return Err(invalid());
        }
        let dir = File::open(self.path.parent().ok_or_else(invalid)?)?;
        if dir.metadata()?.mode() & 0o077 != 0 || self.lock.metadata()?.nlink() != 1 {
            return Err(invalid());
        }
        let tmp = self
            .path
            .with_file_name(format!(".jotwire-{}.tmp", random()?));
        let mut file = create(&tmp)?;
        let mut write = || -> io::Result<()> {
            file.write_all(&bytes)?;
            file.sync_all()?;
            match (&self.current, fs::symlink_metadata(&self.path)) {
                (Some(current), Ok(info)) => {
                    let opened = current.metadata()?;
                    if info.nlink() != 1
                        || info.mode() & 0o077 != 0
                        || (info.dev(), info.ino()) != (opened.dev(), opened.ino())
                    {
                        return Err(invalid());
                    }
                }
                (None, Err(e)) if e.kind() == io::ErrorKind::NotFound => {}
                _ => return Err(invalid()),
            }
            fs::rename(&tmp, &self.path)
        };
        if let Err(error) = write() {
            let _ = fs::remove_file(tmp);
            return Err(error);
        }
        self.current = Some(file);
        self.data = next;
        // The rename has already committed. Flush the directory entry where
        // supported without reporting a rollback if the filesystem rejects it.
        let _ = dir.sync_all();
        Ok(())
    }
}
