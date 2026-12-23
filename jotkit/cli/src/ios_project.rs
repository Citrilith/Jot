//! Refresh generated inputs without overwriting signing and team settings.
use crate::{apple, associated_domains, build::Output, project::Project, Options, Result};
use std::{fs, io::ErrorKind, path::Path};

const TEMPLATE: &str = include_str!("../ios/project.pbxproj");

pub fn generate(
    out: &Output,
    project: &Project,
    opts: &Options,
    archive: &Path,
    config: Option<&[u8]>,
) -> Result<()> {
    let xcode = out.0.join("JotApp.xcodeproj");
    let create = match xcode.symlink_metadata() {
        Err(err) if err.kind() == ErrorKind::NotFound => true,
        Err(err) => return Err(err.into()),
        Ok(info)
            if info.is_dir()
                && xcode
                    .join("project.pbxproj")
                    .symlink_metadata()
                    .is_ok_and(|p| p.is_file())
                && out
                    .0
                    .join(".jot-ios-project")
                    .symlink_metadata()
                    .is_ok_and(|p| p.is_file()) =>
        {
            false
        }
        _ => {
            return Err(
                "Choose another output folder. JotApp.xcodeproj is not a generated project.".into(),
            )
        }
    };
    let id = apple::bundle_id(project);
    let network = apple::local_network(project);
    let flags = if opts.persist {
        "JOT_PERSIST JOT_SCOPED_SAVES"
    } else {
        ""
    };
    let title = project
        .navigation
        .as_ref()
        .map(|nav| nav.title.as_str())
        .unwrap_or(&project.title);
    if title.contains("$(") || title.contains("${") {
        return Err(
            "Use a literal navigation.title without Xcode build-setting references.".into(),
        );
    }
    let title = title
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;");
    associated_domains::generate(out, project.domains.as_ref())?;
    let signing = if project.domains.is_some() {
        format!(
            "CODE_SIGN_ENTITLEMENTS = {}\n",
            associated_domains::ENTITLEMENTS
        )
    } else {
        String::new()
    };
    out.write("JotApp.xcconfig", format!(
        "{}\nPRODUCT_BUNDLE_IDENTIFIER = {id}\nSWIFT_ACTIVE_COMPILATION_CONDITIONS = $(inherited) {flags}\n{signing}",
        include_str!("../ios/App.xcconfig")
    ))?;
    out.write(
        "Info.plist",
        format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleDisplayName</key><string>{title}</string>
  {network}
</dict></plist>
"#
        ),
    )?;
    out.write("libJotApp.a", fs::read(archive)?)?;
    for (name, source) in apple::sources(project.wire.is_some()) {
        out.write(&format!("JotHost/{name}"), source)?;
    }
    if let Some(wire) = &project.wire {
        out.write("JotHost/JotWire.json", serde_json::to_vec(wire)?)?;
    } else if out.0.join("JotHost/JotWire.json").try_exists()? {
        out.write("JotHost/JotWire.json", b"null")?;
        // Xcode compiles every Swift file in the synchronized host folder.
        // The lobby uses types defined only by the wire version of JotApp.
        let lobby = "JotHost/JotWireLobby.swift";
        if out.0.join(lobby).try_exists()? {
            out.write(lobby, b"")?;
        }
    }
    // Always replace the resource, even when a rebuild removes navigation.
    out.write("JotHost/JotNavigation.json", config.unwrap_or(b"null"))?;
    if create {
        out.write(".jot-ios-project", b"1\n")?;
        out.write("JotApp.xcodeproj/project.pbxproj", TEMPLATE)?;
    }
    Ok(())
}
