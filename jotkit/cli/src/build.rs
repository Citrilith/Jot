use crate::{apple, prerender, project::Project, web, Options, Result};
use serde_json::Value;
use std::{
    env, fs,
    io::Write,
    path::{Path, PathBuf},
    process::Command,
};

const SOURCES: &[(&str, &str)] = include!(concat!(env!("OUT_DIR"), "/sources.rs"));
const LOCK: &str = include_str!("../../Cargo.lock");
const HEADER: &str = include_str!("../../host/jotkit.h");
const MARKER: &str = ".jot-generated";
const PLAY: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/play.wasm"));
const TARGET: &str = "wasm32-unknown-unknown";

/// Write only known outputs below an owned directory. Replacing by rename
/// prevents an existing hard link from turning the output into a source edit.
pub struct Output(pub PathBuf);

impl Output {
    pub fn create(path: &Path, source: &Path) -> Result<Self> {
        let id = source.to_str().ok_or("Expected a UTF-8 path.")?;
        Self::owned(path, id)
    }

    pub(crate) fn owned(path: &Path, id: &str) -> Result<Self> {
        let marker = path.join(MARKER);
        if let Ok(info) = path.symlink_metadata() {
            if !info.is_dir()
                || !marker.symlink_metadata().is_ok_and(|x| x.is_file())
                || fs::read_to_string(&marker)? != id
            {
                return Err(format!(
                    "Choose a new output directory. {} is not owned by this build.",
                    path.display()
                )
                .into());
            }
        } else {
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent)?;
            }
            fs::create_dir(path)?;
            fs::File::create_new(&marker)?.write_all(id.as_bytes())?;
        }
        Ok(Self(path.canonicalize()?))
    }

    pub fn write(&self, name: &str, content: impl AsRef<[u8]>) -> Result<PathBuf> {
        let path = self.0.join(name);
        let mut dir = self.0.clone();
        for part in Path::new(name).parent().unwrap().components() {
            dir.push(part);
            if let Ok(info) = dir.symlink_metadata() {
                if !info.is_dir() {
                    return Err(format!("Refusing to follow {}.", dir.display()).into());
                }
            } else {
                fs::create_dir(&dir)?
            }
        }
        if let Ok(info) = path.symlink_metadata() {
            if !info.is_file() {
                return Err(format!("Refusing to replace {}.", path.display()).into());
            }
            // Cargo uses mtimes to decide whether a generated crate is stale.
            // Preserve them on exact matches. Always replace the native binary
            // before changing permissions, even on a byte-identical hard link.
            if name != format!("native{}", env::consts::EXE_SUFFIX)
                && info.len() == content.as_ref().len() as u64
                && fs::read(&path).is_ok_and(|bytes| bytes == content.as_ref())
            {
                return Ok(path);
            }
        }
        let temp = path.with_file_name(format!(
            ".jot-{}-{}.tmp",
            std::process::id(),
            path.file_name().unwrap().to_string_lossy()
        ));
        let mut f = fs::File::create_new(&temp)?;
        let result = f.write_all(content.as_ref()).and_then(|_| {
            drop(f);
            fs::rename(&temp, &path)
        });
        if result.is_err() {
            let _ = fs::remove_file(temp);
        }
        result?;
        Ok(path)
    }
}

fn crate_files(out: &Output, p: &Project, compiled: &Value, policy: Option<&str>) -> Result<()> {
    let name = &p.name;
    let mut features = compiled["features"].clone();
    let endpoint = if let Some(source) = policy {
        let config = p.wire.as_ref().ok_or("Missing JotWire configuration.")?;
        features
            .as_array_mut()
            .ok_or("Missing compiler features.")?
            .push(Value::from("observe-preview"));
        out.write("wire_policy.rs", source)?;
        format!("mod wire_policy;\njotkit::export_wire_group!(WireGroup, wire_policy::WirePolicy, {{ {:?} => Screen }});", config.screen)
    } else {
        "jotkit::export_model!(Screen);".to_owned()
    };
    let code = compiled["rust"]
        .as_str()
        .ok_or("The compiler did not produce Rust.")?;
    for (path, source) in SOURCES {
        if *path == "src/lib.rs" {
            out.write(
                "runtime/src/lib.rs",
                format!(
                    "{source}\nconst _: Option<&str> = option_env!(\"JOTKIT_RUNTIME_DIGEST\");\n"
                ),
            )?;
        } else {
            out.write(&format!("runtime/{path}"), source)?;
        }
    }
    out.write("screen.rs", code)?;
    out.write(
        "bridge.rs",
        format!("mod screen;\npub use screen::Screen;\n{endpoint}\nconst _: Option<&str> = option_env!(\"JOTKIT_SCREEN_DIGEST\");\n"),
    )?;
    out.write(
        "main.rs",
        format!("fn main() -> std::io::Result<()> {{ jotkit::run_stdio::<{name}::Screen>() }}\n"),
    )?;
    out.write("jotkit.h", HEADER)?;
    out.write(
        "Cargo.toml",
        format!(
            r#"[package]
name = "{name}"
edition = "2021"
version = "0.0.0"
publish = false
autobins = false
build = false

[workspace]

[lib]
path = "bridge.rs"
crate-type = ["rlib", "cdylib"]

[[bin]]
name = "{name}"
path = "main.rs"

[dependencies]
jotkit = {{ path = "runtime", features = {features} }}

[profile.release]
strip = true
"#
        ),
    )?;
    out.write("Cargo.lock", LOCK)?;
    Ok(())
}

// Cargo serializes its own writes, then releases its lock before Jot can
// read or run the artifact. Extend exclusion over both steps when different
// projects intentionally share a target directory and a normalized name.
fn shared_artifact(name: &str) -> Result<Option<fs::File>> {
    let Some(cache) = env::var_os("CARGO_TARGET_DIR") else {
        return Ok(None);
    };
    let cache = env::current_dir()?.join(cache);
    fs::create_dir_all(&cache)?;
    let lock = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(cache.join(format!(".jot-{name}.lock")))?;
    lock.lock()?;
    Ok(Some(lock))
}

fn cargo(out: &Output, p: &Project, options: &Options, target: &str) -> Result<PathBuf> {
    let native = matches!(target, "native" | "prerender");
    let ios = apple::rust_target(target);
    let mut cmd = Command::new("cargo");
    // Different generated projects can have identical crate names and relative
    // source paths. Their mtimes need not be newer than a warm shared cache.
    // Track content explicitly via option_env! without changing exported names.
    use sha2::{Digest, Sha256};
    let mut runtime = Sha256::new();
    for (path, content) in SOURCES {
        runtime.update(path.as_bytes());
        runtime.update([0]);
        runtime.update(content.as_bytes());
        runtime.update([0]);
    }
    let mut screen = Sha256::new();
    for generated in ["Cargo.toml", "bridge.rs", "main.rs", "screen.rs"] {
        screen.update(fs::read(out.0.join(generated))?);
        screen.update([0]);
    }
    if options.wire_policy.is_some() {
        screen.update(fs::read(out.0.join("wire_policy.rs"))?);
    }
    cmd.env("JOTKIT_RUNTIME_DIGEST", format!("{:x}", runtime.finalize()));
    cmd.env("JOTKIT_SCREEN_DIGEST", format!("{:x}", screen.finalize()));
    let cache = match env::var_os("CARGO_TARGET_DIR") {
        Some(path) => env::current_dir()?.join(path),
        None => out.0.join("target"),
    };
    cmd.arg(if ios.is_some() { "rustc" } else { "build" })
        .args(["--quiet", "--manifest-path"])
        .arg(out.0.join("Cargo.toml"))
        .arg("--target-dir")
        .arg(&cache);
    if native {
        cmd.args(["--bin", &p.name]);
    } else if let Some(triple) = ios {
        cmd.env("IPHONEOS_DEPLOYMENT_TARGET", "17.0").args([
            "--lib",
            "--crate-type",
            "staticlib",
            "--target",
            triple,
        ]);
    } else {
        cmd.args(["--lib", "--target", TARGET]);
    }
    if options.release {
        cmd.arg("--release");
        if target == "prerender" {
            // This native helper produces a single frame. Optimizing large
            // generated trees can cost minutes. Keep release semantics but
            // skip that work only for the throwaway screen crate.
            cmd.arg("--config")
                .arg(format!("profile.release.package.{}.opt-level=0", p.name));
        }
    }
    let exe = env::current_exe()?;
    let kit = exe.parent().ok_or("Cannot find the compiler folder.")?;
    let bundled = kit.join(".offline-kit").is_file() && kit.join("vendor").is_dir();
    if options.offline || bundled {
        cmd.arg("--offline");
    }
    if bundled {
        let vendor = kit.join("vendor").to_string_lossy().replace('\\', "/");
        cmd.args([
            "--config",
            "source.crates-io.replace-with=\"jotkit-vendor\"",
            "--config",
            &format!(
                "source.jotkit-vendor.directory={}",
                serde_json::to_string(&vendor)?
            ),
        ]);
    }
    let status = cmd.status().map_err(|e| format!("Cannot start Cargo ({e}). Compiled builds need Rust and Cargo. For standalone screens, use --target preview."))?;
    if !status.success() {
        if let Some(triple) = ios {
            return Err(format!("The iOS build failed. Check the errors above and install the Rust target with rustup target add {triple}.").into());
        }
        return Err("Cargo failed. Web builds need the Rust wasm32-unknown-unknown target.".into());
    }
    let profile = if options.release { "release" } else { "debug" };
    if let Some(triple) = ios {
        return Ok(cache
            .join(triple)
            .join(profile)
            .join(format!("lib{}.a", p.name)));
    }
    let folder = if native { cache } else { cache.join(TARGET) }.join(profile);
    let ext = if native {
        env::consts::EXE_SUFFIX
    } else {
        ".wasm"
    };
    let artifact = folder.join(format!("{}{ext}", p.name));
    if target == "prerender" {
        // Run the generated model in the Cargo cache. Only the HTML belongs
        // with the web assets, never a platform-specific executable.
        return Ok(artifact);
    }
    let path = out.write(
        &format!("{}{ext}", if native { "native" } else { "screen" }),
        fs::read(&artifact)?,
    )?;
    if native {
        fs::set_permissions(&path, fs::metadata(artifact)?.permissions())?;
    }
    Ok(path)
}

pub enum Mode<'a> {
    Build,
    Serve,
    Dev(&'a mut Option<Value>),
}

impl<'a> Mode<'a> {
    fn update(self) -> Option<&'a mut Option<Value>> {
        match self {
            Self::Dev(slot) => Some(slot),
            _ => None,
        }
    }
}

pub struct Built {
    pub html: String,
    pub selection: Option<Selection>,
}

impl Built {
    fn explicit(html: String) -> Self {
        Self {
            html,
            selection: None,
        }
    }
}

#[derive(serde::Serialize)]
pub struct Selection {
    pub mode: &'static str,
    pub reason: String,
    #[serde(rename = "embeddedWasmBytes")]
    pub bytes: usize,
}

impl Selection {
    fn html(reason: &str) -> Self {
        Self {
            mode: "html",
            reason: reason.to_owned(),
            bytes: 0,
        }
    }
}

/// The default dev path does not require Cargo. AOT mode is available for the
/// complete local language, including module graphs and project breakpoints.
pub fn page(p: &Project, opts: &Options, output: Mode<'_>) -> Result<Built> {
    let target = &*opts.target;
    let policy = crate::wire::policy(p, opts)?;
    let mode = if opts.diagnostics {
        "diagnostics"
    } else if policy.is_some() {
        "build"
    } else if matches!(target, "ios-sim-app" | "ios-project" | "preview") {
        target
    } else if matches!(output, Mode::Dev(_)) && !opts.persist && opts.shell.is_none() {
        "dev"
    } else {
        "build"
    };
    let result = p.compile_with_loading(mode, opts.data.as_deref(), opts.skeletons)?;
    let images = opts
        .images
        .as_deref()
        .map(|path| crate::images::read(p.inputs.json(path)?))
        .transpose()?;
    let page_meta = opts
        .page_meta
        .as_deref()
        .map(|path| p.inputs.json(path))
        .transpose()?;
    if p.profile != "local" {
        if opts.props.is_some() {
            return Err("Use --props for local screens. Templates take --data.".into());
        }
        if opts.container {
            return Err(
                "Use --container with a local screen. Document styles use the viewport.".into(),
            );
        }
        if opts.prerender {
            return Err("--prerender is for local screens. Documents already render HTML.".into());
        }
        if opts.shell.is_some() || opts.persist {
            return Err("Custom shells and --persist require a local app.".into());
        }
        if !matches!(target, "web" | "html" | "preview" | "auto" | "ir") {
            return Err("Use --target web, html or ir for a document or template.".into());
        }
        if result["ir"].is_null() {
            return Err("The template needs --data input.json.".into());
        }
        let html = if target == "ir" {
            String::new()
        } else {
            web::document_page(&p.title, &result["ir"], page_meta.as_ref(), images.as_ref())?
        };
        if matches!(output, Mode::Build) {
            let out = opts.output(p)?;
            out.write(
                "document.json",
                serde_json::to_string_pretty(&result["ir"])?,
            )?;
        }
        return Ok(Built {
            html,
            selection: (target == "auto").then(|| Selection::html("document or template")),
        });
    }
    if target == "ir" {
        return Err("A local app needs a web, html, native, wasm, rust or preview build.".into());
    }
    if let Some(program) = result.get("program").filter(|v| !v.is_null()) {
        return web::app(
            &p.title,
            PLAY,
            Some(program),
            opts.persist.then(|| p.storage_key(true)),
            None,
            p.web_preset.as_deref().zip(result["presetIcons"].as_str()),
            output.update(),
        )
        .map(Built::explicit);
    }
    if target == "preview" {
        return Err("Custom breakpoints need an ahead-of-time build. Choose --target web.".into());
    }
    let shell = opts
        .shell
        .as_deref()
        .map(|path| p.inputs.read(path))
        .transpose()?;
    if let Some(template) = &shell {
        if template.matches("%%JOT_WASM%%").count() != 1 {
            return Err("Include exactly one %%JOT_WASM%% marker in the HTML shell.".into());
        }
    }
    let props = opts
        .props
        .as_deref()
        .map(|path| p.inputs.json(path))
        .transpose()?;
    if props.as_ref().is_some_and(|v| !v.is_object()) {
        return Err("Provide a public JSON object with --props.".into());
    }
    let navigation = if matches!(target, "rust" | "ios-sim-app" | "ios-project") {
        crate::navigation::load(p)?
    } else {
        None
    };
    if target == "ios-sim-app" {
        apple::check_platform()?;
    }
    let _guard = if target != "rust" {
        shared_artifact(&p.name)?
    } else {
        None
    };
    let out = opts.output(p)?;
    if matches!(target, "html" | "auto") {
        // The native model and any embedded Wasm are private build inputs.
        // Choose from the actual public frame before invoking a Wasm compiler.
        let work = Output::create(&out.0.join(".jot-model"), &p.file)?;
        crate_files(&work, p, &result, None)?;
        let runner = cargo(&work, p, opts, "prerender")?;
        let frame = prerender::first_frame(&runner, props.as_ref())?;
        let trigger = if target == "html" {
            prerender::check_static(&frame)?;
            None
        } else {
            prerender::activation(&frame)?
        };
        let mode = if trigger.is_some() {
            prerender::Mode::Hydrate
        } else {
            prerender::Mode::Static
        };
        let fragment = prerender::render(
            &frame,
            mode,
            None,
            opts.container,
            props,
            page_meta.as_ref(),
            images,
        )?;
        // Failing to render (for instance, an unsupported widget) must not
        // silently switch to a blank client-only shell.
        let built = if let Some(tag) = trigger {
            let bytes = fs::read(cargo(&work, p, opts, "web")?)?;
            let html = web::app(
                &p.title,
                &bytes,
                None,
                None,
                Some(&fragment),
                p.web_preset.as_deref().zip(result["presetIcons"].as_str()),
                None,
            )?;
            Built {
                html,
                selection: Some(Selection {
                    mode: "hydrate",
                    reason: format!("{tag} needs the model"),
                    bytes: bytes.len(),
                }),
            }
        } else {
            Built {
                html: web::static_page(&p.title, &fragment),
                selection: (target == "auto")
                    .then(|| Selection::html("no reachable model interactions")),
            }
        };
        fragment.write(&out)?;
        return Ok(built);
    }
    crate_files(&out, p, &result, policy.as_deref())?;
    if target == "rust" {
        apple::resource(&out, navigation.as_deref())?;
        return Ok(Built::explicit(String::new()));
    }
    if matches!(target, "ios-sim-app" | "ios-project") {
        let archive = cargo(&out, p, opts, target)?;
        if target == "ios-project" {
            crate::ios_project::generate(&out, p, opts, &archive, navigation.as_deref())?;
        } else {
            apple::bundle(&out, p, opts, &archive, navigation.as_deref())?;
        }
        return Ok(Built::explicit(String::new()));
    }
    let initial = if opts.prerender {
        let runner = cargo(&out, p, opts, "prerender")?;
        let frame = prerender::first_frame(&runner, props.as_ref())?;
        Some(prerender::render(
            &frame,
            prerender::Mode::Hydrate,
            opts.field_scope.as_deref(),
            opts.container,
            props,
            page_meta.as_ref(),
            images,
        )?)
    } else {
        None
    };
    let artifact = cargo(&out, p, opts, target)?;
    if let Some(html) = &initial {
        html.write(&out)?;
    }
    if target == "web" {
        let bytes = fs::read(artifact)?;
        if let Some(template) = shell {
            use base64::{engine::general_purpose::STANDARD, Engine};
            Ok(Built::explicit(
                template
                    .replace("%%JOT_WASM%%", &STANDARD.encode(&bytes))
                    .replace("%%JOT_SOURCE%%", &STANDARD.encode(&p.source)),
            ))
        } else {
            web::app(
                &p.title,
                &bytes,
                None,
                opts.persist.then(|| p.storage_key(false)),
                initial.as_ref(),
                p.web_preset.as_deref().zip(result["presetIcons"].as_str()),
                output.update(),
            )
            .map(Built::explicit)
        }
    } else {
        Ok(Built::explicit(String::new()))
    }
}
