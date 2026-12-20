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
        let text = dialogue(&w, &["new", "-i"], input);
        assert!(text.contains("Nothing was written."));
        assert!(!w.0.join("draft").exists());
    }
    let text = dialogue(
        &w,
        &["new", "--interactive"],
        "games/my-game\n\nwrong\n2\nmaybe\ny\n",
    );
    assert!(text.contains("My Game") && text.contains("components/TaskRow.jot"));
    assert!(text.contains("dev games/my-game --target web"));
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
    let text = dialogue(&w, &["new", "another", "-i"], "\n4\npairs\n\n");
    assert!(text.contains("tests/pairs.test.jd"));
    assert!(w.read("another/main.jot").contains("Make ten"));
}

#[test]
fn wizard_can_keep_a_starter_and_choose_a_new_folder_after_conflicts() {
    let w = Work::new();
    fs::create_dir(w.0.join("old")).unwrap();
    w.write("old/main.jot", "keep this file");
    let stop = dialogue(&w, &["new", "-i"], "old\nMy plan\n2\n\n");
    assert!(stop.contains("Choose another folder") && stop.contains("Cancelled"));
    assert_eq!(fs::read_dir(&w.0).unwrap().count(), 1);
    let text = dialogue(
        &w,
        &["new", "-i"],
        "old\nMy plan\n2\nold/main.jot\n~/New plan\ny\n",
    );
    assert!(text.contains("already exists") && text.contains("--target web"));
    assert_eq!(text.matches("Choose a number or name").count(), 1);
    assert_eq!(w.read("old/main.jot"), "keep this file");
    assert_eq!(fs::read_dir(w.0.join("old")).unwrap().count(), 1);
    assert!(!w.0.join("~").exists());
    assert!(w.read("New plan/main.jot").contains("My plan"));
    assert!(w.0.join("New plan/components/TaskRow.jot").is_file());
    w.run(&["check", "New plan"], true);
}

#[test]
fn script_name_selects_a_customized_app_and_init_never_redirects() {
    let w = Work::new();
    w.run(&["new", "name", "--name", "My named checklist"], true);
    assert!(w.read("name/main.jot").contains("My named checklist"));
    assert!(w.0.join("name/tests/checklist.test.jd").is_file());
    w.write("main.jot", "already here");
    let rejected = w.run(&["init", "-i", "--name", "A", "--template", "app"], false);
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
    let report = w.run(&["new", ".", "--dry-run"], true);
    let text = String::from_utf8_lossy(&report.stdout);
    assert!(text.contains("JOT-START.md") && text.contains("Keep existing .gitignore"));
    assert_eq!(fs::read_dir(&w.0).unwrap().count(), 5);
    let name = "Zoë’s \"To do\" & <friends> 📋";
    w.run(&["init", "--name", name, "--yes"], true);
    for path in kept {
        assert_eq!(w.read(path), "unrelated original\n");
    }
    assert!(w.read("main.jot").contains("Zoë’s \\\"To do\\\""));
    assert!(w.read("JOT-START.md").contains("tests/checklist.test.jd"));
    assert!(w.read("jotkit.jd").contains("strict: true"));
    w.run(&["check", "--ux", "--deny-warnings"], true);
    w.run(&["build"], true);
    let previous = w.read("main.jot");
    w.run(&["new", ".", "--yes"], false);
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
            &["new", "existing", "--template", "components", "--yes"],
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
    w.run(&["new", "linked", "-y"], false);
    for (name, path, target) in [
        ("a", "logic", "../private"),
        ("b", "tests", "../private"),
        ("c", "main.jot", "../missing"),
        ("d", "jotkit.json", "../missing"),
    ] {
        let p = w.0.join(name);
        fs::create_dir(&p).unwrap();
        symlink(target, p.join(path)).unwrap();
        w.run(&["new", name, "--template", "components"], false);
        assert_eq!(fs::read_dir(&p).unwrap().count(), 1);
    }
    assert_eq!(fs::read_dir(w.0.join("private")).unwrap().count(), 0);
    assert!(!w.0.join("missing").exists());
}

#[test]
fn setup_flags_are_scriptable_and_unambiguous() {
    let w = Work::new();
    for args in [
        vec!["new", "x", "--interactive", "--yes"],
        vec!["new", "x", "--template", "unknown"],
        vec!["new", "x", "--template", "app", "--example", "pairs"],
        vec!["new", "x", "--name", "\n"],
        vec!["new", "x", "--name"],
        vec!["new", "x", "--name", "bad\nname"],
        vec!["new", "x", "--force"],
    ] {
        w.run(&args, false);
    }
    w.run(&["new", "x", "--dry-run", "--template", "blank"], true);
    assert_eq!(fs::read_dir(&w.0).unwrap().count(), 0);
    fs::create_dir(w.0.join("x")).unwrap();
    w.run(
        &["new", "x", "--template", "blank", "--name", "My \"Screen\""],
        true,
    );
    w.run(&["check", "x"], true);
    w.run(&["check", "x/tests/screen.test.jd"], true);
    assert!(w.read("x/main.jot").contains("My \\\"Screen\\\""));
    w.run(&["new", "--yes"], true);
    w.run(&["build", "my-app"], true);
    assert!(w.read("my-app/main.jot").contains("My App"));
    assert_ne!(w.read("my-app/jotkit.jd"), w.read("x/jotkit.jd"));
}

#[test]
fn entry_controls_have_stable_names_and_count_changes_in_the_saved_starters() {
    let w = Work::new();
    let list = String::from_utf8(w.run(&["new", "--list"], true).stdout).unwrap();
    for (id, flag) in list
        .lines()
        .map(|s| (s, "--example"))
        .chain(["app", "components", "blank"].map(|s| (s, "--template")))
    {
        w.run(&["new", id, flag, id], true);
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
        w.run(&["new", &changed, "--example", example], true);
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
