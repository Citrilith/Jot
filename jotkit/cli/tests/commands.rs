//! These are distribution tests. Every child runs with an empty PATH.
use serde_json::{json, Value};
use std::{
    fs,
    io::{BufRead, BufReader, Read, Write},
    net::TcpStream,
    path::{Path, PathBuf},
    process::{Child, Command, Output, Stdio},
    sync::atomic::{AtomicUsize, Ordering},
    thread::sleep,
    time::{Duration, Instant},
};

struct Work(PathBuf);
impl Work {
    fn new() -> Self {
        static N: AtomicUsize = AtomicUsize::new(0);
        let root = std::env::temp_dir().join(format!(
            "jot cli {} {}",
            std::process::id(),
            N.fetch_add(1, Ordering::SeqCst)
        ));
        fs::create_dir(&root).unwrap();
        Self(root)
    }
    fn write(&self, file: &str, text: &str) {
        fs::write(self.0.join(file), text).unwrap()
    }
    fn read(&self, file: &str) -> String {
        fs::read_to_string(self.0.join(file)).unwrap()
    }
    fn command(&self, args: &[&str]) -> Command {
        let mut cmd = Command::new(env!("CARGO_BIN_EXE_jot"));
        cmd.args(args)
            .current_dir(&self.0)
            .env("PATH", self.0.join("no tools"))
            .env_remove("NODE_PATH");
        cmd
    }
    fn run(&self, args: &[&str], ok: bool) -> Output {
        let result = self.command(args).output().unwrap();
        assert_eq!(
            result.status.success(),
            ok,
            "{args:?}: {}",
            String::from_utf8_lossy(&result.stderr)
        );
        result
    }
}
impl Drop for Work {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap()
    }
}

#[test]
fn live_wire_requires_an_explicit_policy_and_validates_the_project_before_cargo() {
    let w = Work::new();
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../examples/fieldday/live");
    for file in [
        "main.jot",
        "helpers.jots",
        "live.jots",
        "app.joss",
        "api.json",
        "jotkit.jd",
    ] {
        fs::copy(root.join(file), w.0.join(file)).unwrap();
    }
    let original = w.read("jotkit.jd");
    // A check or ordinary Rust build never discovers or executes native code.
    w.write("policy.rs", "compile_error!(\"unexpected policy\");");
    w.run(&["check", ".", "--ux", "--deny-warnings"], true);
    w.run(&["build", ".", "-t", "rust"], true);
    assert!(!w.0.join("build/rust/wire_policy.rs").exists());
    assert!(w.read("build/rust/bridge.rs").contains("export_model!"));
    let reject = |args: &[&str], needle: &str| {
        let output = w.run(args, false);
        let message = String::from_utf8_lossy(&output.stderr);
        assert!(message.contains(needle), "{message}");
    };
    let remote = original.replace("loopback-demo-v1", "https-v1").replace(
        "port: 4388\n    portVariable: FIELDDAY_PORT",
        "origin: \"https://events.example.org:8443\"",
    );
    w.write("jotkit.jd", &remote);
    w.run(&["check", "."], true);
    let with_domains = format!(
        "{remote}\n  # ios\n    appIdPrefix: \"ABCDE12345\"\n    > associatedDomains | \"webcredentials:fieldday.example.org\"\n"
    );
    w.write("jotkit.jd", &with_domains);
    w.run(&["check", "."], true);
    for bad in [
        "webcredentials:127.0.0.1",
        "https://events.example.org",
        "webcredentials:fieldday.example.org:443",
    ] {
        w.write(
            "jotkit.jd",
            &with_domains.replace("webcredentials:fieldday.example.org", bad),
        );
        reject(&["check", "."], "ios.associatedDomains");
    }
    w.write("jotkit.jd", &with_domains.replace("ABCDE12345", "short"));
    reject(&["check", "."], "ios.appIdPrefix");
    w.write(
        "jotkit.jd",
        &format!("{with_domains}    bundleId: \"org.other.app\"\n"),
    );
    reject(&["check", "."], "wire.bundleId");
    for (before, after, expected) in [
        ("https://", "http://", "HTTPS wire origin"),
        (
            "events.example.org",
            "user@events.example.org",
            "HTTPS wire origin",
        ),
        ("origin:", "port: 4388\n    origin:", "demo port"),
        (
            "origin:",
            "caCertificate: bad\n    origin:",
            "caCertificate",
        ),
    ] {
        w.write("jotkit.jd", &remote.replacen(before, after, 1));
        reject(&["check", "."], expected);
    }
    w.write("jotkit.jd", &original);
    w.write(
        "key.pem",
        "-----BEGIN PRIVATE KEY-----\nexample\n-----END PRIVATE KEY-----",
    );
    for target in ["ios-project", "ios-sim-app"] {
        reject(&["build", ".", "-t", target], "--wire-policy");
        reject(
            &[
                "build",
                ".",
                "-t",
                target,
                "--wire-origin",
                "https://example.org",
            ],
            "--wire-policy",
        );
        let build = ["build", ".", "-t", target, "--wire-policy", "policy.rs"];
        reject(
            &[&build[..], &["--wire-ca", "key.pem"]].concat(),
            "needs an HTTPS wire origin",
        );
        reject(
            &[&build[..], &["--wire-origin", "http://localhost"]].concat(),
            "HTTPS wire origin",
        );
        reject(
            &[
                &build[..],
                &[
                    "--wire-origin",
                    "https://example.org",
                    "--wire-ca",
                    "key.pem",
                ],
            ]
            .concat(),
            "public PEM CA",
        );
        reject(
            &[
                "build",
                ".",
                "-t",
                target,
                "--persist",
                "--wire-policy",
                "policy.rs",
            ],
            "offline storage",
        );
        reject(
            &["build", ".", "-t", target, "--wire-policy", "main.jot"],
            ".rs policy",
        );
    }
    reject(
        &["build", ".", "-t", "web", "--wire-policy", "policy.rs"],
        "iOS target",
    );
    for (before, after, expected) in [
        (
            "live.board",
            "live.other",
            "session resource named live.other",
        ),
        ("loopback-demo-v1", "https://example.com", "wire.transport"),
        ("storage: fieldday", "storage: ../other", "storage"),
        ("id: studio", "id: DESK", "wire.accounts"),
        ("| 1 | 6 | 12", "| 1 | Workshop | 12", "wire.fields.seats"),
        ("maxLength: 4096", "maxLength: 0", "wire.fields.title"),
        ("bundleId:", "otherId:", "otherId"),
    ] {
        w.write("jotkit.jd", &original.replacen(before, after, 1));
        reject(&["check", "."], expected);
    }
    assert!(!w.0.join("build/ios-project").exists());
}

#[test]
fn navigation_is_validated_and_exported_from_both_manifest_formats() {
    let w = Work::new();
    w.write(
        "main.jot",
        ">> document:\n  > main [key=\"Home\"]:\n    > text: Hello <\n  < main\n<< document\n",
    );
    w.write(
        "jotkit.jd",
        r#">> jotkit
  edition: "0.6"
  profile: local
  # navigation
    title: Trips
    root: Home
    > routes
      # [id: Detail title: Detail back: home]
    > menu
      # [part: home title: Home]
"#,
    );
    let args = ["build", "main.jot", "--target", "rust", "-o", "out"];
    w.run(&args, true);
    let path = "out/JotNavigation.json";
    let compiled: Value = serde_json::from_str(&w.read(path)).unwrap();
    assert_eq!(compiled["routes"][0]["back"], "home");
    assert_eq!(compiled["menu"][0]["shortcut"], false);
    fs::remove_file(w.0.join("jotkit.jd")).unwrap();
    let mut config = json!({"edition":"0.6","profile":"local","navigation":compiled});
    w.write("jotkit.json", &config.to_string());
    w.run(&args, true);
    assert_eq!(
        serde_json::from_str::<Value>(&w.read(path)).unwrap(),
        compiled
    );
    config["navigation"]["routes"][0]["parent"] = json!("Missing");
    w.write("jotkit.json", &config.to_string());
    let error = w.run(&["check", "main.jot"], false);
    assert!(String::from_utf8_lossy(&error.stderr).contains("Unknown navigation parent"));
    w.run(&args, false);
    assert_eq!(
        serde_json::from_str::<Value>(&w.read(path)).unwrap(),
        compiled
    );
    config.as_object_mut().unwrap().remove("navigation");
    w.write("jotkit.json", &config.to_string());
    w.run(&args, true);
    assert!(!w.0.join(path).exists());
}

#[test]
fn docs_follow_checked_imports_and_use_only_the_declared_sources() {
    let w = Work::new();
    w.run(&["init", "walk", "--example", "trails"], true);
    w.write("walk/unrelated.jots", "this file should not be read");
    w.run(&["docs", "walk"], true);
    let api: Value = serde_json::from_str(&w.read("walk/build/docs/api.json")).unwrap();
    let pages = api["files"].as_array().unwrap();
    assert_eq!(pages.len(), 4);
    assert_eq!(pages[0]["file"], "main.jot");
    assert!(pages
        .iter()
        .any(|p| p["file"] == "trails/TrailCard.jot" && p["symbols"][2]["kind"] == "event"));
    let md = w.read("walk/build/docs/API.md");
    assert_eq!(md.matches("type Trail =").count(), 1);
    assert!(md.contains("event choose(id: Int)"));
    assert!(!md.contains(w.0.to_str().unwrap()));
    w.run(&["docs", "walk/trails/Walk.jots", "-o", "direct"], true);
    let direct: Value = serde_json::from_str(&w.read("direct/api.json")).unwrap();
    assert_eq!(direct["files"][0]["symbols"][0]["exported"], true);
    assert_eq!(direct["files"].as_array().unwrap().len(), 1);
    w.run(
        &["build", "walk/trails/Walk.jots", "--target", "preview"],
        false,
    );
}

#[test]
fn docs_keep_examples_inert_and_leave_good_outputs_alone_on_type_errors() {
    let w = Work::new();
    w.write("jotkit.json", r#"{"edition":"0.6","profile":"local"}"#);
    w.write(
        "main.jot",
        r#"%% Scoring
>> script:
  import { twice } from "./math.jots"
  state player = "hidden-initializer"
  derive total = twice(3)
<<
>> document:
  > text: &total <
<<"#,
    );
    w.write(
        "math.jots",
        r#"import { bonus } from "./bonus.jots"
%% Double the score. [run](command:bad)
%% @param n Points before the bonus.
%% @returns New score.
%% @example </script><img src=x onerror=bad()>
export fn twice(n: Int) -> Int { bonus(n) + n }"#,
    );
    w.write("bonus.jots", "export fn bonus(n: Int) -> Int { n }");
    w.run(&["docs"], true);
    let html = w.read("build/docs/index.html");
    assert!(html.contains(r##"href="#file-math.jots--twice""##));
    assert!(html.contains(r#"id="file-math.jots--twice""#));
    assert!(html.contains("Points before the bonus."));
    assert!(html.contains("New score."));
    assert!(html.contains("&lt;/script&gt;&lt;img"));
    assert!(!html.contains("<img src=x"));
    let md = w.read("build/docs/API.md");
    assert!(!md.contains("](command:"));
    let json = w.read("build/docs/api.json");
    let api: Value = serde_json::from_str(&json).unwrap();
    assert_eq!(api["files"].as_array().unwrap().len(), 3);
    for text in [&json, &md, &html] {
        assert!(!text.contains("hidden-initializer"));
        assert!(!text.contains("bonus(n) + n"));
        assert!(!text.contains(w.0.to_str().unwrap()));
    }
    w.run(&["docs"], true);
    assert_eq!(w.read("build/docs/index.html"), html);
    w.write("bonus.jots", "export fn bonus(n: Int) -> Int { false }");
    w.run(&["docs"], false);
    assert_eq!(w.read("build/docs/index.html"), html);
    assert_eq!(w.read("build/docs/api.json"), json);
}

#[test]
fn docs_have_their_own_output_and_never_replace_an_app_or_unowned_files() {
    let w = Work::new();
    w.run(&["init", "app", "--example", "pairs"], true);
    w.run(&["docs", "app", "-o", "ref"], true);
    assert!(w
        .read("ref/API.md")
        .contains("@choose($tile.id, $tile.points)"));
    w.run(&["build", "app", "-o", "ref"], false);
    w.run(&["build", "app", "-o", "preview"], true);
    let before = w.read("preview/index.html");
    w.run(&["docs", "app", "-o", "preview"], false);
    assert_eq!(w.read("preview/index.html"), before);
    w.run(&["docs", "app", "-o", "app"], false);
    w.run(&["docs", "app", "--data", "missing.json"], false);
    w.run(&["docs", "app", "--target", "web"], false);
    assert!(!w.0.join("app/api.json").exists());
    #[cfg(unix)]
    {
        fs::rename(w.0.join("ref/index.html"), w.0.join("ref/old.html")).unwrap();
        std::os::unix::fs::symlink(w.0.join("preview/index.html"), w.0.join("ref/index.html"))
            .unwrap();
        w.run(&["docs", "app", "-o", "ref"], false);
        assert_eq!(w.read("preview/index.html"), before);
    }
}

#[test]
fn prerender_is_for_compiled_local_screens_only() {
    let w = Work::new();
    w.run(&["init", "app"], true);
    for flags in [
        &["--target", "preview"][..],
        &["--target", "native"],
        &["--persist"],
        &["--shell", "host.html"],
    ] {
        let mut args = vec!["build", "app", "--prerender"];
        args.extend(flags);
        let out = w.run(&args, false);
        assert!(String::from_utf8_lossy(&out.stderr).contains("--prerender"));
    }
    assert!(!w.0.join("app/build").exists());
}

#[test]
fn preview_matrix_is_opt_in_and_never_changes_the_shipping_page() {
    let w = Work::new();
    w.run(&["init", "app", "--example", "market"], true);
    for flags in [
        &["--target", "wasm"][..],
        &["--target", "rust"],
        &["--persist"],
        &["--shell", "host.html"],
    ] {
        let mut args = vec!["build", "app", "--previews"];
        args.extend(flags);
        let out = w.run(&args, false);
        assert!(String::from_utf8_lossy(&out.stderr).contains("--previews"));
    }
    let mut args = vec!["build", "app", "--target", "preview", "-o", "out"];
    w.run(&args, true);
    let index = w.read("out/index.html");
    assert!(!w.0.join("out/previews.html").exists());
    args.extend(["--previews", "--report"]);
    w.run(&args, true);
    assert_eq!(w.read("out/index.html"), index);
    let preview = w.read("out/previews.html");
    assert_eq!(preview.matches("sandbox=\"allow-scripts\"").count(), 2);
    assert!(!preview.contains("allow-same-origin"));
    let encoded = preview
        .split_once("const source = ")
        .unwrap()
        .1
        .lines()
        .next()
        .unwrap();
    assert!(!encoded.contains('<'));
    assert_eq!(serde_json::from_str::<String>(encoded).unwrap(), index);
    let report: Value = serde_json::from_str(&w.read("out/bundle.json")).unwrap();
    assert_eq!(report["pageBytes"], index.len());
    assert_eq!(report["files"][1]["role"], "development");
    assert_eq!(report["files"][1]["bytes"], preview.len());
}

#[test]
fn standalone_preview_and_source_crate_need_no_toolchain() {
    let w = Work::new();
    for example in [
        "counter",
        "profile",
        "players",
        "pairs",
        "registration",
        "market",
        "launch",
        "accordion",
        "breadcrumbs",
        "carousel",
        "dialog",
        "disclosure",
        "drag",
        "drawer",
        "pagination",
        "popover",
        "tabs",
        "toast",
        "tooltip",
    ] {
        w.run(&["init", example, "--example", example], true);
        let file = format!("{example}/main.jot");
        let fresh = w.read(&file);
        assert!(
            !fresh.lines().any(|line| {
                let marker = line.trim_start();
                marker.starts_with("~ ") || marker.starts_with("~<")
            }),
            "{example}"
        );
        if example == "launch" {
            assert!(fresh.contains("~> if (") && fresh.contains("<~"));
        }
        let dir = format!("out-{example}");
        w.run(&["check", &file], true);
        w.run(&["build", &file, "-t", "preview", "-o", &dir], true);
        let html = w.read(&format!("{dir}/index.html"));
        assert!(html.contains("AGFzbQ") && !html.contains("<script src="));
        w.run(&["build", &file, "-t", "rust", "-o", &dir], true);
        assert!(w
            .read(&format!("{dir}/screen.rs"))
            .contains("impl Model for Screen"));
        assert!(w
            .read(&format!("{dir}/runtime/src/lib.rs"))
            .contains("pub trait Model"));
        w.run(&["init", example, "--example", example], false);
    }
    w.run(
        &[
            "build",
            "pairs/main.jot",
            "-o",
            "out-counter",
            "-t",
            "preview",
        ],
        false,
    );
    w.run(
        &[
            "build",
            "players/main.jot",
            "-o",
            "profile",
            "-t",
            "preview",
        ],
        false,
    );
    w.run(&["build", "players/main.jot", "-t", "web"], false);
}

#[test]
fn help_and_project_instructions_work_with_spaces_and_apostrophes() {
    let w = Work::new();
    for cmd in ["init", "check", "build", "dev", "serve"] {
        let help = w.run(&[cmd, "untouched", "--help"], true);
        assert!(String::from_utf8_lossy(&help.stdout).contains("Jot 0.6 preview"));
    }
    assert!(!w.0.join("untouched").exists());
    let name = "Jacob's First App";
    let made = w.run(&["init", name], true);
    assert!(String::from_utf8_lossy(&made.stdout).contains(r" dev 'Jacob'\''s First App'"));
    let src = w.read("Jacob's First App/main.jot");
    let again = w.run(&["init", name, "--template", "blank"], false);
    assert!(String::from_utf8_lossy(&again.stderr).contains("already exists"));
    assert_eq!(w.read("Jacob's First App/main.jot"), src);
    w.run(&["check", name], true);
    w.run(&["build", name], true);
}

#[test]
fn jd_settings_and_json_agree_and_nested_projects_stay_private() {
    let w = Work::new();
    let jd = ">> jotkit [edition: \"0.6\" profile: document strict: true]\n  # style\n    # tokens [colors: require]\n";
    let json = r#"{"edition":"0.6","profile":"document","strict":true,"style":{"tokens":{"colors":"require"}}}"#;
    w.write("jotkit.jd", jd);
    fs::create_dir(w.0.join("theme")).unwrap();
    w.write(
        "page.jot",
        ">> style [from=\"./theme/base.joss\"]\n>> document:\n> text [class=\"base\"]: Hi <\n<<",
    );
    w.write("theme/base.joss", ".base [color=accent]");
    w.run(&["build", "page.jot"], true);
    let first = w.read("build/page/index.html");
    w.write("theme/base.joss", ".base [color=\"#175395\"]");
    w.run(&["check", "page.jot"], false);
    w.run(&["check", "theme/base.joss"], false);
    w.write("theme/base.joss", ".base [color=accent]");
    w.write("theme/jotkit.jd", jd);
    w.run(&["check", "page.jot"], false);
    fs::remove_file(w.0.join("theme/jotkit.jd")).unwrap();
    w.write("jotkit.json", json);
    let conflict = w.run(&["check", "page.jot"], false);
    assert!(String::from_utf8_lossy(&conflict.stderr).contains("both jotkit.jd and jotkit.json"));
    fs::remove_file(w.0.join("jotkit.jd")).unwrap();
    w.run(&["check", "jotkit.json"], true);
    w.run(&["build", "page.jot"], true);
    assert_eq!(first, w.read("build/page/index.html"));
    w.write(
        "jotkit.json",
        r#"{"edition":"0.6","profile":"local","pr\u006ffile":"document"}"#,
    );
    w.run(&["check", "page.jot"], false);
}

#[test]
fn jd_data_resolves_relative_imports_but_manifests_are_self_contained() {
    let w = Work::new();
    w.write(
        "jotkit.jd",
        ">> jotkit [edition: \"0.6\" profile: template]",
    );
    w.write("page.jot", ">> document:\n> text: &name <\n<<");
    w.write("values.jd", ">> labels\n  name: Green Lake");
    let imported = ">> import [texts: \"./values.jd\"]\n>> settings\n  name: &texts.name";
    w.write("input.jd", imported);
    w.run(&["check", "input.jd"], true);
    w.run(&["build", "page.jot", "--data", "input.jd"], true);
    assert!(w.read("build/page/index.html").contains("Green Lake"));
    w.write("input.jd", ">> values\n  code: 007");
    w.run(&["check", "input.jd"], false);
    for invalid in [
        imported,
        ">> jotkit [edition: 0.6]",
        ">> jotkit [edition: \"0.6\" edition: \"0.5\"]",
    ] {
        w.write("jotkit.jd", invalid);
        w.run(&["check", "page.jot"], false);
    }
}

#[test]
fn shared_component_starter_is_complete() {
    let w = Work::new();
    w.run(&["init", "walks", "--example", "trails"], true);
    w.run(&["check", "walks/main.jot"], true);
    w.run(&["check", "walks/trails/guide.joss"], true);
    w.run(&["check", "walks/trails/Walk.jots"], true);
    w.run(&["check", "walks/jotkit.jd"], true);
    assert!(!w.0.join("walks/jotkit.json").exists());
    assert!(w.read("walks/trails/TrailCard.jot").contains("<~"));
    let preview = w.run(&["build", "walks"], false);
    let issue = String::from_utf8_lossy(&preview.stderr);
    assert!(issue.contains("preview-import") && issue.contains("--target web"));
    assert!(!issue.contains("missing-module"));
    w.run(
        &["build", "walks/main.jot", "-t", "rust", "-o", "walks/build"],
        true,
    );
    let code = w.read("walks/build/screen.rs");
    assert!(code.contains("accent") && code.contains("muted"));
    fs::rename(
        w.0.join("walks/trails/Walk.jots"),
        w.0.join("walks/trails/Gone.jots"),
    )
    .unwrap();
    let missing = w.run(&["build", "walks"], false);
    assert!(String::from_utf8_lossy(&missing.stderr).contains("missing-module"));
    fs::rename(
        w.0.join("walks/trails/Gone.jots"),
        w.0.join("walks/trails/Walk.jots"),
    )
    .unwrap();
    w.write("walks/trails/guide.joss", ".caption [color=bad]");
    w.run(&["check", "walks/main.jot"], false);
}

#[test]
fn named_styles_are_checked_and_rendered_offline_without_code_injection() {
    let w = Work::new();
    let template = r#">> style [from="./trail.jotstyle"]
>> document:
  > flex [dir=col pad=sm]:
    > text [class="score" fontSize^tablet=20px]: Home <
    > text [class="score" fontSize^tablet=20px]: Away <
  < flex
<< document
"#;
    w.write("jotkit.json", r#"{"edition":"0.6","profile":"document","style":{"tokens":{"colors":"require","spacing":"warn"}}}"#);
    w.write("page.jot", template);
    w.write(
        "trail.jotstyle",
        ".score [color=accent gap=6px radius=md bg=surface fontWeight=bold fontSize^640px=xl]",
    );
    let result = w.run(&["build", "page.jot"], true);
    let output = String::from_utf8_lossy(&result.stderr);
    assert!(
        output.contains("trail.jotstyle") && output.contains("style-token"),
        "{output}"
    );
    let page = w.read("build/page/index.html");
    assert!(page.contains("color:var(--jot-color-accent);"));
    assert!(page.contains("background:var(--jot-color-surface);"));
    assert!(page.contains("font-weight:700;"));
    assert!(page.contains("@media(min-width:640px)"));
    assert_eq!(page.matches("font-size:1.25rem;").count(), 1);
    assert_eq!(page.matches("data-jot-style=\"1\">").count(), 2);
    assert!(!page.contains("<script"));
    w.write("trail.jotstyle", ".score [color=\"#175395\"]");
    w.run(&["check", "page.jot"], false);
    w.write("jotkit.json", r#"{"edition":"0.6","profile":"local"}"#);
    w.run(
        &["build", "page.jot", "-t", "preview", "-o", "single"],
        true,
    );
    w.run(&["build", "page.jot", "-t", "rust", "-o", "native"], true);
    w.write("trail.jotstyle", ".score [color=\"</style><script>\"]");
    w.run(&["check", "page.jot"], false);
    w.write(
        "jotkit.json",
        r#"{"edition":"0.6","profile":"local","style":{"tokens":{"colors":"unknown"}}}"#,
    );
    let error = w.run(&["check", "page.jot"], false);
    assert!(String::from_utf8_lossy(&error.stderr).contains("style.tokens.colors"));
    assert_eq!(w.read("build/page/index.html"), page);
}

#[test]
fn template_data_is_escaped_and_measured_without_a_browser() {
    let w = Work::new();
    w.write(
        "jotkit.json",
        r#"{"edition":"0.6","profile":"template","strict":true}"#,
    );
    w.write("page.jot",">> props:\n  title: String\n  mark: String\n<< props\n>> document:\n  > heading.1: &title <\n  > text: &mark.length · &mark.byteLength · &mark.codePoints · &mark.utf16Length <\n<< document\n");
    w.write(
        "data.json",
        &json!({"title":"A <script> & B", "mark":"👩‍💻"}).to_string(),
    );
    w.run(&["check", "page.jot"], true);
    w.run(&["build", "page.jot", "--data", "data.json"], true);
    let page = w.read("build/page/index.html");
    assert!(page.contains("A &lt;script&gt; &amp; B"));
    assert!(page.contains("1 · 11 · 3 · 5"), "{page}");
    assert!(!page.contains("<script"));
    w.run(
        &[
            "build",
            "page.jot",
            "--data",
            "data.json",
            "-t",
            "auto",
            "--report",
            "-o",
            "auto",
        ],
        true,
    );
    assert_eq!(page, w.read("auto/index.html"));
    let report: Value = serde_json::from_str(&w.read("auto/bundle.json")).unwrap();
    assert_eq!(report["selection"]["mode"], "html");
    assert_eq!(report["selection"]["embeddedWasmBytes"], 0);
    w.write("data.json", r#"{"title":false,"mark":7}"#);
    w.run(&["build", "page.jot", "--data", "data.json"], false);
    assert_eq!(w.read("build/page/index.html"), page);
}

#[test]
fn template_progress_is_labeled_and_checks_its_range() {
    let w = Work::new();
    w.write(
        "jotkit.json",
        r#"{"edition":"0.6","profile":"template","strict":true}"#,
    );
    w.write("bar.jot",">> props:\n  done: Int\n<< props\n>> document:\n  !> progress [value=&done max=4 aria.label=\"Tests & review\"]\n<< document\n");
    w.write("data.json", r#"{"done":3}"#);
    w.run(&["build", "bar.jot", "--data", "data.json"], true);
    let html = w.read("build/bar/index.html");
    assert!(html.contains(r#"aria-label="Tests &amp; review" value="3" max="4"></progress>"#));
    w.write("data.json", r#"{"done":5}"#);
    w.run(&["build", "bar.jot", "--data", "data.json"], false);
    assert_eq!(w.read("build/bar/index.html"), html);
}

#[test]
fn modules_are_resolved_relative_to_the_importer_in_one_project() {
    let w = Work::new();
    w.run(&["init", "app"], true);
    w.write("app/main.jot",">> script [type=jot]:\n  import { number } from \"./lib/value.jots\"\n<< script\n>> document:\n  > text: &number <\n<< document\n");
    fs::create_dir(w.0.join("app/lib")).unwrap();
    w.run(&["check", "app/main.jot"], false);
    w.write("app/lib/value.jots", "export let number = 42\n");
    w.run(&["check", "app/main.jot"], true);
    w.run(&["build", "app/main.jot", "--target", "rust"], true);
    w.write(
        "app/lib/jotkit.json",
        r#"{"edition":"0.6","profile":"local"}"#,
    );
    w.run(&["check", "app/main.jot"], false);
    let other = w
        .read("app/main.jot")
        .replace("./lib/value.jots", "../other.jots");
    w.write("app/main.jot", &other);
    w.write("other.jots", "export let number = 42\n");
    w.run(&["check", "app/main.jot"], false);
    w.write("app/jotkit.json", r#"{"edition":"0.5","profile":"local"}"#);
    w.run(&["check", "app/main.jot"], false);
}

#[cfg(unix)]
#[test]
fn reject_source_and_output_symlinks() {
    let w = Work::new();
    w.run(&["init", "app"], true);
    std::os::unix::fs::symlink("app/main.jot", w.0.join("alias.jot")).unwrap();
    w.run(&["check", "alias.jot"], false);
    w.run(&["build", "app/main.jot", "-t", "rust"], true);
    w.write("keep", "unchanged");
    std::os::unix::fs::symlink("../../keep", w.0.join("build/main/index.html")).unwrap();
    w.run(&["build", "app/main.jot", "-t", "preview"], false);
    assert_eq!(w.read("keep"), "unchanged");
}

#[test]
fn all_local_examples_and_the_website_pass_offline_checks() {
    let w = Work::new();
    let kit = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    for file in fs::read_dir(kit.join("examples")).unwrap() {
        let path = file.unwrap().path();
        if path.extension().is_some_and(|s| s == "jot") {
            w.run(&["check", path.to_str().unwrap()], true);
        }
    }
    for site in ["site/index.jot", "site/components.jot"] {
        if !kit.join(site).exists() {
            continue;
        }
        w.run(&["check", kit.join(site).to_str().unwrap()], true);
    }
}

struct Server(Child, u16);
impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}
impl Server {
    fn start(w: &Work, args: &[&str]) -> Self {
        let mut server = Self(
            w.command(args)
                .args(["--port", "0"])
                .stdout(Stdio::piped())
                .spawn()
                .unwrap(),
            0,
        );
        let mut line = String::new();
        BufReader::new(server.0.stdout.take().unwrap())
            .read_line(&mut line)
            .unwrap();
        server.1 = line
            .split("127.0.0.1:")
            .nth(1)
            .expect("expected a loopback URL")
            .split('/')
            .next()
            .unwrap()
            .parse()
            .unwrap();
        server
    }
    fn get(&self, path: &str, local: bool, status: u16) -> String {
        let mut conn = TcpStream::connect(("127.0.0.1", self.1)).unwrap();
        conn.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
        let host = if local {
            format!("127.0.0.1:{}", self.1)
        } else {
            String::from("other.invalid")
        };
        write!(
            conn,
            "GET {path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n"
        )
        .unwrap();
        let mut response = String::new();
        conn.read_to_string(&mut response).unwrap();
        assert!(
            response.starts_with(&format!("HTTP/1.1 {status} ")),
            "{}",
            response.lines().next().unwrap_or("?")
        );
        response.split_once("\r\n\r\n").unwrap().1.to_string()
    }
    fn wait(&self, after: u64) -> Value {
        let deadline = Instant::now() + Duration::from_secs(6);
        loop {
            let status: Value = serde_json::from_str(&self.get("/_jot/status", true, 200)).unwrap();
            if status["revision"].as_u64().unwrap() > after {
                return status;
            }
            assert!(Instant::now() < deadline, "no revision after {after}");
            sleep(Duration::from_millis(75));
        }
    }
}

#[test]
fn loopback_dev_keeps_last_success_and_reloads_repaired_files() {
    let w = Work::new();
    w.run(&["init", "demo", "--example", "counter"], true);
    let source = w.read("demo/main.jot");
    let server = Server::start(&w, &["dev", "demo/main.jot"]);
    let first = server.get("/", true, 200);
    assert!(first.contains("AGFzbQ") && first.contains("_jot/status"));
    assert!(first.contains("jot.dev.session"));
    server.get("/_jot/update", false, 403);
    let update = server.get("/_jot/update", true, 200);
    let pending: Value = serde_json::from_str(&update).unwrap();
    assert_eq!(pending["page"], 1);
    assert!(pending["boot"].is_string());
    assert!(pending["model"]["program"]["stateTypes"].is_object());
    assert!(pending["model"]["wasm"].is_null());
    assert!(!update.contains(w.0.to_str().unwrap()));
    server.get("/", false, 403);
    server.get("/main.jot", true, 404);
    server.get("/Cargo.toml", true, 404);
    w.write("demo/main.jot", &source.replace("@add(", "@bad("));
    let issue = server.wait(1);
    assert!(issue["error"].as_str().unwrap().contains("bad"));
    assert_eq!(server.get("/", true, 200), first);
    assert_eq!(server.get("/_jot/update", true, 200), update);
    w.write("demo/main.jot", &source.replace("Double is", "Twice is"));
    let recovered = server.wait(issue["revision"].as_u64().unwrap());
    assert!(recovered["error"].is_null());
    assert!(server.get("/", true, 200).contains("Twice is"));
    let latest: Value = serde_json::from_str(&server.get("/_jot/update", true, 200)).unwrap();
    assert_eq!(latest["page"], recovered["page"]);
    assert_eq!(latest["boot"], pending["boot"]);
    assert_eq!(latest["model"]["id"], pending["model"]["id"]);
    assert!(latest["model"]["program"].to_string().contains("Twice is"));
    w.write("demo/jotkit.jd", ">> jotkit\n  edition:");
    let error = server.wait(recovered["revision"].as_u64().unwrap());
    assert!(error["error"].is_string());
    w.write(
        "demo/jotkit.jd",
        ">> jotkit [edition: \"0.6\" profile: local]",
    );
    assert!(server.wait(error["revision"].as_u64().unwrap())["error"].is_null());
}

#[test]
fn loopback_serve_shares_one_explicit_html_file() {
    let w = Work::new();
    w.write("index.html", "<!doctype html><title>Test</title>");
    let server = Server::start(&w, &["serve", "index.html"]);
    assert_eq!(server.get("/", true, 200), w.read("index.html"));
    assert_eq!(server.get("/index.html", true, 200), w.read("index.html"));
    server.get("/_jot/status", true, 404);
    server.get("/_jot/update", true, 404);
    server.get("/secret", true, 404);
}

#[test]
fn loopback_server_renders_changes_without_disclosing_private_data() {
    let w = Work::new();
    w.write("jotkit.json", r#"{"edition":"0.6","profile":"template"}"#);
    w.write("page.jot",">> props:\n  title: String\n<< props\n>> document:\n  > heading.1: &title <\n<< document\n");
    w.write("data.json", r#"{"title":"Morning","private":"hidden"}"#);
    let server = Server::start(&w, &["serve", "page.jot", "--data", "data.json"]);
    assert!(server.get("/", true, 200).contains("Morning"));
    let ir: Value = serde_json::from_str(&server.get("/document.json", true, 200)).unwrap();
    assert_eq!(ir["children"][0]["content"][0], "Morning");
    assert!(!ir.to_string().contains("hidden"));
    w.write("data.json", r#"{"title":"Evening <script>"}"#);
    assert!(server
        .get("/", true, 200)
        .contains("Evening &lt;script&gt;"));
    w.write("data.json", r#"{"title":123}"#);
    assert!(!server.get("/", true, 503).contains("page.jot"));
    w.write("data.json", r#"{"title":"Recovered"}"#);
    assert!(server.get("/", true, 200).contains("Recovered"));
    server.get("/data.json", true, 404);
    server.get("/document.json", false, 403);
}

#[test]
fn compiled_resources_use_only_the_project_service_contract_without_node() {
    let w = Work::new();
    fs::create_dir(w.0.join("ui")).unwrap();
    w.write(
        "jotkit.json",
        include_str!("../../tests/resources/jotkit.json"),
    );
    w.write("api.json", include_str!("../../tests/resources/api.json"));
    w.write(
        "ui/feed.jot",
        include_str!("../../tests/resources/feed.jot"),
    );
    w.write(
        "ui/feed.jots",
        include_str!("../../tests/resources/feed.jots"),
    );
    w.run(&["check", "ui/feed.jot"], true);
    w.run(&["build", "ui/feed.jot", "-t", "rust", "-o", "out"], true);
    let program = w.read("out/screen.rs");
    assert!(program.contains("app/api.getCurrentUser"));
    assert!(program.contains("fn render_with"));
    assert!(!program.contains("app/api.updateUser"));
    w.write(
        "ui/edit.jot",
        include_str!("../../tests/resources/edit.jot"),
    );
    w.run(&["check", "ui/edit.jot"], true);
    w.run(&["build", "ui/edit.jot", "-t", "rust", "-o", "edit"], true);
    let editor = w.read("edit/screen.rs");
    assert!(editor.contains("app/api.updateUser"));
    assert!(editor.contains("fn resume("));
    assert!(w
        .read("edit/runtime/src/mutations.rs")
        .contains("struct Mutation"));
    assert!(w
        .read("out/runtime/src/loads.rs")
        .contains("struct Boundary"));
    let wrong = w
        .read("ui/feed.jots")
        .replace("api.getCurrentUser()", "api.updateUser()");
    w.write("ui/feed.jots", &wrong);
    let error = w.run(&["check", "ui/feed.jot"], false);
    assert!(String::from_utf8_lossy(&error.stderr).contains("only call a read"));
    let broken = w.read("jotkit.json").replace("./api.json", "../api.json");
    w.write("jotkit.json", &broken);
    let error = w.run(&["check", "ui/feed.jot"], false);
    assert!(String::from_utf8_lossy(&error.stderr).contains("inside the project"));
}

#[test]
fn directory_workflow_builds_with_an_empty_path_and_scopes_preview_saves() {
    let w = Work::new();
    w.run(&["init", "Flight Plan", "--example", "launch"], true);
    w.run(&["init", "Other", "--example", "launch"], true);
    w.run(&["check", "Flight Plan"], true);
    w.run(&["build", "Flight Plan", "--persist"], true);
    let key = |html: &str| -> String {
        html.split_once("storageKey:\"")
            .unwrap()
            .1
            .split('"')
            .next()
            .unwrap()
            .into()
    };
    let app = w.read("Flight Plan/build/preview/index.html");
    let original = key(&app);
    assert!(!app.contains("jot.dev.session") && !app.contains("/_jot/update"));
    assert!(original.starts_with("jotkit:preview:"));
    assert!(app.contains("stateTypes") && !app.contains("<script src="));
    assert!(!app.contains(w.0.to_str().unwrap()));
    let model = w.read("Flight Plan/main.jot");
    w.write(
        "Flight Plan/main.jot",
        &model.replace("Tide launch", "Flight plan"),
    );
    for args in [&["check"][..], &["build", "--persist"]] {
        assert!(w
            .command(args)
            .current_dir(w.0.join("Flight Plan"))
            .status()
            .unwrap()
            .success());
    }
    let built = w.read("Flight Plan/build/preview/index.html");
    assert!(built.contains("Flight plan"));
    assert_eq!(key(&built), original);
    w.run(&["build", "Other", "--persist"], true);
    assert_ne!(key(&w.read("Other/build/preview/index.html")), original);
    w.run(&["build", "Flight Plan"], true);
    assert_eq!(key(&w.read("Flight Plan/build/preview/index.html")), "");
    let bad = w.run(
        &["build", "Flight Plan", "--persist", "-t", "native"],
        false,
    );
    assert!(String::from_utf8_lossy(&bad.stderr).contains("--persist"));
    w.run(&["check"], false);
    w.run(&["init"], false);
    w.write(
        "Other/jotkit.jd",
        r#">> jotkit [edition: "0.6" profile: local appId: "<script>"]"#,
    );
    w.run(&["build", "Other", "--persist"], false);
}

#[test]
fn loopback_preview_accepts_the_project_directory_and_persists_only_when_requested() {
    let w = Work::new();
    w.run(&["init", "app"], true);
    let session = Server::start(&w, &["dev", "app", "--persist"]);
    let html = session.get("/", true, 200);
    assert!(html.contains("storageKey:\"jotkit:preview:"));
    assert!(html.contains("stateTypes"));
    session.get("/jotkit.json", true, 404);
    session.get("/jotkit.jd", true, 404);
    let other = Server::start(&w, &["dev", "app"]);
    assert!(other.get("/", true, 200).contains("storageKey:\"\""));
}

#[test]
fn automatic_loading_is_opt_in_and_an_authored_fallback_wins() {
    let w = Work::new();
    w.write("jotkit.jd", ">> jotkit [edition: \"0.6\" profile: local]");
    w.write(
        "main.jot",
        ">> document:\n  ~> boundary:\n    > heading.2: Title <\n  <~\n<<",
    );
    w.run(&["build", "main.jot", "-t", "rust", "-o", "normal"], true);
    let args = [
        "build",
        "main.jot",
        "--skeletons",
        "-t",
        "rust",
        "-o",
        "auto",
    ];
    w.run(&args, true);
    assert!(!w.read("normal/screen.rs").contains("\"skeleton\""));
    assert!(w.read("auto/screen.rs").contains("\"skeleton\""));
    w.write(
        "main.jot",
        &w.read("main.jot")
            .replace("  <~", "  ~> loading:\n    > text: My fallback <\n  <~"),
    );
    w.run(&args, true);
    let custom = w.read("auto/screen.rs");
    assert!(!custom.contains("\"skeleton\""));
    assert!(custom.contains("My fallback"));
    for target in ["preview", "html", "auto", "ir"] {
        let result = w.run(&["build", "main.jot", "-t", target, "--skeletons"], false);
        assert!(String::from_utf8_lossy(&result.stderr).contains("--skeletons"));
    }
    w.write(
        "jotkit.jd",
        ">> jotkit [edition: \"0.6\" profile: template]",
    );
    let result = w.run(&args, false);
    assert!(String::from_utf8_lossy(&result.stderr).contains("local"));
}

#[test]
fn discover_and_inspect_a_starter_with_no_external_tools() {
    let w = Work::new();
    let result = w.run(&["init", "--list"], true);
    let names = String::from_utf8(result.stdout).unwrap();
    assert!(names.lines().any(|n| n == "counter"));
    assert!(names.lines().any(|n| n == "pocket"));
    assert_eq!(names.lines().count(), 21);
    let tools = w.run(&["doctor", "--json"], false);
    let info: Value = serde_json::from_slice(&tools.stdout).unwrap();
    assert_eq!(info["preview"], true);
    assert!(info["rustc"].is_null());
    w.run(&["init", "music"], true);
    let inspected = w.run(&["inspect", "music", "--json"], true);
    let report: Value = serde_json::from_slice(&inspected.stdout).unwrap();
    assert_eq!(report["profile"], "local");
    assert!(!report["controls"].as_array().unwrap().is_empty());
    let review = w.run(&["review", "music", "music/main.jot", "--json"], true);
    let same: Value = serde_json::from_slice(&review.stdout).unwrap();
    assert_eq!(same["changes"], json!([]));
    assert_eq!(w.run(&["review", "music"], false).status.code(), Some(2));
}

#[test]
fn formatter_prints_by_default_and_preserves_invalid_or_unselected_files() {
    let w = Work::new();
    let original = ">> document:\n> text: Notes <\n<<\n";
    w.write("main.jot", original);
    w.run(&["fmt", "main.jot", "--write"], false);
    w.write("jotkit.jd", ">> jotkit [edition: \"0.6\" profile: local]");
    let printed = w.run(&["fmt", "main.jot"], true);
    w.run(&["fmt", "main.jot", "--check"], false);
    w.run(&["fmt", "main.jot", "--check", "--write"], false);
    assert_eq!(w.read("main.jot"), original);
    w.run(&["fmt", "main.jot", "--write"], true);
    assert_eq!(
        w.read("main.jot"),
        String::from_utf8(printed.stdout).unwrap()
    );
    w.run(&["fmt", "main.jot", "--check"], true);
    let broken = ">> document:\n> text: Missing closers";
    w.write("main.jot", broken);
    w.run(&["fmt", "main.jot", "--write"], false);
    assert_eq!(w.read("main.jot"), broken);
}

#[cfg(unix)]
#[test]
fn formatter_refuses_to_replace_linked_source() {
    let w = Work::new();
    let original = ">> document:\n> text: Linked <\n<<\n";
    w.write("source.jot", original);
    fs::hard_link(w.0.join("source.jot"), w.0.join("other.jot")).unwrap();
    std::os::unix::fs::symlink("source.jot", w.0.join("alias.jot")).unwrap();
    for path in ["alias.jot", "other.jot"] {
        w.run(&["fmt", path, "--write", "--edition", "0.6"], false);
    }
    assert_eq!(w.read("source.jot"), original);
    assert_eq!(w.read("other.jot"), original);
}

#[test]
fn ux_checks_follow_reads_across_boundaries_and_keep_author_policy_opt_in() {
    let w = Work::new();
    w.write(
        "jotkit.json",
        include_str!("../../tests/resources/jotkit.json"),
    );
    w.write("api.json", include_str!("../../tests/resources/api.json"));
    w.write("feed.jots", include_str!("../../tests/resources/feed.jots"));
    let source = r#">> script:
  import { account } from "./feed.jots"
  import { ApiError } from "app/api"
  derive greeting = "Hello " + account.displayName
<< script
>> document:
  ~> boundary:
    ~> boundary:
      > heading.1: &greeting <
    <~
  ~> loading:
    > text [aria.live=polite]: Loading… <
    > flex [aria.hidden=true data.skeleton="square"]:
    < flex
  ~> catch (issue: ApiError):
    > button [on.press=@resource.retry]: Retry <
  <~
<< document"#;
    let check = |source: &str, expected: &[&str]| {
        w.write("main.jot", source);
        let ordinary = w.run(&["check", "--json"], true);
        assert_eq!(String::from_utf8(ordinary.stdout).unwrap().trim(), "[]");
        let advice = w.run(&["check", "--ux", "--json"], true);
        let strict = w.run(
            &["check", "--ux", "--deny-warnings", "--json"],
            expected.is_empty(),
        );
        assert_eq!(advice.stdout, strict.stdout);
        let rows: Vec<Value> = serde_json::from_slice(&strict.stdout).unwrap();
        assert_eq!(
            rows.iter()
                .map(|d| d["code"].as_str().unwrap())
                .collect::<Vec<_>>(),
            expected
        );
        assert!(rows.iter().all(|d| d["severity"] == "warning"
            && d["hint"].is_string()
            && d["line"].as_u64().unwrap() > 0));
    };
    check(source, &[]);
    check(
        &source.replace("issue: ApiError", "issue: String"),
        &["ux-resource-catch"],
    );
    check(
        &source.replace("[aria.live=polite]", ""),
        &["ux-loading-status"],
    );
    check(&source.replace("square", "sqaure"), &["ux-skeleton-hint"]);
    check(
        &source.replace("aria.hidden=true ", ""),
        &["ux-skeleton-hidden"],
    );
    check(&source.replace("    > button [on.press=@resource.retry]: Retry <",
        "    > flex [aria.hidden=true]:\n      > button [on.press=@resource.retry]: Retry <\n    < flex"), &["ux-hidden-control"]);
    check(
        &source.replace("Loading…", "&account.user.name"),
        &["ux-resource-boundary"],
    );
    check(
        &source
            .replace(
                "      > heading.1: &greeting <",
                "      > heading.1: &greeting <\n      > text: &account.user.id <",
            )
            .replace("issue: ApiError", "issue: String"),
        &["ux-resource-catch"],
    );
    let text = w.run(&["check", "--ux", "--deny-warnings"], false);
    let err = String::from_utf8(text.stderr).unwrap();
    assert!(
        err.contains("ux-resource-catch") && err.contains("ApiError") && !err.contains("Checked")
    );
}

#[test]
fn hidden_controls_in_templates_get_advice_only_after_a_successful_check() {
    let w = Work::new();
    w.write(
        "jotkit.jd",
        ">> jotkit\n  edition: \"0.6\"\n  profile: template\n",
    );
    let source=">> document:\n  > flex [aria.hidden=true]:\n    > button [on.press=@cancel]: Cancel <\n  < flex\n<< document";
    w.write("main.jot", source);
    let report = w.run(&["check", "--ux", "--json"], true);
    let rows: Vec<Value> = serde_json::from_slice(&report.stdout).unwrap();
    assert!(rows.iter().any(|d| d["code"] == "ux-hidden-control"));
    assert!(rows.iter().any(|d| d["code"] == "unknown-action"));
    w.write("main.jot", &source.replace("on.press=@cancel", "on.press="));
    let invalid = w.run(&["check", "--ux", "--json"], false);
    let rows: Vec<Value> = serde_json::from_slice(&invalid.stdout).unwrap();
    assert!(rows.iter().any(|d| d["severity"] == "error"));
    assert!(!rows
        .iter()
        .any(|d| d["code"].as_str().unwrap().starts_with("ux-")));
}

#[test]
fn test_validates_every_case_before_building_and_never_executes_jd() {
    let w = Work::new();
    w.run(&["init", "fresh", "--example", "counter"], true);
    assert!(w
        .read("fresh/tests/counter.test.jd")
        .contains("op: restore"));
    w.run(&["check", "fresh/tests/counter.test.jd"], true);
    w.write(
        "fresh/tests/second.test.jd",
        ">> invalid\n  > steps\n    # [op: press text: Save]\n",
    );
    let fail = w.run(&["test", "fresh", "--offline"], false);
    assert!(String::from_utf8(fail.stderr)
        .unwrap()
        .contains("needs an assertion"));
    w.write(
        "fresh/tests/second.test.jd",
        ">> invalid\n  runner: ignored\n  > steps\n    # [op: idle]\n",
    );
    let invalid = w.run(&["test", "fresh"], false);
    assert!(String::from_utf8(invalid.stderr)
        .unwrap()
        .contains("steps array"));
    assert!(!w.0.join("fresh/build").exists());
    assert_eq!(
        w.run(&["test", "--runner", "any"], false).status.code(),
        Some(2)
    );
    assert_eq!(
        w.run(
            &["test", "fresh", "--case", "s.jd", "--runner", "path"],
            false
        )
        .status
        .code(),
        Some(2)
    );
}

#[cfg(unix)]
#[test]
fn standalone_test_program_uses_new_handles_and_does_not_echo_model_values() {
    use std::os::unix::fs::PermissionsExt;
    let w = Work::new();
    let trusted = r#"#!/bin/sh
read -r input || exit 1
echo '{"ok":true,"view":{"jotl":"0.6","children":[{"tag":"button","content":["Go"],"on":{"press":{"event":42}}}]},"revision":7}'
read -r input || exit 1
case "$input" in
  *'"event":42'*'"revision":7'*) ;;
  *) exit 1;;
esac
echo '{"ok":true,"view":{"jotl":"0.6","children":[{"tag":"heading","content":["secret-response"]}]},"revision":8}'
"#;
    let path = w.0.join("runner");
    w.write("runner", trusted);
    fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
    let test=">> demo\n  > steps\n    # [op: press text: Go]\n    # [op: expect tag: heading text: secret-response]\n";
    let args = [
        "test", "--runner", "./runner", "--case", "check.jd", "--json",
    ];
    w.write("check.jd", test);
    let passed = w.run(&args, true);
    assert_eq!(
        serde_json::from_slice::<Value>(&passed.stdout).unwrap()["passed"],
        1
    );
    w.write(
        "check.jd",
        &test.replace("secret-response", "private-expected"),
    );
    let failed = w.run(&args, false);
    let output = String::from_utf8(failed.stdout).unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&output).unwrap()["cases"][0]["failedAt"],
        2
    );
    assert!(!output.contains("secret") && !output.contains("private"));
}

#[path = "commands/scaffold.rs"]
mod scaffold;
