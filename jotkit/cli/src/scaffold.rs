//! Guided setup uses the terminal only. Explicit starters and script invocations
//! still work without a terminal, a package manager or a network connection.
mod files;
mod templates;

use crate::{command_name, shell_arg, Result};
use std::{
    io::{self, IsTerminal, Write},
    path::{Path, PathBuf},
};
use unicode_segmentation::UnicodeSegmentation;

pub(crate) const HELP: &str = r#"Jot 0.6 preview   •   Project setup

  jot new                              Choose a folder, name and starter
  jot new .                            Add Jot to the current folder
  jot init                             Same as jot new .
  jot new [folder] --template app       Checklist with a built-in preview
  jot new [folder] --template components
                                       Component, JotScript and Joss with a web build
  jot new [folder] --template blank     One heading and a test
  jot new [folder] --example pairs      Start with an existing example
  jot new --list                       Print available example names

  --name "My app"       Set the guide title and the title in a new template
  --dry-run             Show planned paths without writing files
  --interactive, -i     Ask for missing choices and confirm the plan
  --yes, -y             Use defaults without questions, even in a terminal

Supply a new or existing folder. Existing files are never replaced.
With --yes the defaults are my-app and the app template. An unqualified
folder in a non-interactive script keeps the original counter example.
In the wizard, press Enter for a default or type :quit to cancel.
Use . for this folder or ~/ for your home folder in a folder prompt.
"#;

#[derive(Default)]
struct Setup {
    folder: Option<PathBuf>,
    kind: Option<String>,
    name: Option<String>,
    interactive: bool,
    yes: bool,
    dry: bool,
}

impl Setup {
    fn parse(init: bool, args: Vec<String>) -> Result<Self> {
        let mut cfg = Self::default();
        if init {
            cfg.folder = Some(PathBuf::from("."));
        }
        let mut args = args.into_iter();
        while let Some(arg) = args.next() {
            let mut value = || {
                args.next()
                    .filter(|s| !s.trim().is_empty() && !s.starts_with('-'))
                    .ok_or_else(|| format!("Give {arg} a value. Run jot new --help."))
            };
            match arg.as_str() {
                "--template" | "--example" => {
                    if cfg.kind.is_some() {
                        return Err("Choose one --template or --example.".into());
                    }
                    let name = value()?;
                    if arg == "--template" && !templates::TEMPLATES.contains(&name.as_str()) {
                        return Err("Choose --template app, components or blank. Use --example for a named example.".into());
                    }
                    if arg == "--example" && !templates::EXAMPLES.iter().any(|(id, _)| *id == name)
                    {
                        return Err("Unknown example. Run jot new --list for names.".into());
                    }
                    cfg.kind = Some(name);
                }
                "--name" if cfg.name.is_none() => cfg.name = Some(value()?.trim().to_owned()),
                "--yes" | "-y" => cfg.yes = true,
                "--interactive" | "-i" => cfg.interactive = true,
                "--dry-run" => cfg.dry = true,
                _ if cfg.folder.is_none() && !arg.starts_with('-') => {
                    cfg.folder = Some(folder(&arg)?)
                }
                _ => return Err(format!("Unexpected argument {arg}. Run jot new --help.").into()),
            }
        }
        if cfg.interactive && cfg.yes {
            return Err("Use either --interactive or --yes.".into());
        }
        Ok(cfg)
    }
}

fn plain(text: &str) -> bool {
    !text.trim().is_empty() && !text.chars().any(|c|c.is_control() || matches!(c,'\u{061c}'|'\u{200e}'|'\u{200f}'|'\u{2028}'..='\u{202e}'|'\u{2066}'..='\u{2069}'))
}

fn folder(input: &str) -> Result<PathBuf> {
    if !plain(input) {
        return Err("Use a folder name without control characters.".into());
    }
    let path: PathBuf = Path::new(input).components().collect();
    Ok(if path.as_os_str().to_string_lossy().starts_with('-') {
        Path::new(".").join(path)
    } else {
        path
    })
}

// A terminal prompt has no shell to expand a home prefix. Treat the rest
// literally, including spaces, quotes and dollar signs.
fn prompt_path(input: &str) -> Result<PathBuf> {
    let mut path = folder(input)?;
    if let Ok(suffix) = path.strip_prefix("~") {
        let home = std::env::home_dir()
            .filter(|home| home.is_absolute())
            .ok_or("Could not find your home folder. Enter a full path instead.")?;
        path = home.join(suffix);
    }
    files::check_folder(&path)?;
    Ok(path)
}

fn choose_folder(retry: bool) -> Result<Option<PathBuf>> {
    let (message, default) = if retry {
        ("Choose another folder, or press Enter to cancel", "")
    } else {
        ("Folder (new, existing, or . for here)", "my-app")
    };
    loop {
        let Some(input) = ask(message, default)? else {
            return Ok(None);
        };
        if input.is_empty() {
            return Ok(None);
        }
        match prompt_path(&input) {
            Ok(path) => return Ok(Some(path)),
            Err(error) => println!("  {error}"),
        }
    }
}

fn default_title(path: &Path) -> String {
    let full = path
        .canonicalize()
        .or_else(|_| std::path::absolute(path))
        .ok();
    let base = full
        .as_ref()
        .and_then(|p| p.file_name())
        .and_then(|s| s.to_str())
        .unwrap_or("My app");
    let words = base
        .split(['-', '_', ' '])
        .filter(|s| !s.is_empty())
        .map(|s| {
            let mut chars = s.chars();
            format!("{}{}", chars.next().unwrap().to_uppercase(), chars.as_str())
        })
        .collect::<Vec<_>>()
        .join(" ");
    if valid_title(&words) {
        words
    } else {
        "My app".into()
    }
}

fn valid_title(text: &str) -> bool {
    plain(text) && text.len() <= 512 && text.graphemes(true).count() <= 80
}

fn ask(prompt: &str, default: &str) -> Result<Option<String>> {
    print!("  {prompt} [{default}]  ");
    io::stdout().flush()?;
    let mut line = String::new();
    if io::stdin().read_line(&mut line)? == 0 || line.trim() == ":quit" {
        return Ok(None);
    }
    Ok(Some(if line.trim().is_empty() {
        default.into()
    } else {
        line.trim().into()
    }))
}

fn examples() -> Vec<&'static str> {
    let mut names = templates::EXAMPLES
        .iter()
        .map(|(id, _)| *id)
        .collect::<Vec<_>>();
    names.sort_unstable();
    names
}

fn choose() -> Result<Option<String>> {
    println!("\n  1  App          A working checklist with an instant preview\n  2  Components   The same app with JotScript and Joss in separate files\n                  Uses Rust, Cargo and the WebAssembly target\n  3  Blank        A single screen you can build on\n  4  Examples     Browse games, forms, controls and more\n");
    loop {
        let Some(s) = ask("Choose a number or name", "1")? else {
            return Ok(None);
        };
        let choice = s.to_ascii_lowercase();
        match choice.as_str() {
            "1" | "2" | "3" => {
                return Ok(Some(
                    templates::TEMPLATES[choice.parse::<usize>()? - 1].into(),
                ))
            }
            "4" | "examples" | "?" => {
                let names = examples();
                println!();
                for (i, name) in names.iter().enumerate() {
                    println!("  {:>2}  {name:<13} {}", i + 1, templates::lesson(name));
                }
                loop {
                    let Some(s) = ask("Example name or number", "counter")? else {
                        return Ok(None);
                    };
                    if let Some(i) = s
                        .parse::<usize>()
                        .ok()
                        .and_then(|v| v.checked_sub(1))
                        .and_then(|v| names.get(v))
                    {
                        return Ok(Some((*i).into()));
                    }
                    if let Some(name) = names.iter().find(|id| id.eq_ignore_ascii_case(&s)) {
                        return Ok(Some((*name).into()));
                    }
                    println!("  Choose a number or name from the examples.");
                }
            }
            _ if templates::known(&choice) => return Ok(Some(choice)),
            _ => println!("  Choose 1, 2, 3 or 4, or enter a starter name."),
        }
    }
}

fn cancelled() -> Result<()> {
    println!("Cancelled. Nothing was written.");
    Ok(())
}

pub fn run(init: bool, args: Vec<String>) -> Result<()> {
    if args.iter().any(|s| matches!(s.as_str(), "-h" | "--help")) {
        print!("{HELP}");
        return Ok(());
    }
    if args == ["--list"] {
        if io::stdout().is_terminal() {
            println!("Start with jot new my-app --example NAME\n");
            for id in examples() {
                println!("  {id:<13} {}", templates::lesson(id));
            }
            println!("\nFor a new app, run jot new or use --template app, components or blank.");
        } else {
            println!("{}", examples().join("\n"));
        }
        return Ok(());
    }
    let opts = Setup::parse(init, args)?;
    let guided = opts.interactive
        || (!opts.yes
            && !opts.dry
            && (opts.folder.is_none() || opts.kind.is_none())
            && io::stdin().is_terminal()
            && io::stdout().is_terminal());
    if guided {
        println!("\n  Jot 0.6  •  New project\n  Press Enter to accept a default, or type :quit to cancel.\n");
    }
    let explicit_name = opts.name.is_some();
    let default_folder = opts.folder.is_none();
    let mut path = match opts.folder {
        Some(p) => p,
        None if guided => {
            let Some(choice) = choose_folder(false)? else {
                return cancelled();
            };
            choice
        }
        None if opts.yes || opts.dry => PathBuf::from("my-app"),
        None => {
            return Err(concat!(
                "Run jot new in a terminal or supply a destination.\n",
                "  jot new my-app --yes     Create a checklist in my-app\n",
                "  jot new . --yes          Use the current folder\n",
                "  jot new --interactive    Answer prompts on standard input",
            )
            .into())
        }
    };
    files::check_folder(&path)?;
    let suggested = default_title(&path);
    let title = match opts.name {
        Some(s) if valid_title(&s) => s,
        Some(_) => return Err("Use a one-line project name with 1 to 80 characters.".into()),
        None if guided => loop {
            let Some(s) = ask("Project name", &suggested)? else {
                return cancelled();
            };
            if valid_title(&s) {
                break s;
            }
            println!("  Use a one-line project name with 1 to 80 characters.");
        },
        None => suggested,
    };
    let kind = match opts.kind {
        Some(k) => k,
        None if guided => {
            let Some(k) = choose()? else {
                return cancelled();
            };
            k
        }
        None if opts.yes || explicit_name || default_folder || init || path == Path::new(".") => {
            "app".into()
        }
        None => "counter".into(),
    };
    let plan = loop {
        match files::Plan::prepare(&path, &kind, &title) {
            Ok(plan) => break plan,
            Err(error) if guided && !init => {
                println!("\n  {error}");
                let Some(choice) = choose_folder(true)? else {
                    return cancelled();
                };
                path = choice;
            }
            Err(error) => return Err(error),
        }
    };
    let display = if path == Path::new(".") {
        "current folder".to_owned()
    } else {
        path.display().to_string()
    };
    println!("\n  {title}  •  {kind}  •  {display}");
    for (file, _) in &plan.files {
        println!("    + {file}");
    }
    for path in &plan.kept {
        println!("    Keep existing {path}");
    }
    if plan.kept.contains(&".gitignore") {
        println!("  Check that your ignore rules cover /build/.");
    }
    let target = templates::target(&kind);
    if !target.is_empty() {
        println!("  The web preview needs Rust, Cargo and wasm32-unknown-unknown.");
    }
    if opts.dry {
        println!("\nDry run. Nothing was written.");
        return Ok(());
    }
    if guided {
        println!();
        loop {
            match ask("Create these files?", "Y/n")?
                .map(|s| s.to_ascii_lowercase())
                .as_deref()
            {
                Some("y" | "yes" | "y/n") => break,
                None | Some("n" | "no") => return cancelled(),
                _ => println!("  Enter y or n."),
            }
        }
    }
    plan.create(&path)?;
    let cmd = command_name();
    let dir = if path == Path::new(".") {
        String::new()
    } else {
        format!(" {}", shell_arg(&path.to_string_lossy()))
    };
    println!("\nCreated and checked {title}. Start the preview with\n\n  {cmd} dev{dir}{target}\n");
    if !target.is_empty() {
        println!("  Run {cmd} doctor to check web build support.");
    }
    println!(
        "  Edit {}. Run {cmd} test{dir} with Rust and Cargo.",
        path.join("main.jot").display()
    );
    if let Some(guide) = plan.guide {
        println!(
            "  See {} for your first edit and build.",
            path.join(guide).display()
        );
    }
    Ok(())
}
