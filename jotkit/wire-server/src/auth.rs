//! Password verifiers, process-local access tokens and optional remembered devices.
//! Identity and authorization stay separate. Only the app maps IDs to roles.
use ring::{
    pbkdf2::{self, PBKDF2_HMAC_SHA256},
    rand::{SecureRandom, SystemRandom},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap},
    fs::{self, File},
    io::{self, Read, Write},
    net::IpAddr,
    num::NonZeroU32,
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::Path,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

mod device;
pub use device::{is_native_session, DeviceRequest, NATIVE_SESSION};
mod partner;
pub use partner::{requested_partner, PartnerRequest};
mod remembered;
pub use remembered::{Grant, Remembered, REMEMBER_SECONDS};

const ITERATIONS: NonZeroU32 = NonZeroU32::new(600_000).unwrap();
const ALGORITHM: &str = "pbkdf2-hmac-sha256-600000-v1";
const MAX_BYTES: u64 = 64 * 1024;
pub const LIFETIME: Duration = Duration::from_secs(12 * 60 * 60);
pub const IDLE: Duration = Duration::from_secs(30 * 60);
const WINDOW: Duration = Duration::from_secs(60);
const MAX_LINKED: usize = 8;

fn invalid() -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidInput,
        "Invalid credentials file or account list.",
    )
}

fn valid_password(password: &str) -> bool {
    (15..=128).contains(&password.chars().count()) && !password.trim().is_empty()
}

// Reject duplicate IDs rather than letting the last property silently win.
fn unique<'de, D, T>(input: D) -> Result<BTreeMap<String, T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    use serde::de::{Error, MapAccess, Visitor};
    struct Accounts<T>(std::marker::PhantomData<T>);
    impl<'de, T: Deserialize<'de>> Visitor<'de> for Accounts<T> {
        type Value = BTreeMap<String, T>;
        fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
            write!(f, "a map of unique account IDs")
        }
        fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
            let mut rows = BTreeMap::new();
            while let Some((id, value)) = map.next_entry()? {
                if rows.insert(id, value).is_some() {
                    return Err(A::Error::custom("duplicate account"));
                }
            }
            if rows.is_empty() {
                return Err(A::Error::custom("no accounts"));
            }
            Ok(rows)
        }
    }
    input.deserialize_map(Accounts(std::marker::PhantomData))
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Verifiers {
    algorithm: String,
    #[serde(deserialize_with = "unique")]
    accounts: BTreeMap<String, Verifier>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Verifier {
    salt: [u8; 16],
    tag: [u8; 32],
}

impl Verifier {
    fn create(password: &str) -> io::Result<Self> {
        let mut salt = [0u8; 16];
        let mut tag = [0u8; 32];
        SystemRandom::new().fill(&mut salt).map_err(|_| invalid())?;
        pbkdf2::derive(
            PBKDF2_HMAC_SHA256,
            ITERATIONS,
            &salt,
            password.as_bytes(),
            &mut tag,
        );
        Ok(Self { salt, tag })
    }
}

fn read(reader: impl Read) -> io::Result<Zeroizing<Vec<u8>>> {
    let mut bytes = Zeroizing::new(Vec::new());
    reader.take(MAX_BYTES + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err(invalid());
    }
    Ok(bytes)
}

/// Input is an object of account IDs to passwords on stdin only. Never accept
/// secrets on the command line, print raw parse errors or replace a file.
pub fn provision(path: &Path, source: impl Read, allowed: fn(&str) -> bool) -> io::Result<()> {
    #[derive(Deserialize)]
    struct Passwords(#[serde(deserialize_with = "unique")] BTreeMap<String, String>);
    let values: Passwords = serde_json::from_slice(&read(source)?).map_err(|_| invalid())?;
    let mut accounts = BTreeMap::new();
    for (id, secret) in values.0 {
        let password = Zeroizing::new(secret);
        if !allowed(&id) || !valid_password(&password) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Use valid account IDs and passwords of 15–128 characters.",
            ));
        }
        accounts.insert(id, Verifier::create(&password)?);
    }
    let json = serde_json::to_vec(&Verifiers {
        algorithm: ALGORITHM.into(),
        accounts,
    })
    .map_err(|_| invalid())?;
    let mut file = File::options()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)?;
    file.write_all(&json)?;
    file.sync_all()
}

pub(crate) fn private_file(path: &Path, site: &Path) -> io::Result<File> {
    let info = fs::symlink_metadata(path)?;
    if !info.is_file()
        || info.mode() & 0o077 != 0
        || info.nlink() != 1
        || path.canonicalize()?.starts_with(site.canonicalize()?)
    {
        return Err(io::Error::new(io::ErrorKind::PermissionDenied, "Use a private regular file (mode 600) outside the site for the TLS key and credentials."));
    }
    let file = File::open(path)?;
    let opened = file.metadata()?;
    if (opened.dev(), opened.ino()) != (info.dev(), info.ino()) {
        return Err(io::Error::other("Private file changed while opening."));
    }
    Ok(file)
}

pub struct Passwords {
    data: Verifiers,
    partner: Option<partner::Partner>,
    attempts: Mutex<Attempts>,
    workers: Arc<Semaphore>,
}

#[derive(Default)]
struct Attempts {
    next: u64,
    // Failed plus in-flight attempts. The global limit also bounds memory
    // under arbitrary names and addresses. Never trust forwarded headers.
    entries: Vec<(u64, Instant, IpAddr, String)>,
}

#[derive(Debug, PartialEq)]
pub enum Denied {
    Invalid,
    Throttled,
    Unavailable,
}

impl Attempts {
    fn reserve(&mut self, now: Instant, peer: IpAddr, id: &str) -> Result<u64, Denied> {
        self.entries
            .retain(|(_, when, _, _)| now.duration_since(*when) < WINDOW);
        if self.entries.len() >= 120
            || self.entries.iter().filter(|entry| entry.2 == peer).count() >= 24
            || self.entries.iter().filter(|entry| entry.3 == id).count() >= 10
        {
            return Err(Denied::Throttled);
        }
        self.next += 1;
        self.entries.push((self.next, now, peer, id.to_owned()));
        Ok(self.next)
    }
}

impl Passwords {
    pub fn load(path: &Path, site: &Path, allowed: fn(&str) -> bool) -> io::Result<Self> {
        let data: Verifiers =
            serde_json::from_slice(&read(private_file(path, site)?)?).map_err(|_| invalid())?;
        if data.algorithm != ALGORITHM || data.accounts.keys().any(|id| !allowed(id)) {
            return Err(invalid());
        }
        Ok(Self {
            data,
            partner: None,
            attempts: Mutex::new(Attempts::default()),
            workers: Arc::new(Semaphore::new(4)),
        })
    }

    pub async fn verify(
        self: &Arc<Self>,
        peer: IpAddr,
        id: &str,
        password: String,
    ) -> Result<(), Denied> {
        let password = Zeroizing::new(password);
        let permit = self
            .workers
            .clone()
            .try_acquire_owned()
            .map_err(|_| Denied::Throttled)?;
        let ticket = self
            .attempts
            .lock()
            .map_err(|_| Denied::Unavailable)?
            .reserve(Instant::now(), peer, id)?;
        let data = Arc::clone(self);
        let id = id.to_owned();
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            let real = data.data.accounts.get(&id);
            // Always do the same PBKDF2 work, including for absent accounts.
            let record = real.unwrap_or(&Verifier {
                salt: [0; 16],
                tag: [0; 32],
            });
            let matched = pbkdf2::verify(
                PBKDF2_HMAC_SHA256,
                ITERATIONS,
                &record.salt,
                password.as_bytes(),
                &record.tag,
            )
            .is_ok();
            if !matched || real.is_none() || !valid_password(&password) {
                return Err(Denied::Invalid);
            }
            data.attempts
                .lock()
                .map_err(|_| Denied::Unavailable)?
                .entries
                .retain(|entry| entry.0 != ticket);
            Ok(())
        })
        .await
        .map_err(|_| Denied::Unavailable)?
    }
}

struct Session<A> {
    owner: A,
    sequence: u64,
    expires: Instant,
    last: Instant,
    grant: Option<[u8; 32]>,
}

pub enum Activity {
    Request,
    Poll,
}

/// Accept one unambiguous JotWire bearer header. Credentials never come
/// from a query parameter, cookie or forwarded header.
pub fn bearer(headers: &axum::http::HeaderMap) -> Option<&str> {
    use axum::http::header::AUTHORIZATION;
    if headers.get_all(AUTHORIZATION).iter().count() != 1 {
        return None;
    }
    headers
        .get(AUTHORIZATION)?
        .to_str()
        .ok()?
        .strip_prefix("Bearer ")
        .filter(|s| s.len() == 48 && s.bytes().all(|b| b.is_ascii_hexdigit()))
}
impl<A> Session<A> {
    fn valid(&self, now: Instant, remote: bool) -> bool {
        now < self.expires && (!remote || now.duration_since(self.last) < IDLE)
    }
}

fn random_token() -> Option<String> {
    let mut bytes = [0u8; 24];
    SystemRandom::new().fill(&mut bytes).ok()?;
    Some(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

fn token_valid(token: &str) -> bool {
    token.len() == 48
        && token
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// Access tokens are indexed by digest. A restart revokes all access tokens.
pub struct Sessions<A> {
    entries: HashMap<[u8; 32], Session<A>>,
    remote: bool,
    sequence: u64,
}
impl<A: Copy> Sessions<A> {
    pub fn new(remote: bool) -> Self {
        Self {
            entries: HashMap::new(),
            remote,
            sequence: 0,
        }
    }
    /// Return the bearer once, or None on RNG failure or session saturation.
    pub fn issue(&mut self, owner: A, now: Instant) -> Option<String> {
        self.insert(owner, now, None, LIFETIME)
    }
    /// Issue only after authenticating the grant and resolving its owner.
    /// Keep the most recent eight tokens for concurrent tabs on one device.
    pub fn issue_linked(&mut self, owner: A, now: Instant, id: &str) -> Option<String> {
        self.issue_linked_for(owner, now, id, LIFETIME.as_secs())
    }
    /// Cap a renewed token at the grant's remaining lifetime.
    pub fn issue_linked_for(
        &mut self,
        owner: A,
        now: Instant,
        id: &str,
        remaining_seconds: u64,
    ) -> Option<String> {
        if !self.remote || !token_valid(id) || remaining_seconds == 0 {
            return None;
        }
        let lifetime = LIFETIME.min(Duration::from_secs(remaining_seconds));
        self.insert(owner, now, Some(Sha256::digest(id).into()), lifetime)
    }
    /// Retire all access tokens issued for a device, including concurrent tabs.
    pub fn remove_linked(&mut self, id: &str) {
        let grant = Some(Sha256::digest(id).into());
        self.entries.retain(|_, session| session.grant != grant);
    }
    /// Forget the device behind a valid access token, including when the
    /// client has lost the persistent credential. Check request CSRF first.
    pub fn revoke_linked(
        &mut self,
        token: &str,
        now: Instant,
        store: &mut Remembered,
    ) -> io::Result<bool> {
        let key: [u8; 32] = Sha256::digest(token).into();
        let Some(grant) = self
            .entries
            .get(&key)
            .filter(|session| session.valid(now, self.remote))
            .and_then(|session| session.grant)
        else {
            return Ok(false);
        };
        let removed = store.remove(grant)?;
        self.entries
            .retain(|_, session| session.grant != Some(grant));
        Ok(removed)
    }
    fn insert(
        &mut self,
        owner: A,
        now: Instant,
        grant: Option<[u8; 32]>,
        lifetime: Duration,
    ) -> Option<String> {
        self.entries
            .retain(|_, session| session.valid(now, self.remote));
        let token = random_token()?;
        if grant.is_some() {
            let linked = self.entries.iter().filter(|(_, s)| s.grant == grant);
            if linked.clone().count() >= MAX_LINKED {
                let (&oldest, _) = linked.min_by_key(|(_, s)| s.sequence)?;
                self.entries.remove(&oldest);
            }
        }
        if self.entries.len() >= 256 {
            return None;
        }
        self.sequence += 1;
        self.entries.insert(
            Sha256::digest(&token).into(),
            Session {
                owner,
                sequence: self.sequence,
                expires: now + lifetime,
                last: now,
                grant,
            },
        );
        Some(token)
    }
    pub fn account(&mut self, token: &str, now: Instant, activity: Activity) -> Option<A> {
        let key: [u8; 32] = Sha256::digest(token).into();
        let session = self.entries.get_mut(&key)?;
        if !session.valid(now, self.remote) {
            self.entries.remove(&key);
            return None;
        }
        if matches!(activity, Activity::Request) {
            session.last = now;
        }
        Some(session.owner)
    }
    pub fn remove(&mut self, token: &str) -> bool {
        let key: [u8; 32] = Sha256::digest(token).into();
        self.entries.remove(&key).is_some()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frequent_resumes_and_logout_only_retire_the_right_device() {
        let now = Instant::now();
        let id = random_token().unwrap();
        let mut sessions = Sessions::new(true);
        assert!(Sessions::new(false).issue_linked(1, now, &id).is_none());
        assert!(sessions.issue_linked(1, now, "invalid").is_none());
        let other = sessions
            .issue_linked(1, now, &random_token().unwrap())
            .unwrap();
        let plain = sessions.issue(1, now).unwrap();
        let tokens: Vec<_> = (0..9)
            .map(|_| sessions.issue_linked(1, now, &id).unwrap())
            .collect();
        assert_eq!(sessions.account(&tokens[0], now, Activity::Request), None);
        for token in &tokens[1..] {
            assert_eq!(sessions.account(token, now, Activity::Request), Some(1));
        }
        sessions.remove_linked(&id);
        for token in &tokens {
            assert_eq!(sessions.account(token, now, Activity::Request), None);
        }
        assert_eq!(sessions.account(&other, now, Activity::Request), Some(1));
        assert_eq!(sessions.account(&plain, now, Activity::Request), Some(1));
        assert!(sessions.issue_linked_for(1, now, &id, 0).is_none());
        let last = sessions.issue_linked_for(1, now, &id, 1).unwrap();
        assert_eq!(sessions.account(&last, now, Activity::Request), Some(1));
        assert_eq!(
            sessions.account(&last, now + Duration::from_secs(1), Activity::Request),
            None
        );
    }

    #[test]
    fn bearer_sessions_are_independent_revocable_and_reject_duplicate_headers() {
        use axum::http::{header::AUTHORIZATION, HeaderMap};
        let now = Instant::now();
        let mut sessions = Sessions::new(true);
        let first = sessions.issue(1, now).unwrap();
        let second = sessions.issue(1, now).unwrap();
        assert_ne!(first, second);
        let mut headers = HeaderMap::new();
        headers.insert(AUTHORIZATION, format!("Bearer {first}").parse().unwrap());
        assert_eq!(bearer(&headers), Some(first.as_str()));
        headers.append(AUTHORIZATION, format!("Bearer {second}").parse().unwrap());
        assert_eq!(bearer(&headers), None);
        assert!(sessions.remove(&first));
        assert_eq!(sessions.account(&first, now, Activity::Request), None);
        assert_eq!(sessions.account(&second, now, Activity::Request), Some(1));
    }

    #[tokio::test]
    async fn unknown_accounts_obey_the_same_concurrency_and_attempt_limits() {
        let passwords = Arc::new(Passwords {
            partner: None,
            data: Verifiers {
                algorithm: ALGORITHM.into(),
                accounts: BTreeMap::new(),
            },
            attempts: Mutex::new(Attempts::default()),
            workers: Arc::new(Semaphore::new(4)),
        });
        let peer = IpAddr::from([127, 0, 0, 1]);
        let permits = passwords.workers.try_acquire_many(4).unwrap();
        let check = || passwords.verify(peer, "unknown", "example password".into());
        assert_eq!(check().await, Err(Denied::Throttled));
        drop(permits);
        let now = Instant::now();
        for _ in 0..10 {
            passwords
                .attempts
                .lock()
                .unwrap()
                .reserve(now, peer, "unknown")
                .unwrap();
        }
        assert_eq!(check().await, Err(Denied::Throttled));
    }

    #[test]
    fn attempts_expire_and_bound_each_account_ip_and_process() {
        let now = Instant::now();
        let ip = |last| IpAddr::from([127, 0, 0, last]);
        let mut attempts = Attempts::default();
        for n in 1..=10 {
            assert!(attempts.reserve(now, ip(n), "same").is_ok());
        }
        assert_eq!(
            attempts.reserve(now, ip(11), "same"),
            Err(Denied::Throttled)
        );
        let then = now + WINDOW;
        for n in 0..120 {
            let peer = ip(n / 24 + 1);
            assert!(attempts.reserve(then, peer, &format!("id-{n}")).is_ok());
            if n == 23 {
                assert_eq!(
                    attempts.reserve(then, peer, "other"),
                    Err(Denied::Throttled)
                );
            }
        }
        assert_eq!(
            attempts.reserve(then, ip(99), "other"),
            Err(Denied::Throttled)
        );
        assert!(attempts.reserve(then + WINDOW, ip(99), "same").is_ok());
    }

    #[test]
    fn remote_sessions_expire_on_idle_or_absolute_deadline() {
        let start = Instant::now();
        let mut sessions = Sessions::new(true);
        let active = sessions.issue(1, start).unwrap();
        let idle = sessions.issue(2, start).unwrap();
        assert_eq!(
            sessions.account(&idle, start + IDLE / 2, Activity::Poll),
            Some(2)
        );
        assert_eq!(sessions.account(&idle, start + IDLE, Activity::Poll), None);
        let mut step = IDLE / 2;
        while step < LIFETIME {
            assert_eq!(
                sessions.account(&active, start + step, Activity::Request),
                Some(1)
            );
            step += IDLE / 2;
        }
        assert_eq!(
            sessions.account(&active, start + LIFETIME, Activity::Request),
            None
        );
        assert!(sessions.entries.is_empty());
    }
}
