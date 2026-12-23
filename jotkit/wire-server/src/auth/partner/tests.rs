use super::*;
use crate::auth::{Verifiers, ALGORITHM};
use std::{
    os::unix::fs::{symlink, DirBuilderExt, PermissionsExt},
    sync::Arc,
    time::Duration,
};
use tokio::sync::Semaphore;

fn passwords(salt: u8) -> Passwords {
    Passwords {
        partner: None,
        data: Verifiers {
            algorithm: ALGORITHM.into(),
            accounts: ["one", "two"]
                .into_iter()
                .map(|id| {
                    (
                        id.into(),
                        Verifier {
                            salt: [salt; 16],
                            tag: [2; 32],
                        },
                    )
                })
                .collect(),
        },
        attempts: Default::default(),
        workers: Arc::new(Semaphore::new(1)),
    }
}

struct Fixture {
    root: PathBuf,
    site: PathBuf,
    dir: PathBuf,
}

impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("pair-{}", random_token().unwrap()));
        let site = root.join("public");
        let dir = root.join("tickets");
        for path in [&root, &site, &dir] {
            fs::DirBuilder::new().mode(0o700).create(path).unwrap();
        }
        Self { root, site, dir }
    }

    fn service(&self, from: &'static str, to: &'static str) -> Passwords {
        passwords(1)
            .with_partner(&self.dir, &self.site, from, to)
            .unwrap()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

#[test]
fn only_an_explicit_native_login_can_request_the_configured_peer() {
    let mut headers = HeaderMap::new();
    assert!(!requested_partner(&headers, "b"));
    headers.insert("x-jotwire-partner", "b".parse().unwrap());
    assert!(!requested_partner(&headers, "a"));
    assert!(requested_partner(&headers, "b"));
    headers.insert("x-jotwire-session", "native-v1".parse().unwrap());
    assert!(requested_partner(&headers, "b"));
    for key in [
        "cookie",
        "authorization",
        "origin",
        "x-jotwire-partner",
        "x-jotwire-session",
    ] {
        let mut copy = headers.clone();
        copy.append(key, "b".parse().unwrap());
        assert!(!requested_partner(&copy, "b"));
    }
    headers.insert("x-jotwire-session", "browser-v1".parse().unwrap());
    assert!(!requested_partner(&headers, "b"));
    assert!(serde_json::from_str::<PartnerRequest>(
        r#"{"account":"one","remember":false,"role":"staff"}"#
    )
    .is_err());
}

#[test]
fn tickets_bind_direction_profile_verifier_choice_and_expiry() {
    let f = Fixture::new();
    let a = f.service("a", "b");
    let b = f.service("b", "a");
    let c = f.service("c", "a");
    assert!(a.paired_with("a", "b"));
    assert!(!a.paired_with("a", "c"));
    assert!(!b.paired_with("a", "b"));
    assert!(!passwords(1).paired_with("a", "b"));
    let changed = passwords(2)
        .with_partner(&f.dir, &f.site, "b", "a")
        .unwrap();
    let now = SystemTime::now();
    assert!(passwords(1).issue_partner("one", "b", true, now).is_none());
    assert!(a.issue_partner("one", "c", true, now).is_none());
    assert!(a.issue_partner("unknown", "b", true, now).is_none());
    let ticket = a.issue_partner("one", "b", true, now).unwrap();
    assert!(token_valid(&ticket));
    let file = path(&f.dir, &ticket);
    assert_eq!(file.metadata().unwrap().mode() & 0o777, 0o600);
    assert!(!file
        .file_name()
        .unwrap()
        .to_str()
        .unwrap()
        .contains(&ticket));
    assert_eq!(fs::read(file).unwrap().len(), 40);
    assert!(!a.redeem_partner("one", &ticket, true, now));
    assert!(!c.redeem_partner("one", &ticket, true, now));
    assert!(!b.redeem_partner("two", &ticket, true, now));
    assert!(!b.redeem_partner("one", &ticket, false, now));
    assert!(!b.redeem_partner("one", &ticket, true, now - Duration::from_secs(1)));
    assert!(!changed.redeem_partner("one", &ticket, true, now));
    assert!(b.redeem_partner("one", &ticket, true, now));
    assert!(!b.redeem_partner("one", &ticket, true, now));
    let back = b.issue_partner("two", "a", false, now).unwrap();
    assert!(!a.redeem_partner("two", &back, true, now));
    assert!(a.redeem_partner("two", &back, false, now));
    let stale = b.issue_partner("two", "a", true, now).unwrap();
    assert!(!a.redeem_partner("two", &stale, true, now + Duration::from_secs(TTL)));
}

#[test]
fn concurrent_claims_across_independent_stores_have_one_winner() {
    let fixture = Fixture::new();
    let source = fixture.service("a", "b");
    let now = SystemTime::now();
    let token = source.issue_partner("one", "b", true, now).unwrap();
    let start = std::sync::Barrier::new(8);
    std::thread::scope(|scope| {
        let claims: Vec<_> = (0..8)
            .map(|_| {
                scope.spawn(|| {
                    let target = fixture.service("b", "a");
                    start.wait();
                    target.redeem_partner("one", &token, true, now)
                })
            })
            .collect();
        let accepted = claims
            .into_iter()
            .filter_map(|t| t.join().unwrap().then_some(()))
            .count();
        assert_eq!(accepted, 1);
    });
}

#[test]
fn stale_tickets_are_swept_without_displacing_live_ones_or_unrelated_files() {
    let f = Fixture::new();
    let unrelated = f.dir.join("unrelated");
    fs::write(&unrelated, b"keep").unwrap();
    let a = f.service("a", "b");
    let b = f.service("b", "a");
    let now = SystemTime::now();
    let first = a.issue_partner("one", "b", false, now).unwrap();
    for _ in 1..MAX_TICKETS {
        a.issue_partner("one", "b", false, now).unwrap();
    }
    assert!(b.issue_partner("two", "a", false, now).is_none());
    assert!(b.redeem_partner("one", &first, false, now));
    let later = now + Duration::from_secs(TTL);
    let next = b.issue_partner("two", "a", true, later).unwrap();
    assert_eq!(fs::read_dir(&f.dir).unwrap().count(), 2);
    assert!(a.redeem_partner("two", &next, true, later));
    assert_eq!(fs::read(unrelated).unwrap(), b"keep");
}

#[test]
fn unsafe_directories_changed_files_and_modified_proofs_fail_closed() {
    let f = Fixture::new();
    let untrusted = f.root.join("link");
    symlink(&f.dir, &untrusted).unwrap();
    assert!(passwords(1)
        .with_partner(&untrusted, &f.site, "a", "b")
        .is_err());
    assert!(passwords(1)
        .with_partner(&f.site, &f.site, "a", "b")
        .is_err());
    assert!(passwords(1)
        .with_partner(&f.dir, &f.site, "a", "a")
        .is_err());
    let a = f.service("a", "b");
    let b = f.service("b", "a");
    let now = SystemTime::now();
    let token = a.issue_partner("one", "b", true, now).unwrap();
    let file = path(&f.dir, &token);
    let mut bytes = fs::read(&file).unwrap();
    bytes[8] ^= 1;
    fs::write(&file, bytes).unwrap();
    assert!(!b.redeem_partner("one", &token, true, now));
    let good = a.issue_partner("one", "b", true, now).unwrap();
    let target = path(&f.dir, &good);
    let moved = f.root.join("original");
    fs::rename(&target, &moved).unwrap();
    symlink(&moved, &target).unwrap();
    assert!(!b.redeem_partner("one", &good, true, now));
    assert!(a.issue_partner("one", "b", true, now).is_none());
    assert!(moved.exists());
    fs::remove_file(&target).unwrap();
    fs::hard_link(&moved, &target).unwrap();
    assert!(!b.redeem_partner("one", &good, true, now));
    fs::remove_file(&moved).unwrap();
    fs::set_permissions(&f.dir, fs::Permissions::from_mode(0o755)).unwrap();
    assert!(!b.redeem_partner("one", &good, true, now));
    assert!(passwords(1)
        .with_partner(&f.dir, &f.site, "a", "b")
        .is_err());
    fs::set_permissions(&f.dir, fs::Permissions::from_mode(0o700)).unwrap();
    fs::rename(&f.dir, f.root.join("previous")).unwrap();
    fs::DirBuilder::new().mode(0o700).create(&f.dir).unwrap();
    assert!(a.issue_partner("one", "b", true, now).is_none());
}
