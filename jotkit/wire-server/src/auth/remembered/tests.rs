use super::*;
use crate::auth::{Verifier, Verifiers, ALGORITHM};
use std::{
    os::unix::fs::{symlink, DirBuilderExt, PermissionsExt},
    sync::Arc,
    time::Duration,
};
use tokio::sync::Semaphore;

const ORIGIN: &str = "https://events.test";
const KIND: &str = "native-v1";
fn now() -> SystemTime {
    UNIX_EPOCH + Duration::from_secs(1_000_000_000)
}

struct Fixture {
    root: PathBuf,
    site: PathBuf,
    path: PathBuf,
}

impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("grants-{}", random().unwrap()));
        let site = root.join("public");
        let path = root.join("sessions");
        fs::DirBuilder::new().mode(0o700).create(&root).unwrap();
        fs::DirBuilder::new().mode(0o700).create(&site).unwrap();
        Self { root, site, path }
    }

    fn open(&self) -> io::Result<Remembered> {
        self.scoped(ORIGIN, "summer", 1)
    }

    fn scoped(&self, origin: &str, event: &str, generation: u8) -> io::Result<Remembered> {
        let passwords = Passwords {
            partner: None,
            data: Verifiers {
                algorithm: ALGORITHM.into(),
                accounts: ["one", "two"]
                    .into_iter()
                    .map(|id| {
                        (
                            id.into(),
                            Verifier {
                                salt: [generation; 16],
                                tag: [1; 32],
                            },
                        )
                    })
                    .collect(),
            },
            attempts: Default::default(),
            workers: Arc::new(Semaphore::new(1)),
        };
        Remembered::open(&self.path, &self.site, origin, event, &passwords)
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

#[test]
fn devices_survive_restarts_and_revoke_independently() {
    let fixture = Fixture::new();
    let mut store = fixture.open().unwrap();
    assert!(fixture.open().is_err());
    assert!(store.issue("unknown", KIND, now()).is_err());
    assert!(store.issue("one", "", now()).is_err());
    let phone = store.issue("one", KIND, now()).unwrap();
    let desk = store.issue("one", "desk-v1", now()).unwrap();
    let disk = fs::read_to_string(&fixture.path).unwrap();
    for value in [&phone.id, &phone.token, &desk.id, &desk.token] {
        assert!(token_valid(value));
        assert!(!disk.contains(value));
    }
    assert!(phone.id != phone.token && phone.token != desk.token && phone.id != desk.id);
    assert_eq!(fixture.path.metadata().unwrap().mode() & 0o777, 0o600);
    drop(store);
    let mut reopened = fixture.open().unwrap();
    assert_eq!(
        reopened.resolve(&phone.id, &phone.token, KIND, now()),
        Some("one")
    );
    for (token, kind) in [
        (&desk.token, KIND),
        (&phone.id, KIND),
        (&phone.token, "browser-v1"),
    ] {
        assert_eq!(reopened.resolve(&phone.id, token, kind, now()), None);
        assert!(!reopened.revoke(&phone.id, token, kind).unwrap());
    }
    assert_eq!(fs::read_to_string(&fixture.path).unwrap(), disk);
    assert!(reopened.revoke(&phone.id, &phone.token, KIND).unwrap());
    assert!(!reopened.revoke(&phone.id, &phone.token, KIND).unwrap());
    drop(reopened);
    let reopened = fixture.open().unwrap();
    assert_eq!(reopened.resolve(&phone.id, &phone.token, KIND, now()), None);
    assert_eq!(reopened.remaining(&phone.id, now()), 0);
    assert_eq!(
        reopened.resolve(&desk.id, &desk.token, "desk-v1", now()),
        Some("one")
    );
}

#[test]
fn only_an_active_linked_bearer_can_forget_a_missing_grant_cookie() {
    use crate::auth::{Activity, Sessions, IDLE};
    use std::time::Instant;
    let fixture = Fixture::new();
    let mut store = fixture.open().unwrap();
    let device = store.issue("one", KIND, now()).unwrap();
    let mut sessions = Sessions::new(true);
    let start = Instant::now();
    let plain = sessions.issue(1, start).unwrap();
    let old = sessions.issue_linked(1, start, &device.id).unwrap();
    assert!(!sessions.revoke_linked(&plain, start, &mut store).unwrap());
    assert!(!sessions
        .revoke_linked(&device.id, start, &mut store)
        .unwrap());
    assert!(!sessions
        .revoke_linked(&old, start + IDLE, &mut store)
        .unwrap());
    let time = start + IDLE;
    let a = sessions.issue_linked(1, time, &device.id).unwrap();
    let b = sessions.issue_linked(1, time, &device.id).unwrap();
    assert!(sessions.revoke_linked(&a, time, &mut store).unwrap());
    assert_eq!(sessions.account(&b, time, Activity::Request), None);
    drop(store);
    assert_eq!(
        fixture
            .open()
            .unwrap()
            .resolve(&device.id, &device.token, KIND, now()),
        None
    );
}

#[test]
fn fixed_deadline_does_not_slide_on_use() {
    let fixture = Fixture::new();
    let mut store = fixture.open().unwrap();
    let grant = store.issue("one", KIND, now()).unwrap();
    let end = now() + Duration::from_secs(30 * 24 * 60 * 60);
    let second = Duration::from_secs(1);
    let check = |when| store.resolve(&grant.id, &grant.token, KIND, when);
    assert_eq!(check(now() - second), None);
    assert_eq!(store.remaining(&grant.id, now()), 2_592_000);
    assert_eq!(check(end - second), Some("one"));
    assert_eq!(store.remaining(&grant.id, end - second), 1);
    assert_eq!(check(end), None);
    assert_eq!(store.remaining(&grant.id, end), 0);
}

#[test]
fn scope_changes_permanently_retire_old_grants() {
    let fixture = Fixture::new();
    assert!(fixture.scoped("http://events.test", "summer", 1).is_err());
    assert!(fixture.scoped(ORIGIN, "", 1).is_err());
    for (origin, event, generation) in [
        ("https://other.test", "summer", 1),
        (ORIGIN, "winter", 1),
        (ORIGIN, "summer", 2),
    ] {
        let grant = fixture.open().unwrap().issue("one", KIND, now()).unwrap();
        let other = fixture.scoped(origin, event, generation).unwrap();
        assert_eq!(other.resolve(&grant.id, &grant.token, KIND, now()), None);
        drop(other);
        assert_eq!(
            fixture
                .open()
                .unwrap()
                .resolve(&grant.id, &grant.token, KIND, now()),
            None
        );
    }
}

#[test]
fn changing_a_saved_row_cannot_reassign_a_grant_or_extend_it() {
    let fixture = Fixture::new();
    let mut store = fixture.open().unwrap();
    let grant = store.issue("one", KIND, now()).unwrap();
    store.data.rows[0].account = "two".into();
    assert_eq!(store.resolve(&grant.id, &grant.token, KIND, now()), None);
    store.data.rows[0].account = "one".into();
    store.data.rows[0].issued += 1;
    assert_eq!(
        store.resolve(
            &grant.id,
            &grant.token,
            KIND,
            now() + Duration::from_secs(2)
        ),
        None
    );
}

#[test]
fn quota_is_bounded_and_expired_rows_are_reclaimed() {
    let fixture = Fixture::new();
    let mut store = fixture.open().unwrap();
    let first = store.issue("one", KIND, now()).unwrap();
    for _ in 1..MAX_PER_ACCOUNT {
        store.issue("one", KIND, now()).unwrap();
    }
    assert!(store.issue("one", KIND, now()).is_err());
    assert_eq!(
        store.resolve(&first.id, &first.token, KIND, now()),
        Some("one")
    );
    store.issue("two", KIND, now()).unwrap();
    store
        .data
        .rows
        .resize(MAX_GRANTS, store.data.rows[0].clone());
    assert!(store.issue("two", KIND, now()).is_err());
    store
        .issue("one", KIND, now() + Duration::from_secs(REMEMBER_SECONDS))
        .unwrap();
    assert_eq!(store.data.rows.len(), 1);
    assert_eq!(store.remaining(&first.id, now()), 0);
}

#[test]
fn reject_public_files_links_malformed_snapshots_and_lock_aliases() {
    let mut fixture = Fixture::new();
    fixture.path = fixture.site.join("sessions");
    assert!(fixture.open().is_err());
    assert_eq!(fs::read_dir(&fixture.site).unwrap().count(), 0);
    fixture.path = fixture.root.join("sessions");
    let target = fixture.root.join("private");
    create(&target).unwrap();
    let lock = fixture.root.join("sessions.lock");
    symlink(&target, &lock).unwrap();
    assert!(fixture.open().is_err());
    fs::remove_file(&lock).unwrap();
    symlink(&target, &fixture.path).unwrap();
    assert!(fixture.open().is_err());
    fs::remove_file(&fixture.path).unwrap();
    fixture.open().unwrap();
    fs::hard_link(&fixture.path, fixture.root.join("copy")).unwrap();
    assert!(fixture.open().is_err());
    fs::remove_file(fixture.root.join("copy")).unwrap();
    fs::set_permissions(&fixture.path, fs::Permissions::from_mode(0o644)).unwrap();
    assert!(fixture.open().is_err());
    fs::set_permissions(&fixture.path, fs::Permissions::from_mode(0o600)).unwrap();
    fs::write(&fixture.path, b"broken").unwrap();
    assert!(fixture.open().is_err());
    assert_eq!(fs::read(&fixture.path).unwrap(), b"broken");
}

#[test]
fn writes_stop_when_the_directory_becomes_public_or_the_lock_disappears() {
    let fixture = Fixture::new();
    let mut store = fixture.open().unwrap();
    fs::set_permissions(&fixture.root, fs::Permissions::from_mode(0o755)).unwrap();
    assert!(store.issue("one", KIND, now()).is_err());
    fs::set_permissions(&fixture.root, fs::Permissions::from_mode(0o700)).unwrap();
    fs::remove_file(fixture.root.join("sessions.lock")).unwrap();
    assert!(store.issue("one", KIND, now()).is_err());
    assert!(store.data.rows.is_empty());
}

#[test]
fn failed_writes_leave_grants_and_the_original_snapshot_intact() {
    let fixture = Fixture::new();
    let mut store = fixture.open().unwrap();
    let grant = store.issue("one", KIND, now()).unwrap();
    let old = fixture.root.join("original");
    fs::rename(&fixture.path, &old).unwrap();
    fs::write(&fixture.path, b"replacement").unwrap();
    assert!(store.issue("two", KIND, now()).is_err());
    assert!(store.revoke(&grant.id, &grant.token, KIND).is_err());
    assert_eq!(store.data.rows.len(), 1);
    assert_eq!(
        store.resolve(&grant.id, &grant.token, KIND, now()),
        Some("one")
    );
    assert_eq!(fs::read(&fixture.path).unwrap(), b"replacement");
    drop(store);
    fs::rename(old, &fixture.path).unwrap();
    assert_eq!(
        fixture
            .open()
            .unwrap()
            .resolve(&grant.id, &grant.token, KIND, now()),
        Some("one")
    );
    assert_eq!(fs::read_dir(&fixture.root).unwrap().count(), 3);
}
