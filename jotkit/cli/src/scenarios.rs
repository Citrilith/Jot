//! Deterministic, headless application tests. Only an explicit CLI argument
//! may choose an existing executable. A JD file can never provide a runner.
mod steps;

use crate::{
    build,
    project::{Inputs, Project},
    Options, Result,
};
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::Command,
    time::timeout,
};

const USAGE: &str = r#"jot test [project|main.jot] [--case scenario.jd] [--offline] [--skeletons] [--json]
jot test --runner ./trusted-model --case scenario.jd [--json]

Run tests/*.test.jd in filename order against a freshly built local Jot screen.
Each case starts a new process. The ordinary build needs Rust and Cargo.
Use --runner only with a trusted JotKit JSON-lines executable you built yourself.
No project scripts or runner paths are loaded from a test or manifest.
Run jot init to create a project with a test.

Select by text, tag, part, id, name, testid or typed row key.
Assert with expect, absent, state, pending or idle.
Interact with press, edit, focus, blur, submit, props, session, save and restore.
Complete service work with resolve, reject, confirm, decline or refresh."#;
const MAX_CASES: usize = 128;
const MAX_RESPONSE: u64 = 8 * 1024 * 1024;
const MAX_SUITE: usize = 16 * 1024 * 1024;
const TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Default)]
struct TestOptions {
    screen: Option<String>,
    case: Option<PathBuf>,
    runner: Option<PathBuf>,
    offline: bool,
    skeletons: bool,
    json: bool,
}

impl TestOptions {
    fn parse(args: Vec<String>) -> Option<Self> {
        let mut opts = Self::default();
        let mut args = args.into_iter();
        while let Some(arg) = args.next() {
            match arg.as_str() {
                "--json" => opts.json = true,
                "--offline" => opts.offline = true,
                "--skeletons" => opts.skeletons = true,
                "--case" | "--runner" => {
                    let value = args
                        .next()
                        .filter(|v| !v.starts_with('-') && !v.is_empty())?;
                    let slot = if arg == "--runner" {
                        &mut opts.runner
                    } else {
                        &mut opts.case
                    };
                    if slot.replace(PathBuf::from(value)).is_some() {
                        return None;
                    }
                }
                x if !x.starts_with('-') && opts.screen.is_none() => opts.screen = Some(arg),
                _ => return None,
            }
        }
        if opts.runner.is_some()
            && (opts.case.is_none() || opts.screen.is_some() || opts.offline || opts.skeletons)
        {
            return None;
        }
        Some(opts)
    }
}

struct Scenario {
    name: String,
    steps: Vec<Value>,
}

fn discover(folder: &Path) -> Result<Vec<PathBuf>> {
    let dir = folder.join("tests");
    if !dir.symlink_metadata().is_ok_and(|d| d.is_dir()) {
        return Err("Add a tests/*.test.jd file or use --case scenario.jd.".into());
    }
    let mut files = vec![];
    for entry in fs::read_dir(dir)? {
        let path = entry?.path();
        if path
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|name| name.ends_with(".test.jd"))
        {
            if files.len() == MAX_CASES {
                return Err("Use at most 128 test files per suite.".into());
            }
            files.push(path)
        }
    }
    files.sort();
    if files.is_empty() {
        return Err("No test cases found. Add a tests/*.test.jd file.".into());
    }
    Ok(files)
}

fn cases(explicit: Option<&Path>, folder: &Path) -> Result<Vec<Scenario>> {
    let files = match explicit {
        Some(path) => vec![path.to_path_buf()],
        None => discover(folder)?,
    };
    let mut budget = MAX_SUITE;
    let mut result = Vec::new();
    for file in files {
        let name = file
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or("Expected a UTF-8 test filename.")?;
        if !name.ends_with(".jd") || name == "jotkit.jd" || name.chars().any(|c|c.is_control()||matches!(c,'\u{061c}'|'\u{200e}'|'\u{200f}'|'\u{2028}'..='\u{202e}'|'\u{2066}'..='\u{2069}')) {
            return Err("Use a JD test file with a regular filename.".into());
        }
        let mut data = Inputs::default().data(&file, false).map_err(|_| {
            format!("Cannot read {name}. Run jot check on that JD file and check for cycles.")
        })?;
        budget = budget
            .checked_sub(serde_json::to_vec(&data)?.len())
            .ok_or("Test data exceeds 16 MiB.")?;
        let Some(object) = data.as_object_mut().filter(|o| o.len() == 1) else {
            return Err(format!("{name} needs one steps array.").into());
        };
        let Some(Value::Array(steps)) = object.remove("steps") else {
            return Err(format!("{name} needs a steps array.").into());
        };
        steps::validate(&steps).map_err(|msg| format!("{name} {msg}"))?;
        result.push(Scenario {
            name: name.to_owned(),
            steps,
        });
    }
    Ok(result)
}

pub(crate) fn check_fixture(path: &Path) -> Result<()> {
    cases(Some(path), Path::new(".")).map(|_| ())
}

fn prepare(opts: &TestOptions) -> Result<(PathBuf, Vec<Scenario>)> {
    if let Some(path) = opts.runner.as_ref() {
        if !path.symlink_metadata().is_ok_and(|m| m.is_file()) {
            return Err("Use a regular local executable for --runner.".into());
        }
        return Ok((
            path.canonicalize()?,
            cases(opts.case.as_deref(), Path::new("."))?,
        ));
    }
    let mut args = vec![
        opts.screen.clone().unwrap_or_else(|| ".".to_owned()),
        "--target".into(),
        "native".into(),
    ];
    if opts.offline {
        args.push("--offline".into())
    }
    if opts.skeletons {
        args.push("--skeletons".into())
    }
    let mut options = Options::parse("build".into(), args.into_iter())?;
    let project = Project::open(&options.file, &Inputs::default())?;
    if project.profile != "local" {
        return Err("Interaction tests need a local Jot screen.".into());
    }
    let folder = project.file.parent().ok_or("Missing screen directory.")?;
    let suite = cases(opts.case.as_deref(), folder)?;
    let out = folder.join("build/test");
    options.dir = Some(out.clone());
    build::page(&project, &options, build::Mode::Build)?;
    let binary = out.join(format!("native{}", std::env::consts::EXE_SUFFIX));
    Ok((binary.canonicalize()?, suite))
}

struct Model {
    input: tokio::process::ChildStdin,
    output: BufReader<tokio::process::ChildStdout>,
}

impl Model {
    async fn request(&mut self, request: Value) -> Result<Value> {
        let mut line = serde_json::to_vec(&request)?;
        line.push(b'\n');
        self.input
            .write_all(&line)
            .await
            .map_err(|_| "Model input closed.")?;
        self.input
            .flush()
            .await
            .map_err(|_| "Cannot send the test input.")?;
        let mut reply = Vec::new();
        (&mut self.output)
            .take(MAX_RESPONSE + 1)
            .read_until(b'\n', &mut reply)
            .await
            .map_err(|_| "Cannot read the model response.")?;
        if reply.len() as u64 > MAX_RESPONSE || !reply.ends_with(b"\n") {
            return Err("Expected a response line up to 8 MiB.".into());
        }
        let value: Value =
            serde_json::from_slice(&reply).map_err(|_| "The runner returned invalid JSON.")?;
        if value["ok"] != true {
            // Never echo raw response data or a host-supplied error detail.
            let code = value["error"]["code"]
                .as_str()
                .filter(|s| {
                    s.len() <= 64 && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
                })
                .unwrap_or("unknown");
            return Err(format!("The model rejected the request ({code}).").into());
        }
        Ok(value)
    }
}

async fn execute(path: &Path, case: &Scenario, at: &mut usize) -> Result<()> {
    let mut child = Command::new(path)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| "Cannot start the native test model.")?;
    let test = async {
        let mut model = Model {
            input: child.stdin.take().unwrap(),
            output: BufReader::new(child.stdout.take().unwrap()),
        };
        let mut frame = model.request(json!({"op":"view"})).await?;
        let mut saved = None;
        for (i, step) in case.steps.iter().enumerate() {
            *at = i + 1;
            steps::perform(&mut model, &mut frame, &mut saved, step).await?;
        }
        drop(model);
        if !child.wait().await?.success() {
            return Err("The runner exited unsuccessfully.".into());
        }
        Ok(())
    };
    let result = timeout(TIMEOUT, test)
        .await
        .unwrap_or_else(|_| Err("This test exceeded 20 seconds.".into()));
    if result.is_err() {
        // Also reap a model that is stuck in a read or a write, before starting the next case.
        let _ = child.kill().await;
    }
    result
}

pub fn run(args: Vec<String>) -> Result<()> {
    if args.iter().any(|a| matches!(a.as_str(), "--help" | "-h")) {
        println!("{USAGE}");
        return Ok(());
    }
    let Some(opts) = TestOptions::parse(args) else {
        eprintln!("{USAGE}");
        std::process::exit(2)
    };
    let (path, suite) = prepare(&opts)?;
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    let mut results = vec![];
    let mut failures = 0;
    for case in suite {
        let mut step = 0;
        let result = runtime.block_on(execute(&path, &case, &mut step));
        let mut record = json!({"file":case.name,"ok":result.is_ok(),"steps":case.steps.len()});
        if let Err(issue) = result {
            failures += 1;
            record["failedAt"] = json!(step);
            record["message"] = json!(issue.to_string());
            if !opts.json {
                println!("FAIL  {}  ·  step {step}  ·  {issue}", case.name)
            }
        } else if !opts.json {
            println!("PASS  {}  ·  {step} steps", case.name)
        }
        results.push(record)
    }
    let passed = results.len() - failures;
    if opts.json {
        println!(
            "{}",
            json!({"version":1,"passed":passed,"failed":failures,"cases":results})
        );
    } else {
        println!("{passed} passed  ·  {failures} failed")
    }
    if failures > 0 {
        std::process::exit(1)
    }
    Ok(())
}
