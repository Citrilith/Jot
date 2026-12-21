use jotkit::{json, wire_conflicts, wire_resolve};

#[test]
fn automatic_merge_is_symmetric_and_handles_all_field_cases() {
    for a in 0..=2 {
        for b in 0..=2 {
            for c in 0..=2 {
                let record = |value| json!({"id":"stable", "seats":value});
                let (base, mine, theirs) = (record(a), record(b), record(c));
                let conflict = a != b && a != c && b != c;
                let expected = (!conflict).then(|| record(if b == a { c } else { b }));
                assert_eq!(wire_resolve(&base, &mine, &theirs, &[], &[]), expected);
                assert_eq!(wire_resolve(&base, &theirs, &mine, &[], &[]), expected);
                assert_eq!(
                    wire_conflicts(&base, &mine, &theirs).len(),
                    usize::from(conflict)
                );
            }
        }
    }
}

#[test]
fn resolve_exact_overlaps_preserving_independent_fields_and_latest_version() {
    let base = json!({"id":1,"version":1,"title":"old","room":"A","time":0,"notes":null,"tags":[]});
    let mine =
        json!({"id":1,"version":1,"title":"mine","room":"B","time":0,"notes":"new","tags":[1]});
    let theirs =
        json!({"id":1,"version":2,"title":"old","room":"C","time":1,"notes":"new","tags":[2]});
    assert_eq!(wire_conflicts(&base, &mine, &theirs), ["room", "tags"]);
    let resolve = |a: &[&str], b: &[&str]| {
        let names = |list: &[&str]| list.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        wire_resolve(&base, &mine, &theirs, &names(a), &names(b))
    };
    assert_eq!(
        resolve(&["room"], &["tags"]),
        Some(json!({
            "id":1,"version":2,"title":"mine","room":"B","time":1,"notes":"new","tags":[2]
        }))
    );
    assert_eq!(resolve(&["room"], &[]), None);
    assert_eq!(resolve(&["room"], &["room"]), None);
    assert_eq!(resolve(&["tags", "tags"], &[]), None);
    assert_eq!(resolve(&["time"], &["room"]), None);
    assert_eq!(resolve(&["tags", "room"], &["title"]), None);
}

#[test]
fn never_apply_a_choice_to_another_record_or_an_unknown_shape() {
    let base = json!({"id":1,"title":"original"});
    let mine = json!({"id":1,"title":"mine"});
    let latest = json!({"id":"1","title":"theirs"});
    assert!(wire_resolve(&base, &mine, &latest, &["title".into()], &[]).is_none());
    assert!(wire_resolve(&base, &latest, &base, &[], &[]).is_none());
    assert!(wire_resolve(&base, &mine, &json!({"id":1,"name":"x"}), &[], &[]).is_none());
    assert!(wire_resolve(&base, &mine, &json!(null), &[], &[]).is_none());
}
