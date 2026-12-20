use jotkit::resource::{AccessError, Cache, Outcome, State};

type Data = Cache<&'static str, String, &'static str>;

fn cache(limit: usize) -> Data {
    Cache::new(limit.try_into().unwrap())
}

#[test]
fn k05_detach_only_the_last_reader_and_ignore_late_success_and_failure() {
    let mut cache = cache(1);
    let (home, first) = cache.subscribe("me").unwrap();
    let first = first.unwrap();
    let (settings, shared) = cache.subscribe("me").unwrap();
    assert!(shared.is_none());
    assert!(cache.unsubscribe(home).unwrap().is_none());
    assert_eq!(cache.state(&settings), Ok(State::Loading));
    let cancel = cache.unsubscribe(settings).unwrap().unwrap();
    assert!(cancel.same_request(&first));
    assert!(!cache.finish_read(&first, Ok("obsolete".into())));
    let (new, second) = cache.subscribe("me").unwrap();
    let second = second.unwrap();
    assert!(!first.same_request(&second));
    assert!(!cache.finish_read(&first, Err("late failure")));
    assert_eq!(cache.state(&new), Ok(State::Loading));
    assert!(cache.finish_read(&second, Ok("new".into())));
    assert!(!cache.finish_read(&second.clone(), Err("duplicate")));
    assert_eq!(cache.state(&new).unwrap().value().unwrap(), "new");
}

#[test]
fn failure_is_typed_retry_is_explicit_refresh_keeps_the_confirmed_value() {
    let mut cache = cache(1);
    let (first, request) = cache.subscribe("me").unwrap();
    assert!(cache.finish_read(&request.unwrap(), Err("offline")));
    let (second, shared) = cache.subscribe("me").unwrap();
    assert!(shared.is_none());
    assert_eq!(cache.state(&second), Ok(State::Failed(&"offline")));
    let retry = cache.refresh(&second).unwrap().unwrap();
    assert!(cache.refresh(&first).unwrap().is_none());
    assert_eq!(cache.state(&first), Ok(State::Loading));
    let sam = String::from("Sam");
    assert!(cache.finish_read(&retry, Ok(sam.clone())));
    let read = cache.refresh(&first).unwrap().unwrap();
    assert_eq!(cache.state(&second), Ok(State::Refreshing(&sam)));
    assert!(cache.finish_read(&read, Err("timeout")));
    assert_eq!(
        cache.state(&second),
        Ok(State::RefreshFailed(&sam, &"timeout"))
    );
    assert_eq!(cache.state(&first).unwrap().error(), Some(&"timeout"));
    let retry = cache.refresh(&second).unwrap().unwrap();
    assert_eq!(cache.state(&first), Ok(State::Refreshing(&sam)));
    assert!(cache.finish_read(&retry, Ok(sam.clone())));
    assert_eq!(cache.state(&second), Ok(State::Ready(&sam)));
}

#[test]
fn write_fences_reads_before_completion_and_only_one_confirmation_can_publish() {
    let mut cache = cache(1);
    let (editor, first) = cache.subscribe("me").unwrap();
    let first = first.unwrap();
    let save = cache.begin_write(&editor).unwrap();
    assert!(save.cancel.unwrap().same_request(&first));
    assert_eq!(save.write.key(), &"me");
    assert!(matches!(cache.begin_write(&editor), Err(AccessError::Busy)));
    assert!(!cache.finish_read(&first, Err("old transport")));
    let (home, deferred) = cache.subscribe("me").unwrap();
    assert!(deferred.is_none() && cache.saving(&home).unwrap());
    assert!(cache.refresh(&home).unwrap().is_none());
    let saved = cache
        .finish_write(&save.write, Outcome::Confirmed("Mira".into()))
        .unwrap();
    assert!(saved.read.is_none());
    assert!(!cache.saving(&home).unwrap());
    let newer = cache.begin_write(&home).unwrap();
    assert!(cache
        .finish_write(&save.write, Outcome::Confirmed("wrong".into()))
        .is_none());
    assert!(cache.saving(&home).unwrap());
    let rejected = cache.finish_write(&newer.write, Outcome::Rejected).unwrap();
    assert!(rejected.read.is_none());
    assert_eq!(cache.state(&editor), Ok(State::Ready(&"Mira".to_owned())));
}

#[test]
fn rejected_first_write_releases_blocked_demand_without_turning_into_a_read_error() {
    let mut cache = cache(1);
    let (home, read) = cache.subscribe("me").unwrap();
    let save = cache.begin_write(&home).unwrap();
    let retry = cache
        .finish_write(&save.write, Outcome::Rejected)
        .unwrap()
        .read
        .unwrap();
    assert!(!read.unwrap().same_request(&retry));
    assert_eq!(cache.state(&home), Ok(State::Loading));
    assert!(cache.finish_read(&retry, Ok("Sam".into())));
}

#[test]
fn interrupted_write_needs_reconciliation_even_if_the_first_reconciliation_fails() {
    let mut cache = cache(1);
    let (player, read) = cache.subscribe("score").unwrap();
    assert!(cache.finish_read(&read.unwrap(), Ok("5".into())));
    let score = cache.begin_write(&player).unwrap();
    let reconcile = cache
        .finish_write(&score.write, Outcome::Uncertain)
        .unwrap()
        .read
        .unwrap();
    assert!(matches!(
        cache.begin_write(&player),
        Err(AccessError::Reconcile)
    ));
    assert_eq!(cache.state(&player), Ok(State::Refreshing(&"5".to_owned())));
    assert!(cache.finish_read(&reconcile, Err("offline")));
    assert!(matches!(
        cache.begin_write(&player),
        Err(AccessError::Reconcile)
    ));
    let retry = cache.refresh(&player).unwrap().unwrap();
    assert!(cache.finish_read(&retry, Ok("10".into())));
    assert_eq!(cache.state(&player), Ok(State::Ready(&"10".to_owned())));
    assert!(cache.begin_write(&player).is_ok());
}

#[test]
fn writes_outlive_a_view_but_not_a_session_even_for_the_same_account() {
    let mut cache = cache(1);
    let (editor, _) = cache.subscribe("me").unwrap();
    let save = cache.begin_write(&editor).unwrap();
    assert!(cache.unsubscribe(editor).unwrap().is_none());
    assert!(matches!(
        cache.subscribe("other"),
        Err(AccessError::Capacity)
    ));
    assert!(cache
        .finish_write(&save.write, Outcome::Confirmed("Mira".into()))
        .unwrap()
        .read
        .is_none());
    let (home, reused) = cache.subscribe("me").unwrap();
    assert!(reused.is_none());
    let late = cache.begin_write(&home).unwrap();
    assert!(cache.clear().is_empty());
    let (next, read) = cache.subscribe("me").unwrap();
    assert_eq!(cache.state(&home), Err(AccessError::Disposed));
    assert_eq!(cache.saving(&home), Err(AccessError::Disposed));
    assert!(matches!(cache.refresh(&home), Err(AccessError::Disposed)));
    assert!(matches!(
        cache.unsubscribe(home),
        Err(AccessError::Disposed)
    ));
    assert!(cache
        .finish_write(&late.write, Outcome::Confirmed("wrong".into()))
        .is_none());
    assert!(cache.finish_write(&late.write, Outcome::Rejected).is_none());
    assert_eq!(cache.state(&next), Ok(State::Loading));
    let cancel = cache.clear();
    assert_eq!(cancel.len(), 1);
    assert!(cancel[0].same_request(&read.unwrap()));
}

#[test]
fn separate_caches_and_reused_keys_never_accept_each_others_work() {
    let mut a = cache(1);
    let mut b = cache(1);
    let (a_sub, a_read) = a.subscribe("me").unwrap();
    let (b_sub, b_read) = b.subscribe("me").unwrap();
    let a_read = a_read.unwrap();
    assert!(!b.finish_read(&a_read, Ok("A".into())));
    assert!(!a.finish_read(&b_read.unwrap(), Err("B")));
    assert_eq!(a.state(&b_sub), Err(AccessError::Disposed));
    let a_save = a.begin_write(&a_sub).unwrap();
    let b_save = b.begin_write(&b_sub).unwrap();
    assert!(b.finish_write(&a_save.write, Outcome::Rejected).is_none());
    assert!(a
        .finish_write(&b_save.write, Outcome::Confirmed("B".into()))
        .is_none());
    assert!(b.saving(&b_sub).unwrap() && a.saving(&a_sub).unwrap());
}

#[test]
fn lru_promotes_an_idle_hit_and_never_evicts_a_live_value() {
    let mut cache = cache(2);
    for key in ["a", "b"] {
        let (sub, read) = cache.subscribe(key).unwrap();
        assert!(cache.finish_read(&read.unwrap(), Ok(key.to_owned())));
        cache.unsubscribe(sub).unwrap();
    }
    let (a, reused) = cache.subscribe("a").unwrap();
    assert!(reused.is_none());
    cache.unsubscribe(a).unwrap();
    let (c, c_read) = cache.subscribe("c").unwrap();
    let (a, reused) = cache.subscribe("a").unwrap();
    assert!(reused.is_none());
    assert!(matches!(cache.subscribe("b"), Err(AccessError::Capacity)));
    assert_eq!(cache.state(&a), Ok(State::Ready(&"a".to_owned())));
    let c_read = c_read.unwrap();
    cache.unsubscribe(c).unwrap();
    let (b, read) = cache.subscribe("b").unwrap();
    assert!(read.is_some());
    assert!(!cache.finish_read(&c_read, Ok("late c".into())));
    assert_eq!(cache.state(&b), Ok(State::Loading));
}

#[test]
fn an_implicitly_dropped_screen_cannot_pin_data_or_revive_a_late_result() {
    let mut cache = cache(1);
    let (first, initial) = cache.subscribe("me").unwrap();
    let initial = initial.unwrap();
    let (second, _) = cache.subscribe("me").unwrap();
    drop(first);
    assert!(cache.finish_read(&initial, Ok("Sam".into())));
    let late = cache.refresh(&second).unwrap().unwrap();
    drop(second);
    assert!(!cache.finish_read(&late, Ok("obsolete".into())));
    let (third, fresh) = cache.subscribe("me").unwrap();
    assert!(!late.same_request(&fresh.unwrap()));
    assert!(!cache.finish_read(&late, Err("late error")));
    assert_eq!(
        cache.state(&third),
        Ok(State::Refreshing(&"Sam".to_owned()))
    );
    drop(third);
    let (fourth, request) = cache.subscribe("different").unwrap();
    assert_eq!(request.unwrap().key(), &"different");
    assert_eq!(cache.state(&fourth), Ok(State::Loading));
}
