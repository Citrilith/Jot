//! Inspect checked source without compiling a crate or executing an app.
use crate::{project::Project, Result};
use std::path::{Path, PathBuf};

const USAGE: &str = r#"jot inspect [folder|main.jot] [--data input.jd] [--json]
jot review before/main.jot after/main.jot [--data input.jd | --before-data old.jd --after-data new.jd] [--json]
jot review before.jd after.jd [--json]

JD compares data and references before projection. Use jot check for a manifest.
A directory selects main.jot. Use local or template screens in Jot 0.6.
Templates accept JD or JSON samples. The two revisions can use separate projects.
Reports show changes and unmatched sites. A review with changes succeeds by default.
Use --fail-on-change to fail on any reported change, including a wording edit.
Use --require-complete to fail on unmatched controls in screen reviews.
A failed check exits 1. Invalid usage exits 2."#;

#[derive(Default)]
struct Review {
    files: Vec<PathBuf>,
    json: bool,
    fail_on_change: bool,
    require_complete: bool,
    common: Option<PathBuf>,
    before: Option<PathBuf>,
    after: Option<PathBuf>,
}

impl Review {
    fn parse(inspect: bool, args: Vec<String>) -> Option<Self> {
        let mut result = Self::default();
        let mut args = args.into_iter();
        while let Some(arg) = args.next() {
            let dest = match arg.as_str() {
                "--json" => {
                    result.json = true;
                    continue;
                }
                "--fail-on-change" if !inspect => {
                    result.fail_on_change = true;
                    continue;
                }
                "--require-complete" if !inspect => {
                    result.require_complete = true;
                    continue;
                }
                "--data" => &mut result.common,
                "--before-data" if !inspect => &mut result.before,
                "--after-data" if !inspect => &mut result.after,
                "--" => {
                    result.files.extend(args.map(PathBuf::from));
                    break;
                }
                _ if !arg.starts_with('-') => {
                    result.files.push(arg.into());
                    continue;
                }
                _ => return None,
            };
            if dest.is_some() {
                return None;
            }
            *dest = Some(
                args.next()
                    .filter(|x| !x.is_empty() && !x.starts_with('-'))?
                    .into(),
            );
        }
        if inspect && result.files.is_empty() {
            result.files.push(".".into())
        }
        if result.files.len() != if inspect { 1 } else { 2 }
            || result.before.is_some() != result.after.is_some()
            || result.before.is_some() && result.common.is_some()
        {
            return None;
        }
        for path in &mut result.files {
            if path.symlink_metadata().is_ok_and(|m| m.is_dir()) {
                path.push("main.jot");
            }
        }
        if result.require_complete && result.data_review() {
            return None;
        }
        if result.data_review()
            && (inspect
                || result.common.is_some()
                || result.before.is_some()
                || result.files.iter().any(|p| {
                    !p.extension().is_some_and(|s| s == "jd")
                        || p.file_name().is_some_and(|s| s == "jotkit.jd")
                }))
        {
            return None;
        }
        Some(result)
    }

    fn data_review(&self) -> bool {
        self.files
            .iter()
            .any(|p| p.extension().is_some_and(|s| s == "jd"))
    }
}

pub fn run(inspect: bool, args: Vec<String>) -> Result<()> {
    if args.iter().any(|a| matches!(a.as_str(), "-h" | "--help")) {
        println!("{USAGE}");
        return Ok(());
    }
    let Some(opts) = Review::parse(inspect, args) else {
        eprintln!("{USAGE}");
        std::process::exit(2);
    };
    let samples = [opts.before.as_deref(), opts.after.as_deref()];
    let files: Vec<(&Path, Option<&Path>)> = opts
        .files
        .iter()
        .zip(samples)
        .map(|(path, sample)| (path.as_path(), sample.or(opts.common.as_deref())))
        .collect();
    // A raw import or manifest error may contain private values. In particular
    // don't include intercepted source in the report or in stderr.
    let advice = if files.iter().any(|(_, sample)| sample.is_some()) {
        "Review unavailable. Check the project paths and use sample data only with templates."
    } else {
        "Review unavailable. Check the paths and use Jot 0.6 local or template screens. Run jot check for details."
    };
    let result = if opts.data_review() {
        Project::review_data(&opts.files, opts.json)
            .map_err(|_| "Review unavailable. Check the JD paths and imports.")?
    } else {
        Project::review(&files, opts.json).map_err(|_| advice)?
    };
    println!(
        "{}",
        result["output"].as_str().ok_or("Missing review output.")?
    );
    if result["failed"] == true
        || (opts.fail_on_change && result["changed"] == true)
        || (opts.require_complete && result["partial"] == true)
    {
        std::process::exit(1)
    }
    Ok(())
}
