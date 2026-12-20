//! Guided setup uses the terminal only. Explicit starters and script invocations
//! still work without a terminal, a package manager or a network connection.
mod files;
mod templates;

use crate::{
    command_name,
    project::{Inputs, Project},
    shell_arg, Result,
};
use std::{
    io::{self, IsTerminal, Write},
    path::{Path, PathBuf},
};
use unicode_segmentation::UnicodeSegmentation;

pub(crate) const HELP: &str = r#"Jot 0.6 preview   •   Project setup

  jot init                             Choose a folder, name and starter
  jot init .                           Set up or check this folder
  jot init my-app                      Set up a new or existing folder
  jot init [folder] --template app      A checklist with a built-in preview
  jot init [folder] --template components
                                       Component, JotScript and Joss with a web build
  jot init [folder] --template blank    One heading and a test
  jot init [folder] --example pairs     Start with an existing example
  jot init --list                      Print available example names

  --name "My app"       Set the guide title and the title in a new template
  --dry-run             Show planned paths without writing files
  --interactive, -i     Ask for missing choices and confirm the plan
  --yes, -y             Use defaults without questions, even in a terminal

An empty folder, a fresh repository or a Jot project defaults to the current
folder. In a busy folder Jot suggests a new subfolder. The default is app.
Run again without a starter to check main.jot and fill in missing setup files.
Existing files stay in place. Use --dry-run to see what would be added.
Press Enter for a default or type :quit to cancel. Folder prompts accept ~/.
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
    fn parse(args: Vec<String>) -> Result<Self> {
        let mut cfg = Self::default();
        let mut args = args.into_iter();
        while let Some(arg) = args.next() {
            let mut value = || {
                args.next()
                    .filter(|s| !s.trim().is_empty() && !s.starts_with('-'))
                    .ok_or_else(|| format!("Give {arg} a value. Run jot init --help."))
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
                        return Err("Unknown example. Run jot init --list for names.".into());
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
                _ => return Err(format!("Unexpected argument {arg}. Run jot init --help.").into()),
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

fn choose_folder(suggestion: Option<&str>) -> Result<Option<PathBuf>> {
    let (message, default) = match suggestion {
        Some(folder) => ("Folder (new, existing, or . for here)", folder),
        None => ("Choose another folder, or press Enter to cancel", "cancel"),
    };
    loop {
        let Some(input) = ask(message, default)? else {
            return Ok(None);
        };
        if suggestion.is_none() && input == "cancel" {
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

pub fn run(args: Vec<String>) -> Result<()> {
    if args.iter().any(|s| matches!(s.as_str(), "-h" | "--help")) {
        print!("{HELP}");
        return Ok(());
    }
    if args == ["--list"] {
        if io::stdout().is_terminal() {
            println!("Start with jot init my-app --example NAME\n");
            for id in examples() {
                println!("  {id:<13} {}", templates::lesson(id));
            }
            println!("\nFor a new app, run jot init or use --template app, components or blank.");
        } else {
            println!("{}", examples().join("\n"));
        }
        return Ok(());
    }
    let opts = Setup::parse(args)?;
    let guided = opts.interactive
        || (!opts.yes
            && !opts.dry
            && (opts.folder.is_none() || opts.kind.is_none())
            && io::stdin().is_terminal()
            && io::stdout().is_terminal());
    if guided {
        println!("\n  Jot 0.6  •  Project setup\n  Press Enter to accept a default, or type :quit to cancel.\n");
    }
    let mut path = match opts.folder {
        Some(p) => p,
        None => {
            let suggestion = files::suggested_folder()?;
            if guided {
                if suggestion != "." {
                    println!("  This folder is in use. Press Enter for a new subfolder or type . to use it here.");
                }
                let Some(choice) = choose_folder(Some(&suggestion))? else {
                    return cancelled();
                };
                choice
            } else if suggestion == "." || opts.yes || opts.dry {
                PathBuf::from(suggestion)
            } else {
                return Err(concat!(
                    "This folder is in use. Choose a destination.\n",
                    "  jot init my-app     Create an app in my-app\n",
                    "  jot init .          Use this folder and keep existing files\n",
                    "  jot init -i         Start guided setup",
                )
                .into());
            }
        }
    };

    let mut starter = opts.kind;
    let mut name = opts.name;
    let plan = loop {
        files::check_folder(&path)?;
        let resume = files::has_entry(&path)? && starter.is_none() && name.is_none();
        if !resume
            && starter.is_none()
            && !files::has_entry(&path)?
            && files::needs_starter_choice(&path)?
        {
            if !guided {
                return Err("Found a Jot project with other files and no main.jot. Check your entry with jot check <file.jot> or explicitly choose --template or --example to add main.jot. Nothing was written.".into());
            }
            println!("  This Jot project has other files and no main.jot. Choose a starter to add main.jot or type :quit to keep the existing layout.");
        }
        let prepared = if resume {
            files::Plan::prepare(&path, None)
        } else {
            if name.is_none() {
                let suggested = default_title(&path);
                name = Some(if guided {
                    loop {
                        let Some(s) = ask("Project name", &suggested)? else {
                            return cancelled();
                        };
                        if valid_title(&s) {
                            break s;
                        }
                        println!("  Use a one-line project name with 1 to 80 characters.");
                    }
                } else {
                    suggested
                });
            }
            let title = name
                .as_deref()
                .filter(|s| valid_title(s))
                .ok_or("Use a one-line project name with 1 to 80 characters.")?;
            if starter.is_none() {
                starter = if guided {
                    choose()?
                } else {
                    Some("app".into())
                };
            }
            let Some(kind) = starter.as_deref() else {
                return cancelled();
            };
            files::Plan::prepare(&path, Some((kind, title)))
        };
        match prepared {
            Ok(plan) => break plan,
            Err(error) if guided => {
                println!("\n  {error}");
                let Some(choice) = choose_folder(None)? else {
                    return cancelled();
                };
                path = choice;
            }
            Err(error) => return Err(error),
        }
    };
    let title = &plan.title;
    let kind = &plan.kind;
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
    if !plan.files.is_empty() && plan.kept.iter().any(|name| name == ".gitignore") {
        println!("  Check that your ignore rules cover /build/.");
    }
    let mut target = templates::target(kind);
    if !target.is_empty() {
        println!("  The web preview needs Rust, Cargo and wasm32-unknown-unknown.");
    }
    if opts.dry {
        println!("\nDry run. Nothing was written.");
        return Ok(());
    }
    if guided && !plan.files.is_empty() {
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
    let entry = path.join("main.jot");
    if plan.existing {
        if plan.files.is_empty() {
            println!(
                "\nAlready set up. Checked {}. No files changed.",
                entry.display()
            );
        } else {
            println!(
                "\nCompleted setup. Checked {} and kept your existing files.",
                entry.display()
            );
        }
        if kind == "existing" {
            let project = Project::open(&entry, &Inputs::default())?;
            if project.profile != "local" {
                println!(
                    "  Run {cmd} check{dir} to check this {} project.",
                    project.profile
                );
                return Ok(());
            }
            if project.compile("preview", None).is_err() {
                target = " --target web";
            }
        }
    } else {
        println!("\nCreated and checked {title}.");
    }
    if !target.is_empty() {
        if let Some(hint) = crate::tools::web_setup_hint() {
            println!("  Check the source now with {cmd} check{dir}.");
            println!("  Before the first web preview, complete setup for this starter.");
            println!("  {hint}");
            println!("  Run {cmd} doctor to check the installation.");
        } else {
            println!("  Detected Rust, Cargo and the WebAssembly target.");
        }
    }
    println!("Start the preview with\n\n  {cmd} dev{dir}{target}\n");
    if plan.test.is_some() {
        println!(
            "  Edit {}. Run {cmd} test{dir} with Rust and Cargo.",
            entry.display()
        );
    } else {
        println!(
            "  Edit {}. Run {cmd} check{dir} to check it.",
            entry.display()
        );
    }
    if let Some(guide) = plan.guide {
        println!(
            "  See {} for your first edit and build.",
            path.join(guide).display()
        );
    }
    Ok(())
}
