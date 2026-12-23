use super::*;

fn dialogue(w: &Work, args: &[&str], input: &str) -> String {
    let mut child = w
        .command(args)
        .env("HOME", &w.0)
        .env("USERPROFILE", &w.0)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(input.as_bytes())
        .unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout).unwrap()
}

#[test]
fn setup_guides_new_folders_and_can_stop_before_writing() {
    let w = Work::new();
    for input in [
        ":quit\n",
        "draft\n",
        "draft\nName\n:quit\n",
        "draft\nName\n1\nn\n",
        "draft\nName\n1\n",
    ] {
        let text = dialogue(&w, &["init", "-i"], input);
        assert!(text.contains("Nothing was written."));
        assert!(!w.0.join("draft").exists());
    }
    let text = dialogue(
        &w,
        &["init", "--interactive"],
        "games/my-game\n\nwrong\n2\nmaybe\ny\n",
    );
    assert!(text.contains("My Game") && text.contains("components/TaskRow.jot"));
    assert!(text.contains("dev games/my-game --target web"));
    assert!(text.contains("rustup target add wasm32-unknown-unknown"));
    assert!(text.contains("check games/my-game"));
    for path in [
        "styles/app.joss",
        "logic/tasks.jots",
        "main.jot",
        "tests/checklist.test.jd",
        "jotkit.jd",
    ] {
        w.run(&["check", &format!("games/my-game/{path}")], true);
    }
    w.run(&["build", "games/my-game", "--target", "rust"], true);
    w.run(&["docs", "games/my-game"], true);
    assert!(w
        .read("games/my-game/build/docs/API.md")
        .contains("toggled"));
    let text = dialogue(&w, &["init", "another", "-i"], "\n4\npairs\n\n");
    assert!(text.contains("tests/pairs.test.jd"));
    assert!(w.read("another/main.jot").contains("Make ten"));
}

#[test]
fn wizard_can_keep_a_starter_and_choose_a_new_folder_after_conflicts() {
    let w = Work::new();
    fs::create_dir(w.0.join("old")).unwrap();
    w.write("old/components", "keep this file");
    let stop = dialogue(&w, &["init", "-i"], "old\nMy plan\n2\n\n");
    assert!(stop.contains("Choose another folder") && stop.contains("Cancelled"));
    assert_eq!(fs::read_dir(&w.0).unwrap().count(), 1);
    let text = dialogue(
        &w,
        &["init", "-i"],
        "old\nMy plan\n2\nold/components\n~/New plan\ny\n",
    );
    assert!(text.contains("already exists") && text.contains("--target web"));
    assert_eq!(text.matches("Choose a number or name").count(), 1);
    assert_eq!(w.read("old/components"), "keep this file");
    assert_eq!(fs::read_dir(w.0.join("old")).unwrap().count(), 1);
    assert!(!w.0.join("~").exists());
    assert!(w.read("New plan/main.jot").contains("My plan"));
    assert!(w.0.join("New plan/components/TaskRow.jot").is_file());
    w.run(&["check", "New plan"], true);
}

#[test]
fn init_is_the_only_project_creation_command() {
    let w = Work::new();
    for args in [vec!["--help"], vec!["help", "init"], vec!["init", "--help"]] {
        let output = w.run(&args, true);
        let help = String::from_utf8_lossy(&output.stdout);
        assert!(help.contains("jot init ."));
        assert!(!help.contains("jot new"));
    }
    for args in [vec!["new"], vec!["new", "--yes"], vec!["new", "--help"]] {
        let result = w.run(&args, false);
        assert!(String::from_utf8_lossy(&result.stderr).contains("Unknown command"));
    }
    assert_eq!(fs::read_dir(&w.0).unwrap().count(), 0);
    let text = dialogue(&w, &["init", ".", "-i"], "Here\n3\ny\n");
    assert!(text.contains("current folder") && text.contains("tests/screen.test.jd"));
    assert!(w.read("main.jot").contains("Here"));
    assert!(!w.0.join("my-app").exists());
}

#[test]
fn script_name_selects_a_customized_app_and_respects_existing_files() {
    let w = Work::new();
    w.run(&["init", "name", "--name", "My named checklist"], true);
    assert!(w.read("name/main.jot").contains("My named checklist"));
    assert!(w.0.join("name/tests/checklist.test.jd").is_file());
    w.write("main.jot", "already here");
    let rejected = w.run(&["init", ".", "--name", "A", "--template", "app"], false);
    assert!(!String::from_utf8_lossy(&rejected.stdout).contains("Choose another folder"));
    assert_eq!(w.read("main.jot"), "already here");
    assert_eq!(fs::read_dir(&w.0).unwrap().count(), 2);
}

#[test]
fn current_folder_preserves_git_docs_ignore_rules_and_other_tests() {
    let w = Work::new();
    for d in [".git", "tests"] {
        fs::create_dir(w.0.join(d)).unwrap();
    }
    let kept = [
        ".git/HEAD",
        "README.md",
        ".gitignore",
        "tests/notes.txt",
        "design.jot",
    ];
    for path in kept {
        w.write(path, "unrelated original\n");
    }
    let report = w.run(&["init", ".", "--dry-run"], true);
    let text = String::from_utf8_lossy(&report.stdout);
    assert!(text.contains("JOT-START.md") && text.contains("Keep existing .gitignore"));
    assert_eq!(fs::read_dir(&w.0).unwrap().count(), 5);
    let name = "Zoë’s \"To do\" & <friends> 📋";
    w.run(&["init", ".", "--name", name, "--yes"], true);
    for path in kept {
        assert_eq!(w.read(path), "unrelated original\n");
    }
    assert!(w.read("main.jot").contains("Zoë’s \\\"To do\\\""));
    assert!(w.read("JOT-START.md").contains("tests/checklist.test.jd"));
    assert!(w.read("jotkit.jd").contains("strict: true"));
    w.run(&["check", "--ux", "--deny-warnings"], true);
    w.run(&["build"], true);
    let previous = w.read("main.jot");
    let manifest = w.read("jotkit.jd");
    let again = w.run(&["init", ".", "--yes"], true);
    assert!(String::from_utf8_lossy(&again.stdout).contains("No files changed"));
    assert_eq!(w.read("jotkit.jd"), manifest);
    assert_eq!(w.read("README.md"), "unrelated original\n");
    assert_eq!(w.read("main.jot"), previous);
}

#[test]
fn plans_refuse_file_and_directory_conflicts_without_partial_writes() {
    for collision in [
        "main.jot",
        "jotkit.json",
        "jotkit.jd",
        "jot.config.json",
        "jotl.config.jot",
        "styles",
        "components/TaskRow.jot",
        "tests/checklist.test.jd",
    ] {
        let w = Work::new();
        let file = w.0.join("existing").join(collision);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        w.write(&format!("existing/{collision}"), "keep");
        w.run(
            &["init", "existing", "--template", "components", "--yes"],
            false,
        );
        assert_eq!(fs::read_to_string(&file).unwrap(), "keep");
        assert_eq!(fs::read_dir(w.0.join("existing")).unwrap().count(), 1);
    }
}

#[test]
#[cfg(unix)]
fn setup_rejects_links_and_broken_links_even_in_preexisting_subfolders() {
    use std::os::unix::fs::symlink;
    let w = Work::new();
    fs::create_dir(w.0.join("private")).unwrap();
    symlink("private", w.0.join("linked")).unwrap();
    w.run(&["init", "linked", "-y"], false);
    for (name, path, target) in [
        ("a", "logic", "../private"),
        ("b", "tests", "../private"),
        ("c", "main.jot", "../missing"),
        ("d", "jotkit.json", "../missing"),
    ] {
        let p = w.0.join(name);
        fs::create_dir(&p).unwrap();
        symlink(target, p.join(path)).unwrap();
        w.run(&["init", name, "--template", "components"], false);
        assert_eq!(fs::read_dir(&p).unwrap().count(), 1);
    }
    assert_eq!(fs::read_dir(w.0.join("private")).unwrap().count(), 0);
    assert!(!w.0.join("missing").exists());
}

#[test]
fn setup_flags_are_scriptable_and_unambiguous() {
    let w = Work::new();
    for args in [
        vec!["init", "x", "--interactive", "--yes"],
        vec!["init", "x", "--template", "unknown"],
        vec!["init", "x", "--template", "app", "--example", "pairs"],
        vec!["init", "x", "--name", "\n"],
        vec!["init", "x", "--name"],
        vec!["init", "x", "--name", "bad\nname"],
        vec!["init", "x", "--force"],
    ] {
        w.run(&args, false);
    }
    w.run(&["init", "x", "--dry-run", "--template", "blank"], true);
    assert_eq!(fs::read_dir(&w.0).unwrap().count(), 0);
    fs::create_dir(w.0.join("x")).unwrap();
    w.run(
        &[
            "init",
            "x",
            "--template",
            "blank",
            "--name",
            "My \"Screen\"",
        ],
        true,
    );
    w.run(&["check", "x"], true);
    w.run(&["check", "x/tests/screen.test.jd"], true);
    assert!(w.read("x/main.jot").contains("My \\\"Screen\\\""));
    w.run(&["init", "--yes"], true);
    w.run(&["build", "my-app"], true);
    assert!(w.read("my-app/main.jot").contains("My App"));
    assert_ne!(w.read("my-app/jotkit.jd"), w.read("x/jotkit.jd"));
}

#[test]
fn pocket_supplies_native_navigation_only_in_new_manifests() {
    let w = Work::new();
    for folder in ["one", "two"] {
        w.run(&["init", folder, "--example", "pocket"], true);
    }
    let first = w.read("one/jotkit.jd");
    assert!(first.contains("appId: \"app-"));
    assert_ne!(first, w.read("two/jotkit.jd"));
    w.run(&["init", "one"], true);
    assert_eq!(first, w.read("one/jotkit.jd"));
    w.run(&["build", "one", "--target", "rust", "-o", "out"], true);
    let nav: Value = serde_json::from_str(&w.read("out/JotNavigation.json")).unwrap();
    assert_eq!(nav["root"], "Program");
    assert_eq!(nav["routes"][2]["parent"], "Saved");
    for target in ["ios-sim-app", "ios-project"] {
        assert!(w
            .read("one/README.md")
            .contains(&format!("jot build --target {target} --persist")));
    }
    let existing = r#"{"edition":"0.6","profile":"local","appId":"mine"}"#;
    let old = Work::new();
    old.write("jotkit.json", existing);
    old.run(&["init", ".", "--example", "pocket"], true);
    assert_eq!(old.read("jotkit.json"), existing);
    assert!(!old.0.join("jotkit.jd").exists());
}

#[test]
fn entry_controls_have_stable_names_and_count_changes_in_the_saved_starters() {
    let w = Work::new();
    let list = String::from_utf8(w.run(&["init", "--list"], true).stdout).unwrap();
    for (id, flag) in list
        .lines()
        .map(|s| (s, "--example"))
        .chain(["app", "components", "blank"].map(|s| (s, "--template")))
    {
        w.run(&["init", id, flag, id], true);
        let repeat = w.run(&["init", id], true);
        assert!(
            String::from_utf8_lossy(&repeat.stdout).contains("No files changed"),
            "{id}"
        );
        let out = w.run(
            &[
                "review",
                id,
                id,
                "--require-complete",
                "--fail-on-change",
                "--json",
            ],
            true,
        );
        let review: Value = serde_json::from_slice(&out.stdout).unwrap();
        assert_eq!(review["status"], "compared", "{id}");
        assert_eq!(review["unmatched"], json!([]), "{id}");
    }
    for (example, from, to, change) in [
        (
            "pairs",
            "on.press=@undo disabled",
            "on.press=@restart disabled",
            "action",
        ),
        (
            "market",
            "@adjust($item.id, 1)",
            "@adjust(1, 1)",
            "arguments",
        ),
    ] {
        let changed = format!("changed-{example}");
        w.run(&["init", &changed, "--example", example], true);
        let file = format!("{changed}/main.jot");
        w.write(&file, &w.read(&file).replace(from, to));
        w.run(&["check", &changed], true);
        let report = w.run(
            &["review", example, &changed, "--json", "--fail-on-change"],
            false,
        );
        let diff: Value = serde_json::from_slice(&report.stdout).unwrap();
        assert_eq!(diff["status"], "compared");
        assert_eq!(diff["changes"][0]["kind"], change);
    }
}

#[test]
fn init_detects_clean_repositories_and_avoids_unrelated_folders() {
    let w = Work::new();
    fs::create_dir(w.0.join(".git")).unwrap();
    w.write("README.md", "# Unchanged\n");
    w.write("LICENSE", "keep\n");
    let preview = w.run(&["init", "--dry-run"], true);
    assert!(String::from_utf8_lossy(&preview.stdout).contains("current folder"));
    assert!(!w.0.join("main.jot").exists());
    w.run(&["init"], true);
    assert_eq!(w.read("README.md"), "# Unchanged\n");
    assert_eq!(w.read("LICENSE"), "keep\n");
    assert!(w.read("main.jot").contains("state tasks"));
    assert!(!w.0.join("my-app").exists());

    let busy = Work::new();
    busy.write("Other.txt", "keep");
    busy.write("my-app", "unrelated file");
    busy.run(&["init"], false);
    assert_eq!(fs::read_dir(&busy.0).unwrap().count(), 2);
    let result = busy.run(&["init", "--yes"], true);
    assert!(String::from_utf8_lossy(&result.stdout).contains("my-app-2"));
    assert!(busy.read("my-app-2/main.jot").contains("state tasks"));
    assert_eq!(busy.read("my-app"), "unrelated file");
    assert!(!busy.0.join("jotkit.jd").exists());
}

#[test]
fn init_adopts_an_unconfigured_screen_and_rolls_back_invalid_input() {
    let w = Work::new();
    let source=">> script:\n  let title = \"Existing\"\n<< script\n>> document:\n  > heading.1: &title <\n<< document\n";
    w.write("main.jot", source);
    let preview = w.run(&["init", "--dry-run"], true);
    let text = String::from_utf8_lossy(&preview.stdout);
    assert!(text.contains("Keep existing main.jot") && text.contains("+ jotkit.jd"));
    assert_eq!(fs::read_dir(&w.0).unwrap().count(), 1);
    let report = w.run(&["init"], true);
    assert!(String::from_utf8_lossy(&report.stdout).contains(" dev"));
    assert_eq!(w.read("main.jot"), source);
    assert!(w.read("jotkit.jd").contains("appId"));
    assert!(!w.0.join("tests").exists());
    assert_eq!(w.read(".gitignore"), "/build/\n");
    w.run(&["build"], true);
    let key = w.read("jotkit.jd");
    let again = w.run(&["init", "."], true);
    assert!(String::from_utf8_lossy(&again.stdout).contains("No files changed"));
    assert_eq!(w.read("jotkit.jd"), key);
    let bad = Work::new();
    bad.write("main.jot", "invalid Jot");
    bad.run(&["init", "."], false);
    assert_eq!(bad.read("main.jot"), "invalid Jot");
    assert_eq!(fs::read_dir(&bad.0).unwrap().count(), 1);
}

#[test]
fn init_can_complete_untouched_starters_without_overwriting_custom_files() {
    let w = Work::new();
    w.run(
        &[
            "init",
            "demo",
            "--template",
            "components",
            "--name",
            "First board",
        ],
        true,
    );
    let main = w.read("demo/main.jot");
    let manifest = w.read("demo/jotkit.jd");
    let logic = w.read("demo/logic/tasks.jots");
    let extra = format!("%% My own notes\n{}", w.read("demo/components/TaskRow.jot"));
    w.write("demo/components/TaskRow.jot", &extra);
    w.write("demo/README.md", "custom");
    fs::remove_file(w.0.join("demo/logic/tasks.jots")).unwrap();
    fs::remove_file(w.0.join("demo/tests/checklist.test.jd")).unwrap();
    let preview = w.run(&["init", "demo", "--dry-run"], true);
    let plan = String::from_utf8_lossy(&preview.stdout);
    assert!(plan.contains("+ logic/tasks.jots") && plan.contains("+ tests/checklist.test.jd"));
    assert!(!w.0.join("demo/logic/tasks.jots").exists());
    w.run(&["init", "demo"], true);
    assert_eq!(w.read("demo/main.jot"), main);
    assert_eq!(w.read("demo/jotkit.jd"), manifest);
    assert_eq!(w.read("demo/README.md"), "custom");
    assert!(!w.0.join("demo/JOT-START.md").exists());
    assert_eq!(w.read("demo/components/TaskRow.jot"), extra);
    assert_eq!(w.read("demo/logic/tasks.jots"), logic);
    assert!(w.0.join("demo/tests/checklist.test.jd").is_file());
    let again = w.run(&["init", "demo"], true);
    assert!(String::from_utf8_lossy(&again.stdout).contains("No files changed"));

    w.write("demo/main.jot", &format!("%% This app has changed\n{main}"));
    fs::remove_file(w.0.join("demo/tests/checklist.test.jd")).unwrap();
    w.run(&["init", "demo"], true);
    assert!(!w.0.join("demo/tests/checklist.test.jd").exists());
}

#[test]
fn init_uses_one_valid_manifest_and_respects_its_project_boundary() {
    for (filename, content) in [
        (
            "jotkit.json",
            r#"{"edition":"0.6","profile":"local","appId":"chosen"}"#,
        ),
        (
            "jotkit.jd",
            ">> jotkit [edition: \"0.6\" profile: local appId: chosen]\n",
        ),
    ] {
        let w = Work::new();
        w.write(filename, content);
        w.run(&["init", ".", "--template", "blank"], true);
        assert_eq!(w.read(filename), content);
        assert!(w.read("README.md").contains(filename));
        assert_eq!(w.0.join("jotkit.json").exists(), filename == "jotkit.json");
        assert_eq!(w.0.join("jotkit.jd").exists(), filename == "jotkit.jd");
        fs::create_dir(w.0.join("child")).unwrap();
        w.write("child/main.jot", &w.read("main.jot"));
        w.run(&["init", "child"], false);
        assert_eq!(fs::read_dir(w.0.join("child")).unwrap().count(), 1);
        w.write(
            if filename == "jotkit.jd" {
                "jotkit.json"
            } else {
                "jotkit.jd"
            },
            "invalid second file",
        );
        w.run(&["init", "."], false);
        assert_eq!(w.read(filename), content);
    }
    for raw in [
        r#"{"edition":"0.6","profile":"template"}"#,
        r#"{"edition":"0.5","profile":"local"}"#,
        "bad",
    ] {
        let w = Work::new();
        w.write("jotkit.json", raw);
        w.run(&["init", "."], false);
        assert_eq!(fs::read_dir(&w.0).unwrap().count(), 1);
    }
}

#[test]
fn init_protects_apps_with_an_alternative_entry() {
    for file in ["home.jot", "screens/home.jot"] {
        let w = Work::new();
        w.write(
            "jotkit.jd",
            ">> jotkit [edition: \"0.6\" profile: local appId: chosen]\n",
        );
        fs::create_dir_all(w.0.join(file).parent().unwrap()).unwrap();
        w.write(file, ">> document:\n  > text: Home <\n<< document\n");
        let entry = w.read(file);
        for args in [vec!["init"], vec!["init", ".", "--yes"]] {
            let out = w.run(&args, false);
            assert!(String::from_utf8_lossy(&out.stderr).contains("no main.jot"));
            assert_eq!(fs::read_dir(&w.0).unwrap().count(), 2);
        }
        w.run(&["init", ".", "--template", "blank"], true);
        assert!(w.0.join("main.jot").exists());
        assert_eq!(w.read(file), entry);
    }
}
