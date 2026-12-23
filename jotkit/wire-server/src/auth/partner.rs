//! Optional handoff between two trusted native services on one machine.
//! Only a fresh password login may issue a ticket. Each service independently
//! checks membership and assigns roles before opening its own session.
use super::{is_native_session, private_file, random_token, token_valid, Passwords, Verifier};
use axum::http::{header, HeaderMap};
use ring::hmac;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{self, Read, Write},
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use zeroize::Zeroizing;

#[cfg(test)]
mod tests;

const TTL: u64 = 60;
const MAX_TICKETS: usize = 128;
const PREFIX: &str = ".jotwire-ticket-";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PartnerRequest {
    pub account: String,
    pub remember: bool,
}

/// Only an explicit native password request may receive a partner ticket.
/// The optional session header selects whether to remember this login.
pub fn requested_partner(headers: &HeaderMap, peer: &str) -> bool {
    let mut values = headers.get_all("x-jotwire-partner").iter();
    values.next().is_some_and(|value| value == peer)
        && values.next().is_none()
        && !headers.contains_key(header::ORIGIN)
        && !headers.contains_key(header::COOKIE)
        && !headers.contains_key(header::AUTHORIZATION)
        && (!headers.contains_key("x-jotwire-session") || is_native_session(headers))
}

pub(super) struct Partner {
    local: &'static str,
    peer: &'static str,
    directory: PathBuf,
    site: PathBuf,
    // Hold the inode so a replaced directory cannot silently become trusted.
    original: File,
}

fn invalid() -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidInput,
        "Invalid JotWire partner settings.",
    )
}

fn timestamp(now: SystemTime) -> Option<u64> {
    Some(now.duration_since(UNIX_EPOCH).ok()?.as_secs())
}

fn live(issued: u64, now: u64) -> bool {
    now.checked_sub(issued).is_some_and(|age| age < TTL)
}

fn path(directory: &Path, token: &str) -> PathBuf {
    directory.join(format!("{PREFIX}{:x}", Sha256::digest(token)))
}

// Only the issuance time and HMAC are on disk. The HMAC binds both service
// IDs, account, the exact password verifier and the persistence choice.
fn context(
    source: &str,
    destination: &str,
    account: &str,
    verifier: &Verifier,
    remember: bool,
    issued: u64,
) -> Option<Zeroizing<Vec<u8>>> {
    Some(Zeroizing::new(
        serde_json::to_vec(&(
            "jotwire-partner-v1",
            source,
            destination,
            account,
            verifier,
            remember,
            issued,
        ))
        .ok()?,
    ))
}

impl Partner {
    // A separate open file description per operation serializes the two
    // processes as well as concurrent requests within either process.
    fn lock(&self) -> io::Result<File> {
        let dir = File::open(&self.directory)?;
        dir.lock()?;
        let original = self.original.metadata()?;
        let current = fs::symlink_metadata(&self.directory)?;
        let opened = dir.metadata()?;
        for info in [current, opened] {
            if !info.is_dir()
                || info.mode() & 0o777 != 0o700
                || (info.dev(), info.ino()) != (original.dev(), original.ino())
            {
                return Err(invalid());
            }
        }
        Ok(dir)
    }

    fn make_room(&self, now: u64) -> io::Result<bool> {
        let mut live_count = 0;
        for entry in fs::read_dir(&self.directory)? {
            let entry = entry?;
            let name = entry.file_name();
            let Some(hash) = name.to_str().and_then(|s| s.strip_prefix(PREFIX)) else {
                continue;
            };
            if hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
                continue;
            }
            let mut file = private_file(&entry.path(), &self.site)?;
            let mut issued = [0; 8];
            if file.metadata()?.len() == 40 {
                file.read_exact(&mut issued)?;
                if live(u64::from_be_bytes(issued), now) {
                    live_count += 1;
                    continue;
                }
            }
            // Expired or incomplete after an interrupted write.
            fs::remove_file(entry.path())?;
        }
        Ok(live_count < MAX_TICKETS)
    }
}

impl Passwords {
    /// Check the exact configured direction before exposing an optional
    /// app issuer. A password verifier on its own conveys no such authority.
    pub fn paired_with(&self, local: &str, peer: &str) -> bool {
        self.partner
            .as_ref()
            .is_some_and(|pair| pair.local == local && pair.peer == peer)
    }

    /// Opt in to a single peer using a dedicated local directory shared by
    /// these two services only. All three partner operations use blocking I/O.
    pub fn with_partner(
        mut self,
        directory: &Path,
        site: &Path,
        local: &'static str,
        peer: &'static str,
    ) -> io::Result<Self> {
        let valid =
            |s: &str| !s.is_empty() && s.len() <= 64 && s.bytes().all(|b| b.is_ascii_graphic());
        if !valid(local)
            || !valid(peer)
            || local == peer
            || self.partner.is_some()
            || !fs::symlink_metadata(directory)?.is_dir()
        {
            return Err(invalid());
        }
        let directory = directory.canonicalize()?;
        let site = site.canonicalize()?;
        if directory.starts_with(&site) {
            return Err(invalid());
        }
        let partner = Partner {
            local,
            peer,
            original: File::open(&directory)?,
            directory,
            site,
        };
        partner.lock()?;
        self.partner = Some(partner);
        Ok(self)
    }

    /// Call after a successful password check and authorization for sharing.
    /// The result is a one-use secret. Never log it or put it in a URL.
    pub fn issue_partner(
        &self,
        account: &str,
        peer: &str,
        remember: bool,
        now: SystemTime,
    ) -> Option<String> {
        let pair = self.partner.as_ref().filter(|p| p.peer == peer)?;
        let issued = timestamp(now)?;
        let verifier = self.data.accounts.get(account)?;
        let binding = context(pair.local, peer, account, verifier, remember, issued)?;
        let token = random_token()?;
        let key = hmac::Key::new(hmac::HMAC_SHA256, token.as_bytes());
        let proof = hmac::sign(&key, &binding);
        let _lock = pair.lock().ok()?;
        if !pair.make_room(issued).ok()? {
            return None;
        }
        let file = path(&pair.directory, &token);
        let mut out = File::options()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(file)
            .ok()?;
        out.write_all(&issued.to_be_bytes()).ok()?;
        out.write_all(proof.as_ref()).ok()?;
        Some(token)
    }

    /// Consume exactly once before granting access. Knowledge of a local
    /// account name, a device grant or a regular access token is insufficient.
    pub fn redeem_partner(
        &self,
        account: &str,
        token: &str,
        remember: bool,
        now: SystemTime,
    ) -> bool {
        let redeem = || -> Option<()> {
            let pair = self.partner.as_ref()?;
            let verifier = self.data.accounts.get(account)?;
            let now = timestamp(now)?;
            if !token_valid(token) {
                return None;
            }
            let file = path(&pair.directory, token);
            let lock = pair.lock().ok()?;
            let mut input = private_file(&file, &pair.site).ok()?;
            if input.metadata().ok()?.len() != 40 {
                return None;
            }
            let mut stamp = [0; 8];
            let mut proof = [0; 32];
            input.read_exact(&mut stamp).ok()?;
            input.read_exact(&mut proof).ok()?;
            let issued = u64::from_be_bytes(stamp);
            if !live(issued, now) {
                return None;
            }
            let binding = context(pair.peer, pair.local, account, verifier, remember, issued)?;
            let key = hmac::Key::new(hmac::HMAC_SHA256, token.as_bytes());
            hmac::verify(&key, &binding, &proof).ok()?;
            fs::remove_file(file).ok()?;
            lock.sync_all().ok()
        };
        redeem().is_some()
    }
}
