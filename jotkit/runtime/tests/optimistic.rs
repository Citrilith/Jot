use jotkit::resource::{AccessError, Next, Optimistic, Outcome, State, Subscription};

#[derive(Clone, Debug, PartialEq)]
struct Profile {
    name: &'static str,
    stars: i32,
}

#[derive(Clone)]
enum Edit {
    Rename(&'static str),
    Star(i32),
}

fn apply(value: &mut Profile, edit: &Edit) {
    match *edit {
        Edit::Rename(name) => value.name = name,
        Edit::Star(n) => value.stars += n,
    }
}

const BASE: Profile = Profile {
    name: "Sam",
    stars: 2,
};
type Store = Optimistic<u32, Profile, &'static str, Edit>;

fn store(keys: usize, edits: usize) -> Store {
    Store::new(keys.try_into().unwrap(), edits.try_into().unwrap(), apply)
}

fn loaded(cache: &mut Store, key: u32) -> Subscription<u32> {
    let (sub, read) = cache.subscribe(key).unwrap();
    assert!(matches!(
        cache.finish_read(&read.unwrap(), Ok(BASE)),
        Some(Next::Idle)
    ));
    sub
}

#[test]
fn k06_rejected_edit_is_removed_and_newer_edits_survive_normalization() {
    let mut cache = store(1, 3);
    let profile = loaded(&mut cache, 1);
    let (home, extra) = cache.subscribe(1).unwrap();
    assert!(extra.is_none());
    let late = cache.refresh(&home).unwrap().unwrap();
    let first = cache.enqueue(&profile, Edit::Rename("Sammy")).unwrap();
    let second = cache.enqueue(&profile, Edit::Star(3)).unwrap();
    let third = cache.enqueue(&profile, Edit::Rename("Ada")).unwrap();
    assert!(second.send.is_none() && third.send.is_none());
    let sending = first.send.unwrap();
    assert!(sending.id.same_edit(&first.id) && !sending.id.same_edit(&third.id));
    assert!(sending.cancel.unwrap().same_request(&late));
    assert_eq!(sending.confirmed, BASE);
    assert_eq!(cache.confirmed(&home).unwrap(), State::Ready(&BASE));
    assert_eq!(
        cache.visible(&home).unwrap(),
        Some(Profile {
            name: "Ada",
            stars: 5
        })
    );
    assert!(cache.finish_read(&late, Err("old")).is_none());
    let Next::Send(star) = cache
        .finish_write(&sending.write, Outcome::Rejected)
        .unwrap()
    else {
        panic!("the second edit must be released")
    };
    assert!(cache
        .finish_write(&sending.write, Outcome::Confirmed(BASE))
        .is_none());
    assert_eq!(cache.pending(&home), Ok(2));
    assert!(star.id.same_edit(&second.id));
    assert_eq!(star.confirmed, BASE);
    assert_eq!(
        cache.visible(&profile).unwrap(),
        Some(Profile {
            name: "Ada",
            stars: 5
        })
    );
    // The server normalized a different field and counted one extra star.
    let actual = Profile {
        name: "SAM",
        stars: 6,
    };
    let Next::Send(rename) = cache
        .finish_write(&star.write, Outcome::Confirmed(actual.clone()))
        .unwrap()
    else {
        panic!("expected the new name")
    };
    assert_eq!(rename.confirmed, actual);
    assert!(rename.id.same_edit(&third.id));
    assert_eq!(
        cache.visible(&home).unwrap(),
        Some(Profile {
            name: "Ada",
            stars: 6
        })
    );
    assert!(matches!(
        cache.finish_write(&rename.write, Outcome::Rejected),
        Some(Next::Idle)
    ));
    assert_eq!(cache.visible(&home).unwrap(), Some(actual));
    assert_eq!(cache.visible(&home), cache.visible(&profile));
    assert_eq!(cache.pending(&profile), Ok(0));
}

#[test]
fn uncertain_write_is_not_replayed_and_the_next_starts_from_the_reconciled_base() {
    let mut cache = store(1, 3);
    let owner = loaded(&mut cache, 1);
    let first = cache.enqueue(&owner, Edit::Star(10)).unwrap().send.unwrap();
    let next = cache.enqueue(&owner, Edit::Star(2)).unwrap();
    let Next::Read(read) = cache
        .finish_write(&first.write, Outcome::Uncertain)
        .unwrap()
    else {
        panic!("expected a reconciliation read")
    };
    assert_eq!(cache.pending(&owner), Ok(1));
    assert_eq!(cache.visible(&owner).unwrap().unwrap().stars, 4);
    assert!(matches!(
        cache.enqueue(&owner, Edit::Star(8)),
        Err(AccessError::Reconcile)
    ));
    assert!(cache.refresh(&owner).unwrap().is_none());
    assert!(matches!(
        cache.finish_read(&read, Err("offline")),
        Some(Next::Idle)
    ));
    assert_eq!(
        cache.confirmed(&owner),
        Ok(State::RefreshFailed(&BASE, &"offline"))
    );
    assert!(matches!(
        cache.enqueue(&owner, Edit::Star(8)),
        Err(AccessError::Reconcile)
    ));
    let retry = cache.refresh(&owner).unwrap().unwrap();
    assert!(cache.finish_read(&read, Ok(BASE)).is_none());
    let fresh = Profile {
        name: "Sam",
        stars: 12,
    };
    let Next::Send(send) = cache.finish_read(&retry, Ok(fresh.clone())).unwrap() else {
        panic!("expected the second edit only")
    };
    assert!(send.id.same_edit(&next.id));
    assert_eq!(send.confirmed, fresh);
    assert_eq!(cache.visible(&owner).unwrap().unwrap().stars, 14);
    assert!(cache.finish_read(&retry, Ok(BASE)).is_none());
    let final_value = Profile {
        name: "Sam",
        stars: 14,
    };
    assert!(matches!(
        cache.finish_write(&send.write, Outcome::Confirmed(final_value.clone())),
        Some(Next::Idle)
    ));
    assert_eq!(cache.visible(&owner).unwrap(), Some(final_value));
    assert_eq!(cache.pending(&owner), Ok(0));
}

#[test]
fn no_invented_base_and_separate_key_queues_can_run_in_parallel() {
    let mut cache = store(2, 2);
    let (a, read) = cache.subscribe(1).unwrap();
    assert_eq!(cache.visible(&a), Ok(None));
    assert!(matches!(
        cache.enqueue(&a, Edit::Star(1)),
        Err(AccessError::NoValue)
    ));
    assert!(matches!(
        cache.finish_read(&read.unwrap(), Ok(BASE)),
        Some(Next::Idle)
    ));
    let b = loaded(&mut cache, 2);
    let first = cache.enqueue(&a, Edit::Star(1)).unwrap().send.unwrap();
    assert!(cache.enqueue(&a, Edit::Star(1)).unwrap().send.is_none());
    assert!(matches!(
        cache.enqueue(&a, Edit::Star(1)),
        Err(AccessError::Capacity)
    ));
    let other = cache.enqueue(&b, Edit::Star(30)).unwrap().send.unwrap();
    assert_eq!(cache.visible(&a).unwrap().unwrap().stars, 4);
    assert_eq!(cache.visible(&b).unwrap().unwrap().stars, 32);
    assert!(matches!(
        cache.finish_write(&other.write, Outcome::Rejected),
        Some(Next::Idle)
    ));
    assert_eq!(cache.pending(&a), Ok(2));
    assert!(cache.refresh(&a).unwrap().is_none());
    let Next::Send(next) = cache.finish_write(&first.write, Outcome::Rejected).unwrap() else {
        panic!("no intermediate GET")
    };
    assert!(next.cancel.is_none());
    assert_eq!(cache.visible(&a).unwrap().unwrap().stars, 3);
    assert!(matches!(
        cache.finish_write(&next.write, Outcome::Rejected),
        Some(Next::Idle)
    ));
    assert_eq!(cache.visible(&a).unwrap(), Some(BASE));
}

#[test]
fn queue_pins_only_pending_work_and_never_crosses_owner_boundaries() {
    let mut cache = store(1, 2);
    let a = loaded(&mut cache, 1);
    let first = cache.enqueue(&a, Edit::Star(1)).unwrap().send.unwrap();
    let second = cache.enqueue(&a, Edit::Star(2)).unwrap();
    assert!(cache.unsubscribe(a).unwrap().is_none());
    assert!(matches!(cache.subscribe(2), Err(AccessError::Capacity)));
    let Next::Send(last) = cache.finish_write(&first.write, Outcome::Rejected).unwrap() else {
        panic!("the action outlives the editor")
    };
    assert!(last.id.same_edit(&second.id));
    assert!(matches!(
        cache.finish_write(&last.write, Outcome::Uncertain),
        Some(Next::Idle)
    ));
    let b = loaded(&mut cache, 2);
    let old = cache
        .enqueue(&b, Edit::Rename("old"))
        .unwrap()
        .send
        .unwrap();
    cache.clear();
    assert_eq!(cache.visible(&b), Err(AccessError::Disposed));
    let new = loaded(&mut cache, 2);
    let now = cache
        .enqueue(&new, Edit::Rename("new"))
        .unwrap()
        .send
        .unwrap();
    assert!(cache
        .finish_write(&old.write, Outcome::Confirmed(BASE))
        .is_none());
    assert_eq!(cache.pending(&new), Ok(1));
    assert_eq!(cache.visible(&new).unwrap().unwrap().name, "new");
    let mut other = store(1, 1);
    let c = loaded(&mut other, 2);
    let separate = other.enqueue(&c, Edit::Star(4)).unwrap().send.unwrap();
    assert!(cache
        .finish_write(&separate.write, Outcome::Rejected)
        .is_none());
    assert!(other.finish_write(&now.write, Outcome::Rejected).is_none());
    assert!(matches!(
        cache.enqueue(&c, Edit::Star(1)),
        Err(AccessError::Disposed)
    ));
    assert_eq!(cache.pending(&new), Ok(1));
}

// All 3^6 confirmation, rejection and lost-reply schedules. The reference
// calculation uses only the authoritative value and unprocessed edits. A sent
// edit must never see a speculative edit that comes after it.
#[test]
fn every_settlement_schedule_replays_exactly_the_remaining_edits() {
    let edits = [
        Edit::Star(1),
        Edit::Rename("Maya"),
        Edit::Star(3),
        Edit::Rename("Lee"),
        Edit::Star(7),
        Edit::Rename("Ada"),
    ];
    for scenario in 0..3_u32.pow(edits.len() as u32) {
        let mut cache = store(1, edits.len());
        let sub = loaded(&mut cache, 1);
        let mut sends = None;
        let mut ids = Vec::new();
        for (i, edit) in edits.iter().enumerate() {
            let added = cache.enqueue(&sub, edit.clone()).unwrap();
            assert_eq!(added.send.is_some(), i == 0);
            ids.push(added.id);
            sends = sends.or(added.send);
        }
        let mut confirmed = BASE;
        let mut mask = scenario;
        for (i, edit) in edits.iter().enumerate() {
            let mut projected = confirmed.clone();
            for remaining in &edits[i..] {
                apply(&mut projected, remaining);
            }
            assert_eq!(cache.visible(&sub), Ok(Some(projected)));
            let dispatch = sends.take().unwrap();
            assert!(dispatch.id.same_edit(&ids[i]));
            assert_eq!(dispatch.confirmed, confirmed);
            let result = mask % 3;
            mask /= 3;
            if result != 0 {
                apply(&mut confirmed, edit);
                // Each accepted response also contains a server-only adjustment.
                confirmed.stars += 10;
            }
            let outcome = match result {
                0 => Outcome::Rejected,
                1 => Outcome::Confirmed(confirmed.clone()),
                _ => Outcome::Uncertain,
            };
            let mut next = cache.finish_write(&dispatch.write, outcome).unwrap();
            assert!(cache
                .finish_write(&dispatch.write, Outcome::Rejected)
                .is_none());
            if result == 2 {
                let Next::Read(request) = next else {
                    panic!("missing reconciliation")
                };
                next = cache.finish_read(&request, Ok(confirmed.clone())).unwrap();
            }
            sends = match next {
                Next::Idle => None,
                Next::Send(send) => Some(send),
                Next::Read(_) => panic!("unexpected fetch"),
            };
            assert_eq!(sends.is_some(), i + 1 < edits.len());
            assert_eq!(cache.pending(&sub), Ok(edits.len() - i - 1));
            assert_eq!(cache.confirmed(&sub), Ok(State::Ready(&confirmed)));
        }
        assert_eq!(cache.visible(&sub).unwrap(), Some(confirmed));
    }
}
