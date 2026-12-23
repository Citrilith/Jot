use super::*;
use serde_json::json;

const RECEIPT: &str = "/view/receipt";

#[tokio::test]
async fn view_receipts_require_an_active_session_and_an_exact_event_and_request() {
    let f = Fixture::new(true);
    let login = f
        .api(
            "/login",
            "",
            Some(json!({
                "account":"desk", "password":"example test passphrase"
            })),
            200,
        )
        .await;
    assert_eq!(
        login["viewReceipts"],
        json!({"version":1,
        "actions":["book","cancel","create","edit","pause","open","checkin","undo"]})
    );
    let token = login["token"].as_str().unwrap();
    let event = &login["event"];
    let request = random_id().unwrap();
    let lookup = json!({"event":event,"request":request});
    let path = f.root.join("event.json");
    let saved = fs::read(&path).unwrap();
    f.api(RECEIPT, "", Some(lookup.clone()), 401).await;
    f.api("/view/receipt?event=x", token, Some(lookup.clone()), 400)
        .await;
    for invalid in [
        json!([event, request]),
        json!({"request":request}),
        json!({"event":event}),
        json!({"event":event,"request":request,"fields":{}}),
        json!({"event":random_id().unwrap(),"request":request}),
        json!({"event":event,"request":"A".repeat(48)}),
        json!({"event":event,"request":"x".repeat(48)}),
        json!({"event":event,"request":"a".repeat(47)}),
        json!({"event":event,"request":format!("desk/{request}")}),
    ] {
        f.api(RECEIPT, token, Some(invalid), 400).await;
    }
    let unseen = f.api(RECEIPT, token, Some(lookup.clone()), 200).await;
    assert_eq!(
        unseen,
        json!({"event":event,"request":request,"applied":false})
    );
    f.api("/logout", token, Some(json!({})), 204).await;
    f.api(RECEIPT, token, Some(lookup), 401).await;
    assert_eq!(fs::read(path).unwrap(), saved);
}

#[tokio::test]
async fn a_compiled_client_write_with_the_same_id_is_not_a_view_receipt() {
    let f = Fixture::new(false);
    let login = f
        .api("/login", "", Some(json!({"account":"desk"})), 200)
        .await;
    let token = login["token"].as_str().unwrap();
    let request = random_id().unwrap();
    let command = Command {
        kind: "pause".into(),
        id: 1,
        version: 1,
        ..Command::default()
    };
    let body = json!({"request":request,"command":command});
    f.api("/commit", token, Some(body.clone()), 200).await;
    assert_eq!(
        f.api("/receipt", token, Some(body), 200).await["applied"],
        true
    );
    let lookup = json!({"event":login["event"], "request":request});
    assert_eq!(
        f.api(RECEIPT, token, Some(lookup), 200).await["applied"],
        false
    );
}

#[tokio::test]
async fn lost_booking_and_creation_survive_eight_releases_and_restart() {
    let mut f = Fixture::configured(false, true);
    let login = f
        .api("/login", "", Some(json!({"account":"mira"})), 200)
        .await;
    let guest = login["token"].as_str().unwrap();
    let event = &login["event"];
    let staff = f.bearer("desk").await;
    let other = f.bearer("studio").await;
    let initial = f.api("/view", guest, None, 200).await;
    let pin = &[initial["revision"].as_str().unwrap()];
    let booking = native::action(
        "book",
        1,
        0,
        json!({
            "name":"River", "email":"river@example.test"
        }),
    );
    let creation = native::action(
        "create",
        0,
        0,
        json!({
            "title":"Birdsong", "time":"9:00 AM", "category":"Workshop",
            "seats":"12", "place":"Eastbank", "detail":"Learn to identify birds."
        }),
    );
    // Both responses are lost after commit. A third client renders newer releases.
    for (owner, action) in [(guest, &booking), (staff.as_str(), &creation)] {
        f.api_pinned("/view", owner, Some(action.clone()), 200, pin)
            .await;
    }
    let state = f.root.join("event.json");
    let saved = fs::read(&state).unwrap();
    assert_eq!(f.api("/snapshot", guest, None, 200).await["cursor"], 3);
    for release in 1..=8 {
        fs::write(f.root.join("views/release.txt"), release.to_string()).unwrap();
        f.api("/view", &other, None, 200).await;
    }
    for (owner, action) in [(guest, &booking), (staff.as_str(), &creation)] {
        let expired = f
            .api_pinned("/view", owner, Some(action.clone()), 409, pin)
            .await;
        assert_eq!(expired["code"], "layout-expired");
        assert!(expired.get("applied").is_none());
    }
    assert_eq!(fs::read(&state).unwrap(), saved);
    for (owner, action) in [(guest, &booking), (staff.as_str(), &creation)] {
        let request = &action["request"];
        let lookup = json!({"event":event,"request":request});
        let reply = f
            .api_pinned(RECEIPT, owner, Some(lookup.clone()), 200, pin)
            .await;
        assert_eq!(
            reply,
            json!({"event":event,"request":request,"applied":true})
        );
        let hidden = f.api(RECEIPT, &other, Some(lookup), 200).await;
        assert_eq!(
            hidden,
            json!({"event":event,"request":request,"applied":false})
        );
    }
    f.restart(false, true, false);
    for (account, action) in [("mira", &booking), ("desk", &creation)] {
        let owner = f.bearer(account).await;
        let lookup = json!({"event":event,"request":action["request"]});
        assert_eq!(
            f.api(RECEIPT, &owner, Some(lookup), 200).await["applied"],
            true
        );
        // An explicit replay on the current version also uses the existing receipt.
        f.api("/view", &owner, Some(action.clone()), 200).await;
    }
    let token = f.bearer("mira").await;
    let snapshot = f.api("/snapshot", &token, None, 200).await;
    assert_eq!(snapshot["value"]["tickets"].as_array().unwrap().len(), 1);
    assert_eq!(
        snapshot["value"]["events"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|session| session["title"] == "Birdsong")
            .count(),
        1
    );
    let (cookie, _) = f.enter("", "account=studio").await;
    let roster = f.ask("/desk?page=organizer&id=1", &cookie, None).await.2;
    assert!(roster.contains("river@example.test"));
    let program = f.ask("/desk", &cookie, None).await.2;
    assert!(program.contains("Birdsong"));
    assert_eq!(fs::read(state).unwrap(), saved);
}
