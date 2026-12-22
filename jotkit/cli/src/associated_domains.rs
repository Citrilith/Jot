//! Explicit, signed password domains for iOS. A server response or --wire-origin
//! must never grant an app access to suggested credentials for a website.
use crate::{apple, build::Output, wire, Result};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{collections::BTreeSet, fs};

const DIR: &str = "JotAssociatedDomains";
const STAMP: &str = ".jot-associated-domains";
pub const ENTITLEMENTS: &str = "JotAssociatedDomains/JotApp.entitlements";
pub const SITE: &str = "JotAssociatedDomains/website/.well-known/apple-app-site-association";
const SERVICE: &str = "webcredentials:";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Settings {
    bundle_id: Option<String>,
    app_id_prefix: String,
    associated_domains: Vec<String>,
}

#[derive(Debug)]
pub struct Domains {
    pub bundle_id: String,
    prefix: String,
    entries: Vec<String>,
}

pub fn parse(value: &Value, wire_id: Option<&str>) -> std::result::Result<Domains, String> {
    if !value.is_object() {
        return Err("Use an object for ios with appIdPrefix and associatedDomains.".into());
    }
    let settings: Settings = serde_json::from_value(value.clone())
        .map_err(|e| format!("Check ios in the project manifest. {e}"))?;
    if let (Some(id), Some(other)) = (&settings.bundle_id, wire_id) {
        if id != other {
            return Err(
                "ios.bundleId must match wire.bundleId. Set the identifier in one place.".into(),
            );
        }
    }
    let bundle_id = settings.bundle_id.as_deref().or(wire_id)
        .filter(|id| wire::valid_bundle_id(id))
        .ok_or("Set a stable, dotted ios.bundleId or use the existing wire.bundleId for Associated Domains.")?;
    let prefix = settings.app_id_prefix;
    if prefix.len() != 10
        || !prefix
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
    {
        return Err("Set ios.appIdPrefix to the 10 uppercase letters or digits before the bundle ID in Apple's application-identifier.".into());
    }
    let entries = settings.associated_domains;
    if entries.is_empty() {
        return Err(
            "List a webcredentials: hostname in ios.associatedDomains, or remove the ios block."
                .into(),
        );
    }
    let mut hosts = BTreeSet::new();
    for (i, entry) in entries.iter().enumerate() {
        let raw = entry.strip_prefix(SERVICE).unwrap_or_default();
        let host = raw.strip_suffix("?mode=developer").unwrap_or(raw);
        if !host.contains('.')
            || host.contains(':')
            || host.parse::<std::net::Ipv4Addr>().is_ok()
            || !wire::origin::origin_valid(&format!("https://{host}"))
        {
            return Err(format!("Use a lowercase DNS name like webcredentials:login.example.org in ios.associatedDomains[{}]. Only the optional ?mode=developer suffix is supported.",i));
        }
        if !hosts.insert(host) {
            return Err(format!(
                "Duplicate website in ios.associatedDomains[{}]. List each hostname once.",
                i
            ));
        }
    }
    Ok(Domains {
        bundle_id: bundle_id.to_owned(),
        prefix,
        entries,
    })
}

impl Domains {
    pub fn entitlements(&self) -> String {
        self.plist(false)
    }

    pub fn simulator_entitlements(&self) -> String {
        self.plist(true)
    }

    fn plist(&self, simulator: bool) -> String {
        // The only variable text is a validated service, DNS name and optional
        // fixed developer suffix. No raw strings from the manifest go into XML.
        let mut body = String::from("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<plist version=\"1.0\"><dict>\n  <key>com.apple.developer.associated-domains</key>\n  <array>\n");
        for entry in &self.entries {
            body.push_str(&format!("    <string>{entry}</string>\n"));
        }
        body.push_str("  </array>\n");
        if simulator {
            body.push_str(&format!(
                "  <key>application-identifier</key>\n  <string>{}</string>\n",
                self.application_id()
            ));
        }
        body.push_str("</dict></plist>\n");
        body
    }

    fn application_id(&self) -> String {
        format!("{}.{}", self.prefix, self.bundle_id)
    }

    fn association(&self) -> String {
        format!(
            "{}\n",
            json!({"webcredentials":{"apps":[self.application_id()]}})
        )
    }

    pub fn instructions(&self, out: &Output) {
        println!(
            "Password AutoFill for {}. Verify the signed application-identifier matches.",
            self.application_id()
        );
        println!(
            "Merge {} into the association file at each URL below.",
            out.0.join(SITE).display()
        );
        for entry in &self.entries {
            let host = entry[SERVICE.len()..].split('?').next().unwrap();
            println!("  https://{host}/.well-known/apple-app-site-association");
        }
    }
}

/// Keep website data outside the synchronized app source directory. The entire
/// generated folder is tracked to catch substituted directories and user edits.
pub fn generate(out: &Output, domains: Option<&Domains>) -> Result<()> {
    let dir = out.0.join(DIR);
    let mark = out.0.join(STAMP);
    let prior = apple::owned(&dir, &mark)?;
    if let Some(config) = domains {
        out.write(ENTITLEMENTS, config.entitlements())?;
        out.write(SITE, config.association())?;
        out.write(STAMP, apple::fingerprint(&dir)?)?;
    } else if prior {
        fs::remove_file(out.0.join(ENTITLEMENTS))?;
        fs::remove_file(out.0.join(SITE))?;
        fs::remove_dir(dir.join("website/.well-known"))?;
        fs::remove_dir(dir.join("website"))?;
        fs::remove_dir(dir)?;
        fs::remove_file(mark)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        ios_project,
        project::{Inputs, Project},
        Options,
    };

    fn config() -> Value {
        json!({"appIdPrefix":"ABCDE12345","associatedDomains":[
            "webcredentials:login.example.org","webcredentials:dev.example.org?mode=developer"
        ]})
    }

    #[test]
    fn only_explicit_password_domains_with_stable_identifiers() {
        let id = Some("org.example.app");
        assert!(parse(&config(), None).is_err());
        assert!(parse(&json!(["org.example.a", "ABCDE12345", []]), id).is_err());
        let valid = parse(&config(), id).unwrap();
        assert_eq!(valid.application_id(), "ABCDE12345.org.example.app");
        assert!(valid
            .simulator_entitlements()
            .contains("<string>ABCDE12345.org.example.app</string>"));
        assert!(!valid
            .entitlements()
            .contains("<key>application-identifier</key>"));
        assert!(valid
            .entitlements()
            .contains("dev.example.org?mode=developer</string>"));
        for host in [
            "",
            "example.org",
            "applinks:example.org",
            "webcredentials:*.example.org",
            "webcredentials:192.168.0.1",
            "webcredentials:[::1]",
            "webcredentials:127.1",
            "webcredentials:0x7f.0x1",
            "webcredentials:localhost",
            "webcredentials:example.org:443",
            "webcredentials:EXAMPLE.ORG",
            "webcredentials:foo..example.org",
            "webcredentials:example.org.",
            "webcredentials:https://example.org",
            "webcredentials:user@example.org",
            "webcredentials:example.org/page",
            "webcredentials:example.org#fragment",
            "webcredentials:example.org?mode=developer&x",
            "webcredentials:example.org</string>",
            "webcredentials:bad\\n.example.org",
            "webcredentials:example.org?mode=developer?mode=developer",
        ] {
            let mut invalid = config();
            invalid["associatedDomains"] = json!([host]);
            assert!(parse(&invalid, id).is_err(), "{host}");
        }
        for list in [
            json!([]),
            json!(true),
            json!("webcredentials:login.example.org"),
            json!([
                "webcredentials:example.org",
                "webcredentials:example.org?mode=developer"
            ]),
        ] {
            let mut bad = config();
            bad["associatedDomains"] = list;
            assert!(parse(&bad, id).is_err());
        }
        for (key, value) in [
            ("typo", "value"),
            ("bundleId", "org.example.other"),
            ("appIdPrefix", "abcde12345"),
            ("appIdPrefix", "A123"),
            ("appIdPrefix", "ABCD1234$5"),
        ] {
            let mut bad = config();
            bad[key] = json!(value);
            assert!(parse(&bad, id).is_err());
        }
        for invalid in ["app", "a.b_c", "a..b", "$(PRODUCT_NAME).com", "a.b\\nc"] {
            assert!(parse(&config(), Some(invalid)).is_err());
        }
    }

    #[test]
    fn generated_project_preserves_signing_handles_opt_out_and_protects_edits() {
        let root = std::env::temp_dir().join(format!("jot-site-test-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let out = Output::create(&root.join("dist"), &root).unwrap();
        let archive = root.join("fake.a");
        fs::write(&archive, b"archive").unwrap();
        let source = root.join("main.jot");
        fs::write(&source, ">> document:\\n  > text: Hello <\\n<< document\\n").unwrap();
        let opts = Options::parse(
            "build".into(),
            [
                source.to_string_lossy().to_string(),
                "-t".into(),
                "ios-project".into(),
            ]
            .into_iter(),
        )
        .unwrap();
        let render = |setting: Option<Value>| {
            let mut manifest = json!({"edition":"0.6","profile":"local"});
            if let Some(s) = setting {
                manifest["ios"] = s;
            }
            fs::write(root.join("jotkit.json"), manifest.to_string()).unwrap();
            let project = Project::open(&source, &Inputs::default()).unwrap();
            ios_project::generate(&out, &project, &opts, &archive, None)
        };
        let read = |file: &str| fs::read_to_string(out.0.join(file)).unwrap();
        let xc = "JotApp.xcconfig";
        let project = out.0.join("JotApp.xcodeproj/project.pbxproj");
        render(None).unwrap();
        assert!(!out.0.join(DIR).exists());
        assert!(!read(xc).contains("CODE_SIGN_ENTITLEMENTS"));
        fs::write(&project, "preserve custom signing").unwrap();
        let mut settings = config();
        settings["bundleId"] = json!("com.example.demo");
        render(Some(settings.clone())).unwrap();
        assert!(read(xc).contains(&format!("CODE_SIGN_ENTITLEMENTS = {ENTITLEMENTS}")));
        assert!(read(xc).contains("PRODUCT_BUNDLE_IDENTIFIER = com.example.demo"));
        assert_eq!(
            fs::read_to_string(&project).unwrap(),
            "preserve custom signing"
        );
        let aasa: Value = serde_json::from_str(&read(SITE)).unwrap();
        assert_eq!(
            aasa,
            json!({"webcredentials":{"apps":["ABCDE12345.com.example.demo"]}})
        );
        assert!(read(ENTITLEMENTS).contains("webcredentials:login.example.org"));
        settings["associatedDomains"] = json!(["webcredentials:other.example.org"]);
        render(Some(settings.clone())).unwrap();
        assert!(read(ENTITLEMENTS).contains("webcredentials:other.example.org"));
        assert!(!read(ENTITLEMENTS).contains("login.example.org"));
        render(None).unwrap();
        assert!(!out.0.join(DIR).exists() && !out.0.join(STAMP).exists());
        assert!(!read(xc).contains("CODE_SIGN_ENTITLEMENTS"));
        render(Some(settings.clone())).unwrap();
        fs::write(out.0.join(SITE), "hand edited").unwrap();
        assert!(render(None).is_err());
        assert!(render(Some(settings)).is_err());
        assert_eq!(read(SITE), "hand edited");
        fs::remove_dir_all(root).unwrap();
    }
}
