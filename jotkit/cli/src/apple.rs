//! Package one local screen for iOS. The CLI carries its host sources.
use crate::{build::Output, project::Project, Options, Result};
use sha2::{Digest, Sha256};
use std::{fs, path::Path, process::Command};

pub const BUNDLE: &str = "JotApp.app";
const STAMP: &str = ".jot-ios-bundle";
const NAV: &str = "JotNavigation.json";
const ARM: bool = cfg!(target_arch = "aarch64");
pub fn rust_target(target: &str) -> Option<&'static str> {
    match target {
        "ios-project" => Some("aarch64-apple-ios"),
        "ios-sim-app" if ARM => Some("aarch64-apple-ios-sim"),
        "ios-sim-app" => Some("x86_64-apple-ios"),
        _ => None,
    }
}

const SWIFT_TARGET: &str = if ARM {
    "arm64-apple-ios17.0-simulator"
} else {
    "x86_64-apple-ios17.0-simulator"
};

macro_rules! host {
    ($($name:literal),+) => {
        [$(($name, include_str!(concat!("../../apple/", $name)))),+]
    };
}

pub fn sources(wire: bool) -> Vec<(&'static str, &'static str)> {
    let mut files = host!(
        "JotModel.swift",
        "JotView.swift",
        "JotControls.swift",
        "JotField.swift",
        "JotStyle.swift",
        "JotCarousel.swift",
        "JotNavigation.swift"
    )
    .to_vec();
    // Both hosts own the same entry file, including when reusing a project.
    files.push((
        "JotApp.swift",
        if wire {
            include_str!("../../apple/JotWireApp.swift")
        } else {
            include_str!("../../apple/JotApp.swift")
        },
    ));
    if wire {
        files.extend(host!(
            "JotStorage.swift",
            "JotWireStore.swift",
            "JotWireConfiguration.swift",
            "JotTypefaces.swift",
            "JotWireClient.swift",
            "JotWireLobby.swift",
            "JotScene.swift",
            "JotAtlas.swift",
            "JotBuilding.swift",
            "JotRemotePage.swift",
            "JotRemoteView.swift",
            "JotRemoteWorkspace.swift"
        ));
    }
    files
}

pub fn bundle_id(project: &Project) -> String {
    if let Some(domains) = &project.domains {
        return domains.bundle_id.clone();
    }
    if let Some(config) = &project.wire {
        return config.bundle_id.clone();
    }
    let hash = format!(
        "{:x}",
        Sha256::digest(project.file.as_os_str().as_encoded_bytes())
    );
    format!("dev.jotkit.preview.p{}", &hash[..24])
}

pub fn check_platform() -> Result<()> {
    if !cfg!(all(
        target_os = "macos",
        any(target_arch = "aarch64", target_arch = "x86_64")
    )) {
        return Err("Build ios-sim-app on a Mac with Xcode and the iOS Simulator SDK.".into());
    }
    Ok(())
}

pub fn local_network(project: &Project) -> &'static str {
    if project
        .wire
        .as_ref()
        .is_some_and(crate::wire::Config::remote)
    {
        "<key>NSLocalNetworkUsageDescription</key><string>Connect to the configured JotWire server on your network to sign in and sync changes.</string>"
    } else {
        ""
    }
}

fn plist(name: &str, id: &str, network: &str) -> String {
    let name = name
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;");
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleDevelopmentRegion</key><string>en</string>
  <key>CFBundleExecutable</key><string>JotApp</string>
  {network}
  <key>CFBundleIdentifier</key><string>{id}</string>
  <key>CFBundleName</key><string>{name}</string>
  <key>CFBundleDisplayName</key><string>{name}</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleShortVersionString</key><string>0.1</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>CFBundleSupportedPlatforms</key><array><string>iPhoneSimulator</string></array>
  <key>MinimumOSVersion</key><string>17.0</string>
  <key>LSRequiresIPhoneOS</key><true/>
  <key>UIDeviceFamily</key><array><integer>1</integer><integer>2</integer></array>
  <key>UILaunchScreen</key><dict/>
  <key>UIApplicationSceneManifest</key><dict>
    <key>UIApplicationSupportsMultipleScenes</key><false/>
    <key>UISceneConfigurations</key><dict/>
  </dict>
</dict></plist>
"#
    )
}

// Hash every name and file in the signed bundle, including its signature.
// A modified tree or a link must never be recursively removed on a rebuild.
pub(crate) fn fingerprint(path: &Path) -> Result<String> {
    let mut digest = Sha256::new();
    let info = path.symlink_metadata()?;
    if info.is_dir() {
        let mut paths = fs::read_dir(path)?
            .map(|e| e.map(|e| e.path()))
            .collect::<std::io::Result<Vec<_>>>()?;
        paths.sort();
        digest.update(b"directory");
        for entry in paths {
            digest.update(entry.file_name().unwrap().as_encoded_bytes());
            digest.update([0]);
            digest.update(fingerprint(&entry)?);
        }
    } else if info.is_file() {
        #[cfg(unix)]
        if std::os::unix::fs::MetadataExt::nlink(&info) != 1 {
            return Err(format!("Refusing to replace linked file {}.", path.display()).into());
        }
        digest.update(b"file");
        std::io::copy(&mut fs::File::open(path)?, &mut digest)?;
    } else {
        return Err(format!("Refusing to follow {}.", path.display()).into());
    }
    Ok(format!("{:x}", digest.finalize()))
}

pub(crate) fn owned(path: &Path, stamp: &Path) -> Result<bool> {
    if let Err(e) = path.symlink_metadata() {
        if e.kind() == std::io::ErrorKind::NotFound {
            return Ok(false);
        }
        return Err(e.into());
    }
    if !stamp.symlink_metadata().is_ok_and(|s| s.is_file())
        || fs::read_to_string(stamp)? != fingerprint(path)?
    {
        return Err(format!(
            "Choose another output folder. {} already exists or has been modified.",
            path.display()
        )
        .into());
    }
    Ok(true)
}

/// Also supply the resource to custom Rust hosts. Remove obsolete configuration
/// only if it was produced by this compiler and still has the same content.
pub fn resource(out: &Output, config: Option<&[u8]>) -> Result<()> {
    const MARK: &str = ".jot-navigation";
    let path = out.0.join(NAV);
    let stamp = out.0.join(MARK);
    let prior = owned(&path, &stamp)?;
    if let Some(bytes) = config {
        out.write(NAV, bytes)?;
        out.write(MARK, fingerprint(&path)?)?;
    } else if prior {
        fs::remove_file(path)?;
        fs::remove_file(stamp)?;
    }
    Ok(())
}

fn run(cmd: &mut Command, step: &str) -> Result<()> {
    if !cmd
        .status()
        .map_err(|e| format!("{step} failed ({e}). Install Xcode with the iOS Simulator SDK."))?
        .success()
    {
        return Err(format!("{step} failed. Check the errors above.").into());
    }
    Ok(())
}

// Xcode synthesizes an application identifier for the simulator. Direct
// swiftc builds need one too, or SecItemAdd fails for a password service.
// Only simulator builds use this synthetic prefix. The signed iOS project
// receives its real identifier from the provisioning profile.
fn simulated_entitlements(
    domains: Option<&crate::associated_domains::Domains>,
    remote: bool,
    id: &str,
) -> Option<String> {
    if let Some(domains) = domains {
        return Some(domains.simulator_entitlements());
    }
    remote.then(|| {
        format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>application-identifier</key>
  <string>JOTKITSIM0.{id}</string>
</dict></plist>
"#
        )
    })
}

fn compile(
    stage: &Path,
    project: &Project,
    opts: &Options,
    archive: &Path,
    config: Option<&[u8]>,
) -> Result<()> {
    let app = stage.join(BUNDLE);
    fs::create_dir(&app)?;
    let id = bundle_id(project);
    let name = project
        .navigation
        .as_ref()
        .map(|nav| nav.title.as_str())
        .unwrap_or(&project.title);
    fs::write(
        app.join("Info.plist"),
        plist(name, &id, local_network(project)),
    )?;
    if let Some(wire) = &project.wire {
        fs::write(app.join("JotWire.json"), serde_json::to_vec(wire)?)?;
    }
    if let Some(bytes) = config {
        fs::write(app.join(NAV), bytes)?;
    }
    let mut swift = Command::new("xcrun");
    swift
        .args([
            "--sdk",
            "iphonesimulator",
            "swiftc",
            "-swift-version",
            "6",
            "-parse-as-library",
            "-target",
            SWIFT_TARGET,
        ])
        .arg("-import-objc-header")
        .arg(stage.parent().unwrap().join("jotkit.h"));
    if opts.release {
        swift.args([
            "-O",
            "-whole-module-optimization",
            "-Xlinker",
            "-dead_strip",
        ]);
    }
    if opts.persist {
        swift.args(["-D", "JOT_PERSIST", "-D", "JOT_SCOPED_SAVES"]);
    }
    if let Some(entitlements) = simulated_entitlements(
        project.domains.as_ref(),
        project.wire.as_ref().is_some_and(|wire| wire.remote()),
        &id,
    ) {
        // Match Xcode's simulator pipeline. The host Mac signature is ad hoc.
        // Simulator capabilities live in the executable's simulated entitlements.
        let xml = stage.join("Simulated.xcent");
        let der = stage.join("Simulated.xcent.der");
        fs::write(&xml, entitlements)?;
        run(
            Command::new("xcrun")
                .args(["derq", "query", "-f", "xml", "-i"])
                .arg(&xml)
                .arg("-o")
                .arg(&der)
                .arg("--raw"),
            "Simulator entitlement conversion",
        )?;
        for (section, file) in [("__entitlements", xml), ("__ents_der", der)] {
            swift
                .args([
                    "-Xlinker",
                    "-sectcreate",
                    "-Xlinker",
                    "__TEXT",
                    "-Xlinker",
                    section,
                    "-Xlinker",
                ])
                .arg(file);
        }
    }
    for (file, text) in sources(project.wire.is_some()) {
        let path = stage.join(file);
        fs::write(&path, text)?;
        swift.arg(path);
    }
    run(
        swift.arg(archive).arg("-o").arg(app.join("JotApp")),
        "Simulator compilation",
    )?;
    run(
        Command::new("/usr/bin/codesign")
            .args(["--sign", "-", "--timestamp=none"])
            .arg(&app),
        "Local signing",
    )?;
    run(
        Command::new("/usr/bin/codesign")
            .args(["--verify", "--strict"])
            .arg(&app),
        "Signature verification",
    )?;
    Ok(())
}

pub fn bundle(
    out: &Output,
    project: &Project,
    opts: &Options,
    archive: &Path,
    config: Option<&[u8]>,
) -> Result<()> {
    let stage = out.0.join(format!(".jot-ios-{}", std::process::id()));
    let prior = stage.join("prior");
    let next = stage.join(BUNDLE);
    let dest = out.0.join(BUNDLE);
    fs::create_dir(&stage)?;
    let result = (|| {
        compile(&stage, project, opts, archive, config)?;
        let lock = fs::File::open(out.0.join(".jot-generated"))?;
        lock.lock()?;
        let stamp = fingerprint(&next)?;
        let replace = owned(&dest, &out.0.join(STAMP))?;
        if replace {
            fs::rename(&dest, &prior)?;
        }
        if let Err(err) = fs::rename(&next, &dest) {
            if replace {
                fs::rename(&prior, &dest)?;
            }
            return Err(err.into());
        }
        if let Err(err) = out.write(STAMP, stamp) {
            fs::rename(&dest, &next)?;
            if replace {
                fs::rename(&prior, &dest)?;
            }
            return Err(err);
        }
        if replace {
            fs::remove_dir_all(&prior)?;
        }
        Ok(())
    })();
    // Never discard a previous build if rollback failed.
    if prior
        .symlink_metadata()
        .is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound)
    {
        let _ = fs::remove_dir_all(stage);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Inputs;

    #[test]
    fn standalone_screen_accepts_component_props_but_rejects_host_inputs_and_sessions() {
        let compile = |file: &str, mode: &str| {
            let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join(file);
            Project::open(&path, &Inputs::default())
                .unwrap()
                .compile(mode, None)
        };
        assert!(compile("examples/basket.jot", "ios-sim-app").is_ok());
        assert!(compile("examples/basket.jot", "ios-project").is_ok());
        for file in [
            "tests/resources/owner.jot",
            "tests/resources/board.jot",
            "tests/resources/feed.jot",
        ] {
            for target in ["ios-sim-app", "ios-project"] {
                let err = compile(file, target).unwrap_err();
                assert!(err.to_string().contains("--target rust"), "{file}: {err}");
            }
            assert!(compile(file, "build").is_ok());
        }
    }

    #[test]
    fn simulator_wire_keychain_identity_is_per_app_and_needs_no_domain() {
        assert!(simulated_entitlements(None, false, "com.test.demo").is_none());
        let xml = simulated_entitlements(None, true, "com.test.first").unwrap();
        assert!(xml.contains("<key>application-identifier</key>"));
        assert!(xml.contains("<string>JOTKITSIM0.com.test.first</string>"));
        assert!(!xml.contains("associated-domains"));
        assert_ne!(
            xml,
            simulated_entitlements(None, true, "com.test.second").unwrap()
        );
    }

    #[test]
    fn app_names_are_plist_text() {
        let xml = plist("A & <B>", "dev.jotkit.preview.test", "");
        assert!(xml.contains("<string>A &amp; &lt;B&gt;</string>"));
        assert!(xml.contains("<string>iPhoneSimulator</string>"));
    }

    #[test]
    fn rebuilding_drops_stale_routes_but_protects_modified_builds() {
        let root = std::env::temp_dir().join(format!("jot-apple-test-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let out = Output(root.clone());
        let app = root.join(BUNDLE);
        let stamp = root.join(STAMP);
        fs::create_dir(&app).unwrap();
        let binary = app.join("JotApp");
        fs::write(&binary, b"binary").unwrap();
        assert!(owned(&app, &stamp).is_err());
        fs::write(&stamp, fingerprint(&app).unwrap()).unwrap();
        assert!(owned(&app, &stamp).unwrap());
        fs::write(app.join("my file"), b"keep").unwrap();
        assert!(owned(&app, &stamp).is_err());

        let nav = root.join(NAV);
        resource(&out, Some(b"{}")).unwrap();
        resource(&out, None).unwrap();
        assert!(!nav.exists());
        resource(&out, Some(b"{}")).unwrap();
        fs::write(&nav, b"edited").unwrap();
        assert!(resource(&out, None).is_err());
        assert_eq!(fs::read(&nav).unwrap(), b"edited");
        #[cfg(unix)]
        {
            fs::remove_file(&nav).unwrap();
            std::os::unix::fs::symlink(&binary, &nav).unwrap();
            assert!(resource(&out, Some(b"{}")).is_err());
            fs::remove_file(&nav).unwrap();
            fs::hard_link(&binary, &nav).unwrap();
            assert!(resource(&out, None).is_err());
            assert_eq!(fs::read(&binary).unwrap(), b"binary");
        }
        fs::remove_dir_all(root).unwrap();
    }
}
