mod build;
mod bundle;
mod images;
mod metadata;
mod prerender;
mod presentation;
mod project;
mod reference;
mod review;
mod scenarios;
mod server;
mod tools;
mod web;

use project::{Inputs, Project};
use std::{
    env, fs,
    io::Write,
    path::{Path, PathBuf},
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;

const HELP: &str = r#"Jot 0.6 preview

  jot doctor [--json]
  jot new <folder> [--example name] | jot new --list
    Apps: counter, profile, pairs, players, registration, market, launch, trails
    Controls: accordion, breadcrumbs, carousel, dialog, disclosure, drag,
              drawer, pagination, popover, tabs, toast, tooltip
  jot fmt file.jot [--check | --write]
  jot check [project|file.jot|module.jots|sheet.joss|data.jd] [--data input.json|input.jd] [--ux] [--deny-warnings] [--json]
  jot test [project|file.jot] [--case scenario.jd] [--offline] [--skeletons] [--json]
  jot inspect [project|file.jot] [--data input.jd] [--json]
  jot review before/main.jot after/main.jot [--data input.jd | --before-data a.jd --after-data b.jd] [--json]
  jot review before.jd after.jd [--json]
  jot docs [project|file.jot|module.jots] [-o folder]
  jot dev [project|file.jot] [--persist] [--port 4173] [--target preview|web]
  jot build [project|file.jot] [--persist] [--data input.json|input.jd] [--target web|html|auto|preview|native|wasm|rust|ir] [-o folder]
  jot build <file.jot> --target web|wasm --prerender [--field-scope NAME] [--release] [-o folder]
  jot build <file.jot> --shell <host.html> [--release]
  jot serve <file.html|file.jot> [--port 4173] [--data input.json|input.jd]

New projects use jotkit.jd. Existing jotkit.json files still work. Keep one per directory.
Use check --ux on a screen to review loading, recovery and hidden controls.
Use check --deny-warnings to fail a check when warnings remain.
Use check --json for an array of diagnostics on stdout. Errors exit with status 1.
Run jot docs for an offline reference, Markdown and JSON in build/docs.
A project uses main.jot. Omit the folder to work in the current project.
A project build writes build/preview/index.html with no extra tools.
A file build defaults to web. Choose --target web for compiled Rust/Wasm.
Compiled targets require Cargo. Add --release or --offline as needed.
Use --prerender for initial.html plus hydration of a compiled local screen.
Add --props public.json or --page-meta page.json to --prerender, --target html or --target auto.
Use --target auto to select static HTML or hydration per complete screen.
Use --target html for static HTML with no script or Wasm. Local screens run
once on the build machine and must not need live model interactions.
Use --images assets.json with --prerender, --target html or --target auto for srcset and sizes.
Use --diagnostics with --prerender to map hydration errors to Jot locations.
Use review --fail-on-change to flag edits. Use --require-complete to flag unmatched sites.
Use --skeletons with a local web, wasm, native or rust build to preview
automatic loading layouts. An explicit loading branch takes precedence.
Use --container for breakpoints relative to a local HTML screen's width.
Use --shared-host on a wasm build to emit reusable host modules and styles.
Add --previews for a standalone light and dark screen preview in previews.html.
Add --report to a browser build for per-file bytes and SHA-256 in bundle.json.
Use --persist on a preview or web app to opt into browser storage.
Run jot dev with --target web for imported components and stores.
Serve a template with --data for HTML at / and rendered IR at /document.json.
Servers listen on 127.0.0.1. Choose --port 0 for an available port.
Use the same port to revisit local saves. Use Ctrl+C to stop.
"#;

struct Options {
    command: String,
    json: bool,
    ux: bool,
    deny_warnings: bool,
    file: PathBuf,
    target: String,
    data: Option<PathBuf>,
    dir: Option<PathBuf>,
    shell: Option<PathBuf>,
    port: u16,
    example: Option<String>,
    offline: bool,
    persist: bool,
    prerender: bool,
    diagnostics: bool,
    skeletons: bool,
    field_scope: Option<String>,
    props: Option<PathBuf>,
    page_meta: Option<PathBuf>,
    images: Option<PathBuf>,
    container: bool,
    shared_host: bool,
    report: bool,
    previews: bool,
    release: bool,
}

impl Options {
    fn parse(command: String, args: impl Iterator<Item = String>) -> Result<Self> {
        let mut args = args.peekable();
        let mut file = None;
        let mut json = false;
        let mut target = None;
        let mut data = None;
        let mut dir = None;
        let mut shell = None;
        let mut port = None;
        let mut example = None;
        let (mut release, mut offline, mut persist) = (false, false, false);
        let mut prerender = false;
        let mut diagnostics = false;
        let mut skeletons = false;
        let (mut ux, mut deny_warnings) = (false, false);
        let mut images = None;
        let mut field_scope = None;
        let (mut props, mut page_meta) = (None, None);
        let mut container = false;
        let (mut shared_host, mut report) = (false, false);
        let mut previews = false;
        let server = matches!(command.as_str(), "dev" | "serve");
        let build = server || command == "build";
        while let Some(arg) = args.next() {
            let mut value = || {
                args.next()
                    .ok_or_else(|| format!("Missing value for {arg}."))
            };
            match arg.as_str() {
                "--json" if command == "check" => json = true,
                "--ux" if command == "check" => ux = true,
                "--deny-warnings" if command == "check" => deny_warnings = true,
                "--example" if command == "new" => example = Some(value()?),
                "--port" if server => port = Some(value()?.parse::<u16>()?),
                "--target" | "-t" if build => target = Some(value()?),
                "--out-dir" | "-o" if command == "build" || command == "docs" => {
                    dir = Some(PathBuf::from(value()?))
                }
                "--data" if command != "new" && command != "docs" => {
                    data = Some(PathBuf::from(value()?))
                }
                "--shell" if build => shell = Some(PathBuf::from(value()?)),
                "--release" if build => release = true,
                "--offline" if build => offline = true,
                "--persist" if build => persist = true,
                "--images" if command == "build" => images = Some(PathBuf::from(value()?)),
                "--diagnostics" if command == "build" => diagnostics = true,
                "--skeletons" if command == "build" || command == "dev" => skeletons = true,
                "--prerender" if command == "build" => prerender = true,
                "--field-scope" if command == "build" => field_scope = Some(value()?),
                "--props" if command == "build" => props = Some(PathBuf::from(value()?)),
                "--page-meta" if command == "build" => page_meta = Some(PathBuf::from(value()?)),
                "--shared-host" if command == "build" => shared_host = true,
                "--container" if command == "build" => container = true,
                "--previews" if command == "build" => previews = true,
                "--report" if command == "build" => report = true,
                _ if !arg.starts_with('-') && file.is_none() => file = Some(PathBuf::from(arg)),
                _ => return Err(format!("Unexpected argument {arg}. Run jot --help.").into()),
            }
        }
        let can_use_project = matches!(command.as_str(), "check" | "docs" | "dev" | "build");
        let mut file = match file {
            Some(file) => file,
            None if can_use_project => PathBuf::from("."),
            None => return Err("Provide a file or directory. Run jot --help.".into()),
        };
        let project = can_use_project && file.symlink_metadata().is_ok_and(|info| info.is_dir());
        if project {
            file.push("main.jot");
            if !file.try_exists()? {
                return Err(format!(
                    "Could not find {}. Open an existing project or run {} new my-app.",
                    file.display(),
                    command_name()
                )
                .into());
            }
        }
        let target = target.unwrap_or_else(|| {
            if (server || (project && !release && !prerender)) && shell.is_none() {
                "preview"
            } else {
                "web"
            }
            .to_owned()
        });
        if !matches!(
            target.as_str(),
            "preview" | "web" | "html" | "auto" | "native" | "rust" | "wasm" | "ir"
        ) || server && !matches!(target.as_str(), "preview" | "web")
        {
            return Err("Invalid target. Run jot --help.".into());
        }
        let initial_html = prerender || matches!(target.as_str(), "html" | "auto");
        if skeletons
            && (prerender || !matches!(target.as_str(), "web" | "wasm" | "rust" | "native"))
        {
            return Err(
                "Use review --fail-on-change to flag edits. Use --require-complete to flag unmatched sites.
Use --skeletons with --target web, wasm, rust or native without --prerender."
                    .into(),
            );
        }
        if (props.is_some() || page_meta.is_some()) && !initial_html {
            return Err(
                "Use --props or --page-meta with --prerender, --target html or --target auto."
                    .into(),
            );
        }
        if images.is_some() && !initial_html {
            return Err("Use --images with --prerender, --target html or --target auto.".into());
        }
        if diagnostics && !prerender {
            return Err("Use --diagnostics with --prerender.".into());
        }
        if container && !initial_html {
            return Err("Use --container with --prerender, --target html or --target auto.".into());
        }
        if shared_host && target != "wasm" {
            return Err("Use --shared-host with --target wasm.".into());
        }
        if previews
            && (!matches!(target.as_str(), "web" | "preview" | "html" | "auto")
                || persist
                || shell.is_some())
        {
            return Err("Use --previews with a standalone web, preview, auto or html build without --persist or --shell.".into());
        }
        if report
            && !matches!(
                target.as_str(),
                "wasm" | "web" | "html" | "preview" | "auto"
            )
        {
            return Err("Use --report with a browser build.".into());
        }
        if let Some(scope) = &field_scope {
            if !prerender
                || scope.is_empty()
                || scope.len() > 64
                || !scope
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
            {
                return Err("Use --field-scope with --prerender and a unique 1-64 character name of ASCII letters, digits, dashes or underscores.".into());
            }
        }
        if prerender && (!matches!(target.as_str(), "web" | "wasm") || shell.is_some() || persist) {
            return Err(
                "Use --prerender with a local web or wasm build without --persist or --shell."
                    .into(),
            );
        }
        if shell.is_some()
            && (target != "web" || persist || file.extension().is_some_and(|s| s == "html"))
        {
            return Err(
                "Use --shell with a local .jot web build. The shell chooses how to save data."
                    .into(),
            );
        }
        if persist
            && (!matches!(target.as_str(), "preview" | "web")
                || file.extension().is_some_and(|s| s == "html"))
        {
            return Err("Use --persist when building or previewing a Jot web app.".into());
        }
        if command == "build" && project && dir.is_none() {
            dir = Some(file.parent().unwrap().join("build").join(&target));
        }
        if file.extension().is_some_and(|s| s == "html") && data.is_some() {
            return Err("Use --data with a template .jot file.".into());
        }
        if file.extension().is_some_and(|s| s == "html") && command != "serve" {
            return Err("Use jot serve for a self-contained HTML file.".into());
        }
        if ux && !file.extension().is_some_and(|s| s == "jot") {
            return Err("Use --ux with a .jot screen or its project folder.".into());
        }
        Ok(Self {
            command,
            json,
            ux,
            deny_warnings,
            file,
            target,
            data,
            dir,
            shell,
            port: port.unwrap_or(4173),
            example,
            offline,
            persist,
            prerender,
            diagnostics,
            skeletons,
            field_scope,
            props,
            page_meta,
            images,
            shared_host,
            container,
            report,
            previews,
            release,
        })
    }

    fn output(&self, p: &Project) -> Result<build::Output> {
        let default = Path::new("build").join(&p.title);
        build::Output::create(self.dir.as_deref().unwrap_or(&default), &p.file)
    }
}

// Keep the printed command copyable in macOS and other POSIX shells, even
// when the executable and project live in folders with spaces or apostrophes.
fn shell_arg(value: &str) -> String {
    if !value.is_empty()
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_-./".contains(&c))
    {
        value.to_owned()
    } else {
        format!("'{}'", value.replace('\'', "'\\''"))
    }
}

fn command_name() -> String {
    shell_arg(&env::args().next().unwrap_or_else(|| "jot".into()))
}

const STARTERS: &[(&str, &str)] = &[
    ("counter", include_str!("../../examples/counter.jot")),
    ("profile", include_str!("../../examples/profile.jot")),
    ("players", include_str!("../../examples/players.jot")),
    ("pairs", include_str!("../../examples/pairs.jot")),
    (
        "registration",
        include_str!("../../examples/registration.jot"),
    ),
    ("market", include_str!("../../examples/market.jot")),
    ("launch", include_str!("../../examples/launch.jot")),
    ("trails", include_str!("../../examples/trails.jot")),
    ("accordion", include_str!("../../examples/ui/accordion.jot")),
    (
        "breadcrumbs",
        include_str!("../../examples/ui/breadcrumbs.jot"),
    ),
    ("carousel", include_str!("../../examples/ui/carousel.jot")),
    ("dialog", include_str!("../../examples/ui/dialog.jot")),
    (
        "disclosure",
        include_str!("../../examples/ui/disclosure.jot"),
    ),
    ("drag", include_str!("../../examples/ui/drag.jot")),
    ("drawer", include_str!("../../examples/ui/drawer.jot")),
    (
        "pagination",
        include_str!("../../examples/ui/pagination.jot"),
    ),
    ("popover", include_str!("../../examples/ui/popover.jot")),
    ("tabs", include_str!("../../examples/ui/tabs.jot")),
    ("toast", include_str!("../../examples/ui/toast.jot")),
    ("tooltip", include_str!("../../examples/ui/tooltip.jot")),
];

fn create(opts: &Options) -> Result<()> {
    let example = opts.example.as_deref().unwrap_or("counter");
    let code = STARTERS
        .iter()
        .find(|(name, _)| *name == example)
        .map(|(_, source)| *source)
        .ok_or("Use jot new --list to see available examples.")?;
    let path = &opts.file;
    if path.symlink_metadata().is_ok() {
        return Err(format!(
            "{} already exists. Choose a new folder. Existing files were left alone.",
            path.display()
        )
        .into());
    }
    let mut sources = vec![("main.jot", code)];
    if example == "counter" {
        sources.push((
            "tests/counter.test.jd",
            include_str!("../../tests/scenarios/counter.test.jd"),
        ));
    }
    if example == "trails" {
        sources.extend([
            (
                "trails/Walk.jots",
                include_str!("../../examples/trails/Walk.jots"),
            ),
            (
                "trails/Featured.jot",
                include_str!("../../examples/trails/Featured.jot"),
            ),
            (
                "trails/TrailCard.jot",
                include_str!("../../examples/trails/TrailCard.jot"),
            ),
            (
                "trails/guide.joss",
                include_str!("../../examples/trails/guide.joss"),
            ),
        ]);
    }
    // Format only these new, embedded .jot files. Never rewrite an existing project.
    let files = sources
        .into_iter()
        .map(|(file, source)| {
            let text = if file.ends_with(".jot") {
                project::starter(file, source)?
            } else {
                source.to_owned()
            };
            Ok((file, text))
        })
        .collect::<Result<Vec<_>>>()?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::create_dir(path)?;
    if example == "counter" {
        fs::create_dir(path.join("tests"))?;
    }
    // A new project must not inherit another app's local data just because
    // both ran on the default development port and both used main.jot.
    let preset = matches!(example, "launch" | "market").then_some(example);
    let settings = project::starter_manifest(project::new_app_id(path)?, preset)?;
    if example == "trails" {
        fs::create_dir(path.join("trails"))?;
    }
    for (file, text) in files.into_iter().chain([
        ("jotkit.jd", settings),
        (".gitignore", "/build/\n".to_owned()),
    ]) {
        fs::File::create_new(path.join(file))?.write_all(text.as_bytes())?;
    }
    let target = if example == "trails" {
        " --target web"
    } else {
        ""
    };
    println!(
        "Created {}. Start the preview with\n\n  {} dev {}{target}",
        path.display(),
        command_name(),
        shell_arg(&path.to_string_lossy())
    );
    Ok(())
}

fn run() -> Result<()> {
    let mut args = env::args().skip(1);
    let command = args.next().unwrap_or_else(|| "--help".into());
    match command.as_str() {
        "help" | "--help" | "-h" => {
            print!("{HELP}");
            return Ok(());
        }
        "--version" | "-V" => {
            println!("jot {} preview", env!("CARGO_PKG_VERSION"));
            return Ok(());
        }
        "test" => return scenarios::run(args.collect()),
        "doctor" => return tools::doctor(args.collect()),
        "fmt" | "format" => return tools::format(args.collect()),
        "inspect" | "review" => return review::run(command == "inspect", args.collect()),
        "new" | "check" | "docs" | "build" | "dev" | "serve" => (),
        _ => return Err("Unknown command. Run jot --help.".into()),
    }
    let args: Vec<_> = args.collect();
    if args
        .iter()
        .any(|arg| matches!(arg.as_str(), "--help" | "-h"))
    {
        print!("{HELP}");
        return Ok(());
    }
    if command == "new" && args == ["--list"] {
        let mut names = STARTERS.iter().map(|(name, _)| *name).collect::<Vec<_>>();
        names.sort_unstable();
        println!("{}", names.join("\n"));
        return Ok(());
    }
    let opts = Options::parse(command, args.into_iter())?;
    match opts.command.as_str() {
        "new" => create(&opts),
        "docs" => reference::generate(&opts.file, opts.dir.as_deref()),
        "serve" | "dev" => tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()?
            .block_on(server::run(opts)),
        _ => {
            if opts.command == "check" {
                let checked = Project::check(&opts.file, opts.data.as_deref(), opts.ux);
                let warnings_denied = opts.deny_warnings
                    && checked.as_ref().is_ok_and(|report| {
                        report
                            .diagnostics
                            .iter()
                            .any(|d| d["severity"] == "warning")
                    });
                if opts.json {
                    let failed = checked.is_err() || warnings_denied;
                    let report =
                        checked.unwrap_or_else(|e| project::Report::failure(&opts.file, e));
                    println!("{}", serde_json::to_string(&report.diagnostics)?);
                    if failed {
                        std::process::exit(1);
                    }
                } else {
                    let report = checked?;
                    if !report.messages.is_empty() {
                        eprintln!("{report}");
                    }
                    if warnings_denied {
                        return Err(
                            "Warnings remain. Fix them or run without --deny-warnings.".into()
                        );
                    }
                    println!("Checked {}.", opts.file.display());
                }
            } else {
                let p = Project::open(&opts.file, &Inputs::default())?;
                let build::Built { html, selection } = build::page(&p, &opts, build::Mode::Build)?;
                let out = opts.output(&p)?;
                if !html.is_empty() {
                    if opts.previews {
                        out.write("previews.html", web::previews(&p.title, &html)?)?;
                    }
                    out.write("index.html", html)?;
                }
                bundle::finish(&out, &p, &opts, selection.as_ref())?;
                if let Some(selection) = selection {
                    println!("Selected {} ({})", selection.mode, selection.reason);
                }
                if opts.previews {
                    println!("Open previews at {}", out.0.join("previews.html").display());
                }
                if matches!(opts.target.as_str(), "web" | "preview" | "html" | "auto") {
                    println!(
                        "Built {} at {}",
                        opts.target,
                        out.0.join("index.html").display()
                    );
                } else {
                    println!("Built {} in {}", opts.target, out.0.display());
                }
            }
            Ok(())
        }
    }
}

fn main() {
    if let Err(e) = run() {
        eprintln!("jot: {e}");
        std::process::exit(1);
    }
}
