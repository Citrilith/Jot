use super::*;

const LOGIN_FORM: &str = "account=desk&password=example+test+passphrase";
const REMEMBER: &str = "account=desk&password=example+test+passphrase&remember=true";
const CHECKBOX: &str = "type=checkbox name=remember value=true";

fn cookies(headers: &HeaderMap) -> Vec<&str> {
    headers
        .get_all(header::SET_COOKIE)
        .iter()
        .map(|item| {
            let value = item.to_str().unwrap();
            for flag in ["Path=/desk", "HttpOnly", "SameSite=Strict", "; Secure"] {
                assert!(value.contains(flag));
            }
            value.split(';').next().unwrap()
        })
        .collect()
}

#[tokio::test]
async fn remembering_requires_https_configuration_and_explicit_consent() {
    let demo = Fixture::new(false);
    assert!(!demo.ask("/desk", "", None).await.2.contains(CHECKBOX));
    assert_eq!(
        demo.ask("/desk/login", "", Some("account=desk&remember=true"))
            .await
            .0,
        400
    );
    let mut f = Fixture::new(true);
    assert!(!f.ask("/desk", "", None).await.2.contains(CHECKBOX));
    assert_eq!(f.ask("/desk/login", "", Some(REMEMBER)).await.0, 400);
    f.restart(true, true, true);
    for edition in ["afterhours", "gatehouse", "."] {
        let source = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../views")
            .join(edition);
        for file in ["page.jot", "page.css"] {
            fs::copy(source.join(file), f.root.join("views").join(file)).unwrap();
        }
        let (code, _, html) = f.ask("/desk", "", None).await;
        assert_eq!(code, 200);
        assert!(html.contains(CHECKBOX));
        assert!(!html.contains(" checked"));
    }
    let (code, h, _) = f.ask("/desk/login", "", Some(REMEMBER)).await;
    assert_eq!(code, 303);
    let old = cookies(&h).join("; ");
    let (code, h, _) = f.ask("/desk/login", &old, Some(LOGIN_FORM)).await;
    assert_eq!(code, 303);
    assert!(cookies(&h)[1].ends_with("-device="));
    let short = cookies(&h)[0];
    assert!(f.ask("/desk", short, None).await.2.contains("Sign out"));
    assert!(f.ask("/desk", &old, None).await.2.contains(CHECKBOX));
    f.restart(true, true, true);
    assert!(f.ask("/desk", short, None).await.2.contains(CHECKBOX));
}

#[tokio::test]
async fn reopening_reissues_access_and_csrf_without_replaying_a_post_or_losing_the_pin() {
    let mut f = Fixture::new(true);
    f.restart(true, true, true);
    let (code, h, _) = f.ask("/desk/login", "", Some(REMEMBER)).await;
    assert_eq!(code, 303);
    let set = cookies(&h);
    assert_eq!(set.len(), 2);
    let device = set[1];
    assert!(device.starts_with("__Secure-fieldday-desk-12345-device="));
    assert!(h
        .get_all(header::SET_COOKIE)
        .iter()
        .next_back()
        .unwrap()
        .to_str()
        .unwrap()
        .contains("Max-Age=2592000"));
    assert_eq!(
        f.ask("/desk", &format!("{device}; {device}"), None).await.0,
        400
    );
    let old = set.join("; ");
    let (_, headers, html) = f.ask("/desk", &old, None).await;
    assert!(cookies(&headers).is_empty());
    let stale = field(&html, "csrf");
    let request = format!(
        "csrf={stale}&id=1&version=1&request={}",
        random_id().unwrap()
    );
    let state = f.root.join("event.json");
    let before = fs::read(&state).unwrap();
    f.restart(true, true, true);
    let (code, headers, _) = f.ask("/desk/pause", &old, Some(&request)).await;
    assert_eq!(code, 401);
    assert!(cookies(&headers).is_empty());
    let (code, headers, html) = f.ask("/desk?page=organizer", &old, None).await;
    assert_eq!(code, 200);
    let renewed = cookies(&headers);
    assert_eq!(renewed.len(), 1);
    assert!(renewed[0] != set[0]);
    let current = format!("{}; {device}", renewed[0]);
    let fresh = field(&html, "csrf");
    assert_ne!(fresh, stale);
    assert!(!html.contains(device.split_once('.').unwrap().1));
    assert_eq!(f.ask("/desk/pause", &current, Some(&request)).await.0, 403);
    assert_eq!(fs::read(&state).unwrap(), before);
    fs::write(f.root.join("views/page.css"), "body{color:green}").unwrap();
    let html = f.ask("/desk", &current, None).await.2;
    assert!(html.contains("Update available") && !html.contains("body{color:green}"));
    let (code, second, _) = f.ask("/desk", device, None).await;
    assert_eq!(code, 200);
    let sibling = cookies(&second)[0];
    let logout = format!("csrf={fresh}");
    assert_eq!(
        f.ask("/desk/logout", &current, Some("csrf=invalid"))
            .await
            .0,
        403
    );
    let (code, headers, _) = f.ask("/desk/logout", &current, Some(&logout)).await;
    assert_eq!(code, 303);
    assert_eq!(cookies(&headers).len(), 2);
    assert!(headers
        .get_all(header::SET_COOKIE)
        .iter()
        .all(|v| v.to_str().unwrap().contains("Max-Age=0")));
    for stale in [current.as_str(), sibling, device] {
        assert!(f.ask("/desk", stale, None).await.2.contains(CHECKBOX));
    }
    f.restart(true, true, true);
    assert!(f.ask("/desk", device, None).await.2.contains(CHECKBOX));
}
