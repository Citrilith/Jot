//! Resolve project-local inputs outside QuickJS. The only callbacks visible to the
//! compiler measure or hash text and read explicitly imported Jot modules.
use crate::Result;
use rquickjs::{function::Func, CatchResultExt, Context, Function, Runtime};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    cell::RefCell,
    collections::BTreeMap,
    fs,
    path::{Component, Path, PathBuf},
    rc::Rc,
    time::{Duration, Instant, SystemTime},
};
use unicode_segmentation::UnicodeSegmentation;

const MANIFESTS: [&str; 2] = ["jotkit.jd", "jotkit.json"];
const COMPILER: &str = include_str!(concat!(env!("OUT_DIR"), "/compiler.js"));

/// Keep structured diagnostics even when an auxiliary compiler request
/// (manifest or input data) fails before the screen can be checked.
#[derive(Debug, Default, serde::Deserialize)]
pub struct Report {
    pub messages: Vec<String>,
    #[serde(default)]
    pub diagnostics: Vec<Value>,
}

impl std::fmt::Display for Report {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.messages.join("\n"))
    }
}
impl std::error::Error for Report {}

impl Report {
    fn file(file: &Path, code: &str, message: &str) -> Self {
        let file = std::path::absolute(file).unwrap_or_else(|_| file.into());
        Self {
            messages: vec![format!("{}: {message}", file.display())],
            diagnostics: vec![json!({
                "file":file, "code":code, "severity":"error", "message":message,
                "line":1, "column":1, "endLine":1, "endColumn":2,
            })],
        }
    }

    pub fn failure(file: &Path, error: Box<dyn std::error::Error + Send + Sync>) -> Self {
        let message = error.to_string();
        error
            .downcast::<Self>()
            .ok()
            .filter(|r| !r.diagnostics.is_empty())
            .map(|r| *r)
            .unwrap_or_else(|| Self::file(file, "project-check", &message))
    }
}

#[derive(Clone, Default)]
pub struct Inputs(Rc<RefCell<Files>>);

#[derive(Clone, Default)]
pub struct Files(BTreeMap<PathBuf, Option<(SystemTime, u64)>>);

impl Files {
    fn stamp(p: &Path) -> Option<(SystemTime, u64)> {
        let info = fs::symlink_metadata(p).ok()?;
        Some((info.modified().ok()?, info.len()))
    }
    pub fn changed(&self) -> bool {
        self.0.iter().any(|(p, before)| *before != Self::stamp(p))
    }
}

impl Inputs {
    pub fn watch(&self, path: &Path) {
        // Record the first observation, before a potentially long Cargo build.
        // A save during compilation must trigger another pass.
        self.0
            .borrow_mut()
            .0
            .entry(path.to_owned())
            .or_insert_with(|| Files::stamp(path));
    }
    pub fn files(&self) -> Files {
        self.0.borrow().clone()
    }

    pub fn read(&self, path: &Path) -> Result<String> {
        self.watch(path);
        let info = path
            .symlink_metadata()
            .map_err(|e| format!("{}: {e}", path.display()))?;
        let max = if path.extension().is_some_and(|s| s == "html") {
            32
        } else {
            8
        };
        if !info.is_file() || info.len() > max * 1024 * 1024 {
            return Err(format!(
                "Expected a regular file under {max} MiB at {}.",
                path.display()
            )
            .into());
        }
        Ok(fs::read_to_string(path)?)
    }

    pub fn json(&self, path: &Path) -> Result<Value> {
        Ok(
            serde_json::from_str(self.read(path)?.trim_start_matches('\u{feff}'))
                .map_err(|e| format!("{}: {e}", path.display()))?,
        )
    }

    pub(crate) fn manifest(&self, folder: &Path) -> Result<Option<PathBuf>> {
        let mut found = None;
        for name in MANIFESTS {
            let path = folder.join(name);
            self.watch(&path);
            match path.symlink_metadata() {
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
                Err(error) => return Err(error.into()),
                Ok(_) if found.is_some() => {
                    return Err(Report::file(
                        &folder.join(MANIFESTS[0]),
                        "invalid-config",
                        &format!(
                            "Found both jotkit.jd and jotkit.json. Keep one manifest in {}",
                            folder.display()
                        ),
                    )
                    .into())
                }
                Ok(_) => found = Some(path),
            }
        }
        Ok(found)
    }

    pub fn format(&self, path: &Path, original: &str, standalone: bool) -> Result<String> {
        if !standalone {
            let file = path.canonicalize()?;
            let mut enabled = false;
            for dir in file.ancestors().skip(1) {
                if let Some(manifest) = self.manifest(dir)? {
                    let parsed = run_compiler(
                        json!({"mode":"manifest","file":manifest,"source":self.read(&manifest)?}),
                        None,
                    )?;
                    enabled = parsed["value"]["edition"] == "0.6";
                    break;
                }
            }
            if !enabled {
                return Err("Use a 0.6 project or --edition 0.6 for a standalone screen.".into());
            }
        }
        starter(&path.to_string_lossy(), original)
    }

    pub fn data(&self, file: &Path, check: bool) -> Result<Value> {
        let source = self.read(file).map_err(|_| {
            if check {
                Report::file(file, "read-error", "Cannot read this file.")
            } else {
                Report::file(file, "invalid-data", "Cannot read this data file.")
            }
        })?;
        if !file.extension().is_some_and(|s| s == "jd") {
            return serde_json::from_str(source.trim_start_matches('\u{feff}')).map_err(|_| {
                Report::file(file, "invalid-data", "Use valid JSON in this data file.").into()
            });
        }
        let file = file.canonicalize()?;
        let root = file.parent().ok_or("Missing data directory.")?.to_owned();
        let name = file
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or("Expected a UTF-8 filename.")?;
        let mode = if check { "check-data" } else { "read-data" };
        let mut result = run_compiler(
            json!({"mode":mode, "file":file, "source":source, "name":name}),
            Some((root, self.clone())),
        )?;
        Ok(result["value"].take())
    }

    fn module(&self, root: &Path, ext: &str, spec: &str, from: &str) -> Option<String> {
        if !matches!(ext, "jot" | "jots" | "joss" | "jotstyle" | "json" | "jd")
            || !spec.ends_with(&format!(".{ext}"))
            || !(spec.starts_with("./") || spec.starts_with("../"))
            || spec.contains(['\\', '?', '#', ':'])
            || spec.chars().any(char::is_control)
        {
            return None;
        }
        let mut relative = Path::new(from)
            .parent()?
            .strip_prefix(root)
            .ok()?
            .to_owned();
        for part in Path::new(spec).components() {
            match part {
                Component::Normal(name) => relative.push(name),
                Component::CurDir => (),
                Component::ParentDir if relative.pop() => (),
                _ => return None,
            }
        }
        let path = root.join(&relative);
        self.watch(&path);
        let mut folder = root.to_owned();
        for part in relative.parent()?.components() {
            folder.push(part);
            if !folder.symlink_metadata().ok()?.is_dir() {
                return None;
            }
            if self.manifest(&folder).ok()?.is_some() {
                return None;
            }
        }
        let text = self.read(&path).ok()?;
        Some(json!({"file":path,"source":text}).to_string())
    }
}

pub fn new_app_id(path: &Path) -> Result<String> {
    let mut digest = Sha256::new();
    digest.update(std::path::absolute(path)?.as_os_str().as_encoded_bytes());
    digest.update(
        SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)?
            .as_nanos()
            .to_le_bytes(),
    );
    let hash = format!("{:x}", digest.finalize());
    Ok(format!("app-{}", &hash[..24]))
}

enum Purpose {
    Screen,
    Docs,
    Check,
}

pub struct Project {
    pub app_id: Option<String>,
    pub domains: Option<crate::associated_domains::Domains>,
    pub navigation: Option<crate::navigation::Navigation>,
    pub wire: Option<crate::wire::Config>,
    pub web_preset: Option<String>,
    pub file: PathBuf,
    pub name: String,
    pub title: String,
    pub profile: String,
    pub source: String,
    root: PathBuf,
    manifest: PathBuf,
    strict: bool,
    style: Value,
    services: Value,
    settings: Option<PathBuf>,
    pub inputs: Inputs,
}

impl Project {
    pub fn is_entry(&self) -> bool {
        self.file == self.root.join("main.jot")
    }
    pub fn open(file: &Path, inputs: &Inputs) -> Result<Self> {
        Self::open_source(file, inputs, Purpose::Screen)
    }

    pub(crate) fn for_setup(file: &Path, inputs: &Inputs) -> Result<Self> {
        Self::open_source(file, inputs, Purpose::Check)
    }

    pub fn for_docs(file: &Path) -> Result<Self> {
        Self::open_source(file, &Inputs::default(), Purpose::Docs)
    }

    pub fn check(file: &Path, data: Option<&Path>, ux: bool) -> Result<Report> {
        let inputs = Inputs::default();
        if data.is_some() && !file.extension().is_some_and(|ext| ext == "jot") {
            return Err("Use --data with a template screen.".into());
        }
        if file.extension().is_some_and(|ext| ext == "jd")
            && file.file_name().is_some_and(|n| n != "jotkit.jd")
        {
            inputs.data(file, true)?;
            return Ok(Report::default());
        }
        let result = Self::open_source(file, &inputs, Purpose::Check)?
            .compile_options("check", data, false, ux)?;
        Ok(serde_json::from_value(result)?)
    }

    fn open_source(file: &Path, inputs: &Inputs, purpose: Purpose) -> Result<Self> {
        let source = match inputs.read(file) {
            Err(_) if matches!(purpose, Purpose::Check) => {
                return Err(Report::file(file, "read-error", "Cannot read this file.").into());
            }
            other => other?,
        };
        let file = file.canonicalize()?;
        let ext = file.extension().and_then(|e| e.to_str());
        let module = !matches!(purpose, Purpose::Screen) && ext == Some("jots");
        let check_only = matches!(purpose, Purpose::Check)
            && (matches!(ext, Some("joss" | "jotstyle"))
                || file
                    .file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| MANIFESTS.contains(&n)));
        if !module && !check_only && ext != Some("jot") {
            if matches!(purpose, Purpose::Docs) {
                return Err("Expected a .jot screen or .jots module.".into());
            }
            return Err("Expected a .jot file.".into());
        }
        let title = file
            .file_stem()
            .and_then(|n| n.to_str())
            .ok_or("Expected a UTF-8 filename.")?
            .to_owned();
        if !title.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_')
            || !title
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
        {
            return Err("Name the screen with letters, digits, dashes or underscores, starting with a letter or underscore.".into());
        }
        let name = "jot_".to_owned() + &title.replace('-', "_").to_ascii_lowercase();
        let dir = file.parent().ok_or("Missing parent directory.")?;
        let mut root = dir.to_owned();
        let mut project_file = dir.join(MANIFESTS[0]);
        let mut strict = false;
        let mut app_id = None;
        let mut domains = None;
        let mut navigation = None;
        let mut wire = None;
        let mut web_preset = None;
        let mut style = json!({});
        let mut services = json!({});
        let mut profile = String::from("local");
        let mut local = None;
        let mut settings = None;
        for folder in dir.ancestors() {
            let override_file = folder.join("jot.config.json");
            let config = folder.join("jotl.config.jot");
            inputs.watch(&override_file);
            inputs.watch(&config);
            if local.is_none() && override_file.exists() {
                local = Some(override_file)
            }
            if settings.is_none() && config.exists() {
                settings = Some(config)
            }
            let Some(manifest) = inputs.manifest(folder)? else {
                continue;
            };
            root = folder.to_owned();
            project_file = manifest.clone();
            let mut parsed = run_compiler(
                json!({
                    "mode":"manifest", "file":manifest, "source":inputs.read(&manifest)?,
                }),
                None,
            )?;
            let base = parsed["value"].take();
            let invalid = |message: &str| Report::file(&manifest, "invalid-config", message);
            if let Some(value) = base.get("wire") {
                wire = Some(crate::wire::parse(value).map_err(|message| invalid(&message))?);
            }
            if let Some(value) = base.get("ios") {
                let wire_id = wire.as_ref().map(|w| w.bundle_id.as_str());
                domains = Some(
                    crate::associated_domains::parse(value, wire_id)
                        .map_err(|message| invalid(&message))?,
                );
            }
            if let Some(value) = base.get("navigation") {
                navigation =
                    Some(crate::navigation::parse(value).map_err(|message| invalid(&message))?);
            }
            if base["edition"] != "0.6" {
                return Err(invalid(if base["edition"] == "0.5" {
                    "Use jotlang for edition 0.5. The native CLI requires edition 0.6."
                } else {
                    "Set `edition` to \"0.5\" or \"0.6\"."
                })
                .into());
            }
            if let Some(value) = base.get("webPreset") {
                let name = value.as_str().filter(|name| matches!(*name, "launch" | "market"))
                    .ok_or("Use launch or market for webPreset, or remove it to use the default layout.")?;
                web_preset = Some(name.to_owned());
            }
            if let Some(value) = base.get("appId") {
                let key = value
                    .as_str()
                    .filter(|s| {
                        !s.is_empty()
                            && s.len() <= 96
                            && s.bytes()
                                .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
                    })
                    .ok_or("appId must use 1-96 letters, digits, dots, dashes or underscores.")?;
                app_id = Some(key.to_string());
            }
            if let Some(value) = base.get("services") {
                services = value.clone();
            }
            if let Some(value) = base.get("style") {
                style = value.clone();
            }
            if let Some(value) = base.get("strict") {
                strict = value
                    .as_bool()
                    .ok_or_else(|| invalid("The strict setting must be a boolean."))?;
            }
            profile = match base.get("profile") {
                None => "document",
                Some(v) => v
                    .as_str()
                    .ok_or_else(|| invalid("Choose a profile of document, template or local."))?,
            }
            .to_owned();
            if let Some(file) = local {
                let cfg = inputs.json(&file)?;
                if !cfg
                    .as_object()
                    .is_some_and(|obj| obj.len() == 1 && obj.contains_key("profile"))
                {
                    return Err("A nested jot.config.json must only set profile.".into());
                }
                profile = cfg["profile"]
                    .as_str()
                    .ok_or("Invalid profile override.")?
                    .to_owned();
            }
            if !matches!(profile.as_str(), "local" | "document" | "template") {
                return Err(invalid("Choose a profile of document, template or local.").into());
            }
            break;
        }
        if module && profile != "local" {
            return Err("Open a .jots module in a local JotScript project.".into());
        }
        Ok(Self {
            app_id,
            domains,
            navigation,
            wire,
            web_preset,
            file,
            name,
            title,
            profile,
            source,
            root,
            manifest: project_file,
            settings,
            strict,
            style,
            services,
            inputs: inputs.clone(),
        })
    }

    pub fn storage_key(&self, preview: bool) -> String {
        let mut digest = Sha256::new();
        if let Some(id) = &self.app_id {
            digest.update(id.as_bytes());
            digest.update([0]);
            digest.update(
                self.file
                    .strip_prefix(&self.root)
                    .unwrap_or(&self.file)
                    .as_os_str()
                    .as_encoded_bytes(),
            );
        } else if preview {
            digest.update(self.file.as_os_str().as_encoded_bytes());
        } else {
            // Keep the public key used by existing compiled web apps.
            return "jotkit:".into();
        }
        let mode = if preview { "preview" } else { "web" };
        format!("jotkit:{mode}:{:x}:", digest.finalize())
    }

    pub fn compile(&self, mode: &str, data: Option<&Path>) -> Result<Value> {
        self.compile_with_loading(mode, data, false)
    }

    pub fn compile_with_loading(
        &self,
        mode: &str,
        data: Option<&Path>,
        skeletons: bool,
    ) -> Result<Value> {
        self.compile_options(mode, data, skeletons, false)
    }

    fn compile_options(
        &self,
        mode: &str,
        data: Option<&Path>,
        skeletons: bool,
        ux: bool,
    ) -> Result<Value> {
        if skeletons && self.profile != "local" {
            return Err(
                "Use --skeletons with a local JotKit screen containing a resource boundary.".into(),
            );
        }
        if data.is_some() && self.profile != "template" {
            return Err("Use --data with a template project.".into());
        }
        let mut input = self.compiler_input(mode, skeletons)?;
        if ux {
            input["ux"] = json!(true);
        }
        if let Some(data) = data {
            input["data"] = self.inputs.data(data, false)?;
        }
        run_compiler(input, Some((self.root.clone(), self.inputs.clone())))
    }

    fn compiler_input(&self, mode: &str, skeletons: bool) -> Result<Value> {
        Ok(json!({
            "file":self.file,"root":self.root,"source":self.source,"name":self.name,"mode":mode,
            "preset":self.web_preset.is_some(),"skeletons":skeletons,
            "services":self.services, "manifest":self.manifest,
            "wireResource":self.wire.as_ref().filter(|_| self.is_entry()).map(|config| &config.resource),
            "profile":self.profile,"strict":self.strict,"style":self.style,"configPath":self.settings,
            "config":self.settings.as_ref().map(|p| self.inputs.read(p)).transpose()?,
        }))
    }

    pub fn review_data(files: &[PathBuf], json: bool) -> Result<Value> {
        let mut entries = vec![];
        let mut scopes = vec![];
        for path in files {
            let inputs = Inputs::default();
            let source = inputs.read(path)?;
            let file = path.canonicalize()?;
            let root = file.parent().ok_or("Missing data directory.")?.to_owned();
            let name = file
                .file_name()
                .and_then(|n| n.to_str())
                .ok_or("Expected a UTF-8 filename.")?;
            entries.push(json!({"file":file,"source":source,"name":name}));
            scopes.push((root, inputs));
        }
        run_scoped(
            json!({"mode":"review-data","entries":entries,"json":json}),
            scopes,
        )
    }

    pub fn review(files: &[(&Path, Option<&Path>)], json: bool) -> Result<Value> {
        let mut screens = vec![];
        let mut scopes = vec![];
        for &(file, data) in files {
            let p = Self::open(file, &Inputs::default())?;
            if p.profile == "document" {
                return Err("Use a local or template screen.".into());
            }
            let mut entry = p.compiler_input("review", false)?;
            if let Some(path) = data {
                if p.profile != "template" {
                    return Err("Only templates accept sample data.".into());
                }
                entry["sample"] = match p.inputs.data(path, false) {
                    Ok(value) => json!({"data":value}),
                    Err(error) => json!({"problems":Report::failure(path, error).diagnostics}),
                };
            }
            screens.push(entry);
            scopes.push((p.root, p.inputs));
        }
        run_scoped(
            json!({"mode":"review","screens":screens,"json":json}),
            scopes,
        )
    }
}

pub fn starter_manifest(id: String, preset: Option<&str>) -> Result<String> {
    let result = run_compiler(
        json!({"mode":"new-manifest","name":id,"preset":preset}),
        None,
    )?;
    Ok(result["source"]
        .as_str()
        .ok_or("Cannot create a project manifest.")?
        .to_owned())
}

pub fn starter(file: &str, source: &str) -> Result<String> {
    let result = run_compiler(
        json!({"mode":"starter", "file":file, "source":source}),
        None,
    )?;
    Ok(result["source"]
        .as_str()
        .ok_or("The starter is unavailable.")?
        .to_owned())
}

fn run_compiler(input: Value, modules: Option<(PathBuf, Inputs)>) -> Result<Value> {
    run_scoped(input, modules.into_iter().collect())
}

fn run_scoped(input: Value, scopes: Vec<(PathBuf, Inputs)>) -> Result<Value> {
    let checking = input["mode"] == "check";
    let runtime = Runtime::new()?;
    runtime.set_memory_limit(96 * 1024 * 1024);
    runtime.set_max_stack_size(1024 * 1024);
    let deadline = Instant::now() + Duration::from_secs(5);
    runtime.set_interrupt_handler(Some(Box::new(move || Instant::now() >= deadline)));
    let context = Context::full(&runtime)?;
    let output = context.with(|ctx| -> Result<String> {
        let g = ctx.globals();
        g.set(
            "jotRead",
            Func::from(
                move |ext: String, spec: String, from: String, side: usize| {
                    scopes
                        .get(side)
                        .and_then(|(root, inputs)| inputs.module(root, &ext, &spec, &from))
                },
            ),
        )?;
        g.set(
            "jotHash",
            Func::from(|text: String| format!("{:x}", Sha256::digest(text))),
        )?;
        g.set(
            "jotLength",
            Func::from(|text: String| text.graphemes(true).count() as u32),
        )?;
        g.set("jotBytes", Func::from(|text: String| text.len() as u32))?;
        ctx.eval::<(), _>(COMPILER)
            .catch(&ctx)
            .map_err(|e| format!("Jot compiler failed to start: {e}"))?;
        let compile: Function = g.get("jotCompile")?;
        Ok(compile
            .call((input.to_string(),))
            .catch(&ctx)
            .map_err(|e| format!("Jot could not compile this file: {e}"))?)
    })?;
    let result: Value = serde_json::from_str(&output)?;
    if result["ok"] != true {
        return Err(serde_json::from_value::<Report>(result)?.into());
    }
    if !checking {
        for message in result["messages"]
            .as_array()
            .ok_or("Compiler returned no diagnostics.")?
        {
            if let Some(text) = message.as_str() {
                eprintln!("{text}");
            }
        }
    }
    Ok(result)
}
