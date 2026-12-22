use super::*;
use std::{fs, os::unix::fs::DirBuilderExt};

struct Fixture(PathBuf);
impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

#[tokio::test]
async fn native_guest_exchange_returns_only_citruscon_access() {
    let dir = std::env::temp_dir().join(format!("citruscon-{}", random_id().unwrap()));
    fs::DirBuilder::new().mode(0o700).create(&dir).unwrap();
    let temp = Fixture(dir.canonicalize().unwrap());
    let site = temp.0.join("public");
    fs::create_dir(&site).unwrap();
    let tickets = temp.0.join("tickets");
    fs::DirBuilder::new().mode(0o700).create(&tickets).unwrap();
    let path = temp.0.join("auth.json");
    auth::provision(
        &path,
        br#"{"rowan":"guest test passphrase"}"#.as_slice(),
        |_| true,
    )
    .unwrap();
    let passwords = |local, peer| {
        auth::Passwords::load(&path, &site, |_| true)
            .unwrap()
            .with_partner(&tickets, &site, local, peer)
            .unwrap()
    };
    let fieldday = passwords("fieldday", "citruscon");
    let service = |paired| {
        State(Arc::new(Service {
            origin: "https://example.test".into(),
            revision: String::new(),
            events: vec![],
            db: Arc::new(Mutex::new(
                Database::open(temp.0.join(format!("{paired}.json")), &[]).unwrap(),
            )),
            browsers: Mutex::default(),
            phones: Mutex::new(Phones {
                access: auth::Sessions::new(paired),
                remembered: None,
            }),
            passwords: paired.then(|| Arc::new(passwords("citruscon", "fieldday"))),
        }))
    };
    let phone = service(true);
    let peer = Some(axum::Extension(axum::extract::ConnectInfo(
        "127.0.0.1:12345".parse().unwrap(),
    )));
    let mut headers = HeaderMap::new();
    headers.insert("x-jotwire-partner", "fieldday".parse().unwrap());
    let Json(guest) = login(
        phone.clone(),
        peer,
        headers,
        Json(Login {
            account: "rowan".into(),
            password: Some("guest test passphrase".into()),
        }),
    )
    .await
    .unwrap();
    let outgoing = guest["partnerTicket"].as_str().unwrap();
    assert!(fieldday.redeem_partner("rowan", outgoing, false, SystemTime::now()));

    let ticket = fieldday
        .issue_partner("rowan", "citruscon", false, SystemTime::now())
        .unwrap();
    let mut native = HeaderMap::new();
    native.insert("x-jotwire-session", NATIVE_SESSION.parse().unwrap());
    native.insert(
        header::AUTHORIZATION,
        format!("Bearer {ticket}").parse().unwrap(),
    );
    let claim = |guest: &str| {
        Json(auth::PartnerRequest {
            account: guest.into(),
            remember: false,
        })
    };
    let mut web = native.clone();
    web.insert(header::ORIGIN, "https://example.test".parse().unwrap());
    assert_eq!(
        exchange(phone.clone(), web, claim("rowan"))
            .await
            .unwrap_err(),
        BAD
    );
    assert_eq!(
        exchange(service(false), native.clone(), claim("rowan"))
            .await
            .unwrap_err(),
        EXPIRED
    );
    assert_eq!(
        exchange(phone.clone(), native.clone(), claim("desk"))
            .await
            .unwrap_err(),
        EXPIRED
    );
    let Json(value) = exchange(phone.clone(), native.clone(), claim("rowan"))
        .await
        .unwrap();
    assert_eq!(value["id"], "rowan");
    assert_eq!(value["organizer"], false);
    assert_eq!(value["event"], EVENT);
    assert!(value.get("partnerTicket").is_none() && value.get("resumeToken").is_none());
    assert_ne!(value["token"], ticket);
    assert_eq!(
        exchange(phone, native, claim("rowan")).await.unwrap_err(),
        EXPIRED
    );
}
