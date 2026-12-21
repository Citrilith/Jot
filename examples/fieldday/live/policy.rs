//! Fieldday's offline writes are restricted to organizer session edits and
//! creations. The full board and account credentials never enter the queue.
use jotkit::outbox::{Decision, Policy};
use jotkit::{json, Value};
use std::collections::BTreeSet;

pub struct Festival;

const FIELDS: [&str; 6] = ["title", "place", "detail", "kind", "seats", "time"];
const TEXT: [&str; 3] = ["title", "place", "detail"];
const HOURS: &[&str] = &[
    "8:00 AM", "9:00 AM", "10:00 AM", "11:00 AM", "12:00 PM", "1:00 PM", "2:00 PM", "3:00 PM",
    "4:00 PM", "5:00 PM", "6:30 PM", "7:00 PM", "8:00 PM",
];

fn integer(v: &Value) -> Option<u64> {
    v.as_u64().filter(|&x| x <= i32::MAX as u64)
}

fn record(v: &Value, count: usize) -> bool {
    v.as_object().is_some_and(|m| m.len() == count)
}

// A new session starts with a partially empty base. Its local changes and
// every existing session must contain all three required text fields.
fn edit(v: &Value, initial: bool) -> bool {
    let (Some(id), Some(version)) = (integer(&v["id"]), integer(&v["version"])) else {
        return false;
    };
    (id == 0) == (version == 0)
        && matches!(v["seats"].as_u64(), Some(1 | 6 | 12 | 24 | 60 | 120))
        && matches!(v["kind"].as_str(), Some("Music" | "Workshop" | "Outdoors"))
        && v["time"].as_str().is_some_and(|t| HOURS.contains(&t))
        && TEXT.iter().all(|k| {
            v[*k].as_str().is_some_and(|s| {
                s.encode_utf16().count() <= 4096 && ((initial && id == 0) || !s.trim().is_empty())
            })
        })
}

fn revision(row: &Value) -> bool {
    let (base, local) = (&row["base"], &row["local"]);
    record(row, 3)
        && record(base, 8)
        && record(local, 8)
        && edit(base, true)
        && edit(local, false)
        && row["id"] == base["id"]
        && local["id"] == base["id"]
        && local["version"] == base["version"]
}

// The service can include attendance, availability or private data. Copy
// only editable fields when an event enters a draft or a rebase.
fn project(row: &Value) -> Value {
    let mut copy = json!({"id":row["id"], "version":row["version"]});
    for key in FIELDS {
        copy[key] = row[key].clone();
    }
    copy
}

fn normalized(local: &Value) -> Value {
    let mut copy = project(local);
    for key in TEXT {
        copy[key] = json!(local[key].as_str().unwrap_or_default().trim());
    }
    copy
}

// Always compare to the original intent. In a second race a field that
// happened to agree with an earlier rebase may since have changed again.
fn merge(original: &Value, latest: &Value) -> Option<Value> {
    let base = &original["base"];
    let mine = normalized(&original["local"]);
    let mut merged = latest.clone();
    for key in FIELDS {
        if mine[key] != base[key] {
            if latest[key] != base[key] && latest[key] != mine[key] {
                return None;
            }
            merged[key] = mine[key].clone();
        }
    }
    Some(merged)
}

fn valid_board(events: &[Value]) -> bool {
    let mut seen = BTreeSet::new();
    events.iter().all(|event| {
        integer(&event["id"]).is_some_and(|id| id != 0 && seen.insert(id)) && edit(event, false)
    })
}

impl Policy for Festival {
    fn intent(scope: &str, draft: &Value) -> Result<(String, Value), &'static str> {
        if draft["id"] != draft["base"]["id"]
            || !edit(&draft["base"], true)
            || !edit(&draft["local"], false)
        {
            return Err("Invalid event draft");
        }
        let row = json!({
            "id":draft["id"], "base":project(&draft["base"]), "local":project(&draft["local"]),
        });
        if !revision(&row) {
            return Err("Invalid event draft");
        }
        Ok((
            row["id"].to_string(),
            json!({"scope":scope, "original":row, "change":row}),
        ))
    }

    fn needs_snapshot(command: &Value) -> bool {
        command["change"]["id"] != 0
    }

    fn events(value: &Value) -> Option<&[Value]> {
        value["tickets"].as_array()?;
        value["events"].as_array().map(Vec::as_slice)
    }

    fn validate(scope: &str, id: &str, command: &Value) -> bool {
        let (original, change) = (&command["original"], &command["change"]);
        let Some(session) = integer(&original["id"]) else {
            return false;
        };
        if !record(command, 3)
            || command["scope"] != scope
            || !revision(original)
            || !revision(change)
            || session.to_string() != id
            || original["id"] != change["id"]
            || original["base"] == original["local"]
            || change["base"] == change["local"]
        {
            return false;
        }
        // Recovery accepts an updated command only if the same merge can
        // reproduce it. A modified file cannot add an unrelated local edit.
        original == change
            || (integer(&change["base"]["version"]) > integer(&original["base"]["version"])
                && merge(original, &change["base"]).as_ref() == Some(&change["local"]))
    }

    fn payload(command: &Value) -> Value {
        let row = normalized(&command["change"]["local"]);
        json!({
            "kind": if row["id"] == 0 { "create" } else { "edit" },
            "id": row["id"], "version": row["version"], "name": "", "email": "",
            "title": row["title"], "place": row["place"], "detail": row["detail"],
            "category": row["kind"], "time": row["time"], "seats": row["seats"],
        })
    }

    fn inspect(command: &Value, events: &[Value], draft: &Value) -> Result<Decision, &'static str> {
        let (original, change) = (&command["original"], &command["change"]);
        if draft != original {
            return Ok(Decision::Block(
                "This draft changed on this device. Review it before saving.".into(),
            ));
        }
        if !valid_board(events) {
            return Err("Invalid snapshot");
        }
        if change["id"] == 0 {
            return Ok(Decision::Send);
        }
        let Some(server) = events.iter().find(|e| e["id"] == change["id"]) else {
            return Ok(Decision::Block(
                "This session is no longer available. Your draft is still here.".into(),
            ));
        };
        let latest = project(server);
        let base = &change["base"];
        if integer(&latest["version"]) < integer(&base["version"]) {
            return Err("Obsolete snapshot");
        }
        if latest["version"] == base["version"] {
            return Ok(if latest == *base {
                Decision::Send
            } else {
                Decision::Block(
                    "The saved version could not be verified. Review your draft.".into(),
                )
            });
        }
        let Some(merged) = merge(original, &latest) else {
            return Ok(Decision::Block(
                "Two edits overlap. Review the published version and your draft before saving."
                    .into(),
            ));
        };
        if merged == latest {
            return Ok(Decision::Done);
        }
        Ok(Decision::Replace(json!({
            "scope":command["scope"], "original":original,
            "change":{"id":change["id"], "base":latest, "local":merged},
        })))
    }

    fn confirms(command: &Value, events: &[Value]) -> bool {
        // A replay can return a later version. Demand the exact post-image
        // here and let the next receipt check settle any ambiguity.
        let expected = normalized(&command["change"]["local"]);
        let Some(version) = integer(&expected["version"]) else {
            return false;
        };
        if !valid_board(events) {
            return false;
        }
        let mut matches = events.iter().filter(|e| {
            (expected["id"] == 0 || e["id"] == expected["id"])
                && e["version"] == version + 1
                && FIELDS.iter().all(|k| e[*k] == expected[*k])
        });
        matches.next().is_some() && matches.next().is_none()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::slice::from_ref;
    use Festival as F;

    fn session() -> Value {
        json!({
            "id":1, "version":1, "kind":"Workshop", "time":"9:00 AM",
            "seats":12, "title":"River", "place":"Pier", "detail":"Bring water"
        })
    }

    fn command(base: &Value, local: &Value) -> Value {
        let row = json!({"id":base["id"], "base":base, "local":local});
        let (id, command) = F::intent("desk", &row).unwrap();
        assert!(F::validate("desk", &id, &command));
        command
    }

    fn inspect(input: &Value, events: &[Value]) -> Decision {
        F::inspect(input, events, &input["original"]).unwrap()
    }

    #[test]
    fn only_the_authorized_projection_survives_intent_and_recovery() {
        let mut base = session();
        base["tickets"] = json!(["PRIVATE"]);
        let mut local = base.clone();
        local["place"] = json!(" Studio ");
        local["email"] = json!("PRIVATE");
        let cmd = command(&base, &local);
        assert!(F::needs_snapshot(&cmd));
        assert!(!cmd.to_string().contains("PRIVATE"));
        assert!(!F::validate("studio", "1", &cmd));
        assert!(!F::validate("desk", "01", &cmd));
        assert_eq!(
            F::payload(&cmd),
            json!({
                "kind":"edit","id":1,"version":1,"category":"Workshop","time":"9:00 AM",
                "seats":12,"title":"River","place":"Studio","detail":"Bring water","name":"","email":""
            })
        );
        for path in [
            "/change/local/title",
            "/original/local/place",
            "/change/base/seats",
            "/original/base/version",
            "/change/id",
            "/original/local/time",
        ] {
            let mut changed = cmd.clone();
            *changed.pointer_mut(path).unwrap() = json!("modified");
            assert!(!F::validate("desk", "1", &changed), "{path}");
        }
        for path in ["", "/change", "/change/base", "/original/local"] {
            let mut extra = cmd.clone();
            extra.pointer_mut(path).unwrap()["token"] = json!("PRIVATE");
            assert!(!F::validate("desk", "1", &extra), "{path}");
        }
    }

    #[test]
    fn every_editable_field_is_preserved_or_paused_across_two_races() {
        let base = session();
        for (field, mine, other) in [
            ("place", json!("Tent"), json!("Barn")),
            ("title", json!("Festival"), json!("Park")),
            ("detail", json!("Water"), json!("Pencil")),
            ("kind", json!("Music"), json!("Outdoors")),
            ("time", json!("1:00 PM"), json!("2:00 PM")),
            ("seats", json!(24), json!(60)),
        ] {
            let mut local = base.clone();
            local[field] = mine;
            let single = command(&base, &local);
            let mut latest = local.clone();
            latest["version"] = json!(2);
            latest["taken"] = json!(4);
            assert!(matches!(
                inspect(&single, from_ref(&latest)),
                Decision::Done
            ));

            // The first race agrees on one requested change. That field
            // still belongs to the organizer if it changes again.
            let second = if field == "title" { "place" } else { "title" };
            local[second] = json!("  New  ");
            let cmd = command(&base, &local);
            let Decision::Replace(next) = inspect(&cmd, from_ref(&latest)) else {
                panic!("expected rebase for {field}");
            };
            assert!(F::validate("desk", "1", &next));
            assert_eq!(next["original"], cmd["original"]);
            assert_eq!(next["change"]["local"][second], "New");
            assert!(!next.to_string().contains("taken"));
            let mut tampered = next.clone();
            tampered["change"]["local"][second] = json!("Injected");
            assert!(!F::validate("desk", "1", &tampered));
            assert!(matches!(inspect(&next, from_ref(&latest)), Decision::Send));
            assert!(matches!(
                F::inspect(&next, from_ref(&base), &cmd["original"]),
                Err("Obsolete snapshot")
            ));
            latest["version"] = json!(3);
            latest[field] = other;
            assert!(matches!(inspect(&next, &[latest]), Decision::Block(_)));
        }
    }

    #[test]
    fn only_send_against_a_known_base_and_confirm_the_expected_revision() {
        let base = session();
        let mut changed = base.clone();
        changed["seats"] = json!(6);
        let cmd = command(&base, &changed);
        assert!(matches!(
            F::inspect(&cmd, from_ref(&base), &Value::Null),
            Ok(Decision::Block(_))
        ));
        assert!(matches!(inspect(&cmd, &[]), Decision::Block(_)));
        assert!(matches!(
            inspect(&cmd, from_ref(&changed)),
            Decision::Block(_)
        ));
        assert!(F::inspect(&cmd, &[base.clone(), base], &cmd["original"]).is_err());
        assert!(!F::confirms(&cmd, from_ref(&changed)));
        changed["version"] = json!(2);
        assert!(F::confirms(&cmd, from_ref(&changed)));
        assert!(!F::confirms(&cmd, &[changed.clone(), changed.clone()]));
        changed["id"] = json!(2);
        assert!(!F::confirms(&cmd, from_ref(&changed)));
        changed["id"] = json!(1);
        changed["detail"] = json!("An unrelated edit");
        assert!(!F::confirms(&cmd, &[changed]));
        assert!(F::events(&json!({"events":[]})).is_none());
        assert!(F::events(&json!({"events":[], "tickets":[]})).is_some());
    }

    #[test]
    fn new_sessions_require_complete_values_and_unambiguous_confirmation() {
        let mut local = session();
        local["id"] = json!(0);
        local["version"] = json!(0);
        let mut blank = local.clone();
        blank["title"] = json!("");
        let cmd = command(&blank, &local);
        assert!(!F::needs_snapshot(&cmd));
        assert!(matches!(inspect(&cmd, &[]), Decision::Send));
        assert_eq!(F::payload(&cmd)["kind"], "create");
        let published = session();
        assert!(F::confirms(&cmd, from_ref(&published)));
        let mut another = published.clone();
        another["id"] = json!(2);
        assert!(!F::confirms(&cmd, &[published, another.clone()]));
        another["place"] = json!("Elsewhere");
        assert!(!F::confirms(&cmd, &[another]));
        for (field, invalid) in [
            ("time", json!("yesterday")),
            ("kind", json!("book")),
            ("seats", json!(3)),
            ("title", json!("\n ")),
            ("place", json!(null)),
            ("version", json!(1)),
            ("id", json!(1)),
            ("detail", json!("🚲".repeat(2049))),
        ] {
            let mut bad = local.clone();
            bad[field] = invalid;
            let row = json!({"id":0,"base":blank,"local":bad});
            assert!(F::intent("desk", &row).is_err(), "{field}");
        }
    }
}
