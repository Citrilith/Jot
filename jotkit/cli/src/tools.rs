//! Everyday commands shipped with the native executable.
use crate::{project::Inputs, Result};
use serde_json::json;
use std::{
    env, fs,
    io::Write,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

fn query(tool: &str, args: &[&str]) -> Option<String> {
    let output = Command::new(tool)
        .args(args)
        .env("RUSTUP_AUTO_INSTALL", "0")
        .env("RUSTUP_NO_UPDATE_CHECK", "1")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    let text = String::from_utf8(output.stdout).ok()?.trim().to_owned();
    (output.status.success() && !text.is_empty() && !text.chars().any(char::is_control))
        .then_some(text)
}

fn targets() -> Vec<String> {
    let Some(root) = query("rustc", &["--print", "sysroot"]) else {
        return vec![];
    };
    let Ok(dirs) = fs::read_dir(Path::new(&root).join("lib/rustlib")) else {
        return vec![];
    };
    let mut result = vec![];
    for dir in dirs.flatten() {
        let Ok(libs) = fs::read_dir(dir.path().join("lib")) else {
            continue;
        };
        if libs.flatten().any(|lib| {
            let name = lib.file_name();
            let name = name.to_string_lossy();
            name.starts_with("libstd-") && name.ends_with(".rlib")
        }) {
            result.push(dir.file_name().to_string_lossy().into_owned());
        }
    }
    result.sort();
    result
}

struct Toolchain {
    rustc: Option<String>,
    cargo: Option<String>,
    targets: Vec<String>,
}

impl Toolchain {
    fn detect() -> Self {
        let rustc = query("rustc", &["--version"]);
        let cargo = query("cargo", &["--version"]);
        let targets = if rustc.is_some() { targets() } else { vec![] };
        Self {
            rustc,
            cargo,
            targets,
        }
    }

    fn native(&self) -> bool {
        self.rustc.is_some() && self.cargo.is_some()
    }

    fn wasm(&self) -> bool {
        self.native() && self.targets.iter().any(|t| t == "wasm32-unknown-unknown")
    }
}

pub(crate) fn web_setup_hint() -> Option<&'static str> {
    let tools = Toolchain::detect();
    if !tools.native() {
        Some("Install stable Rust with Cargo from https://rustup.rs, then run rustup target add wasm32-unknown-unknown.")
    } else if !tools.wasm() {
        Some("Add the WebAssembly standard library. With rustup, run rustup target add wasm32-unknown-unknown.")
    } else {
        None
    }
}

pub fn doctor(args: Vec<String>) -> Result<()> {
    const HELP:&str="jot doctor [--json]\nCheck local Rust support. Project creation, checks, review and previews work without Rust.";
    if args == ["--help"] || args == ["-h"] {
        println!("{HELP}");
        return Ok(());
    }
    if !args.is_empty() && args != ["--json"] {
        return Err(HELP.into());
    }
    let tools = Toolchain::detect();
    let native = tools.native();
    let wasm = tools.wasm();
    let Toolchain {
        rustc,
        cargo,
        targets,
    } = tools;
    let version = env!("CARGO_PKG_VERSION");
    let (platform, architecture) = (env::consts::OS, env::consts::ARCH);
    if !args.is_empty() {
        println!(
            "{}",
            json!({"version":version,"platform":platform,"architecture":architecture,
            "bundled":true,"rustc":rustc,"cargo":cargo,"targets":targets,"preview":true,"wasm":wasm})
        );
    } else {
        println!("Jot {version} preview · {platform} {architecture}");
        println!("Built in    init, check, fmt, inspect, review, docs and preview");
        println!(
            "{}",
            rustc
                .as_deref()
                .unwrap_or("Missing rustc. Install a stable Rust toolchain to compile apps.")
        );
        println!(
            "{}",
            cargo
                .as_deref()
                .unwrap_or("Missing Cargo. Install Cargo to compile apps.")
        );
        if !targets.is_empty() {
            println!("Rust standard libraries\n  {}", targets.join("\n  "));
        }
        if !wasm {
            println!("For compiled web apps, install Rust and run rustup target add wasm32-unknown-unknown.");
        }
        println!("Platform SDKs, linkers, build dependencies and devices were not tested.");
    }
    if !native {
        std::process::exit(1)
    }
    Ok(())
}

fn writable_file(path: &Path) -> Result<fs::Metadata> {
    let info = path.symlink_metadata()?;
    if !info.is_file() || info.permissions().readonly() {
        return Err("Choose a writable regular file.".into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if info.nlink() != 1 {
            return Err("Refusing to replace a linked file.".into());
        }
    }
    Ok(info)
}

/// Stage the entire edit beside the source, preserving its permissions. Never
/// truncate a file, follow a final symlink or replace an intervening edit.
fn write_edit(path: &Path, original: &str, formatted: &str) -> Result<()> {
    if original == formatted {
        return Ok(());
    }
    let info = writable_file(path)?;
    let tmp = path.with_file_name(format!(".jot-format-{}.tmp", std::process::id()));
    let mut options = fs::OpenOptions::new();
    options.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut output = options.open(&tmp)?;
    let result = (|| -> Result<()> {
        output.write_all(formatted.as_bytes())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            output.set_permissions(fs::Permissions::from_mode(
                info.permissions().mode() & 0o777,
            ))?;
        }
        #[cfg(not(unix))]
        output.set_permissions(info.permissions())?;
        drop(output);
        let current = writable_file(path)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            if info.dev() != current.dev() || info.ino() != current.ino() {
                return Err("The file was replaced. Review the latest copy and try again.".into());
            }
        }
        if current.permissions() != info.permissions() || Inputs::default().read(path)? != original
        {
            return Err("The file changed. Review the latest copy and try again.".into());
        }
        fs::rename(&tmp, path)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    result
}

pub fn format(args: Vec<String>) -> Result<()> {
    const HELP:&str="jot fmt file.jot [--check | --write] [--edition 0.6]\nPrint formatted markup. Use --check in tests or --write to update the file.";
    let mut file = None;
    let (mut check, mut write, mut standalone) = (false, false, false);
    let mut rest = args.into_iter();
    while let Some(arg) = rest.next() {
        match arg.as_str() {
            "--check" => check = true,
            "--write" => write = true,
            "--edition" if rest.next().as_deref() == Some("0.6") => standalone = true,
            "-h" | "--help" => {
                println!("{HELP}");
                return Ok(());
            }
            _ if file.is_none() && !arg.starts_with('-') && arg.ends_with(".jot") => {
                file = Some(PathBuf::from(arg))
            }
            _ => return Err(HELP.into()),
        }
    }
    if check && write {
        return Err("Choose --check or --write.".into());
    }
    let path = file.ok_or(HELP)?;
    let input = Inputs::default();
    let original = input.read(&path)?;
    let formatted = input.format(&path, &original, standalone)?;
    if check {
        if original != formatted {
            return Err(format!(
                "{} needs formatting. Run jot fmt with --write to apply it.",
                path.display()
            )
            .into());
        }
    } else if write {
        write_edit(&path, &original, &formatted)?;
    } else {
        print!("{formatted}")
    }
    Ok(())
}
