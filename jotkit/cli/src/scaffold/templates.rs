//! All starter sources ship in the standalone executable.
use crate::{project, Result};

pub(super) const EXAMPLES: &[(&str, &str)] = &[
    ("counter", include_str!("../../../examples/counter.jot")),
    ("profile", include_str!("../../../examples/profile.jot")),
    ("players", include_str!("../../../examples/players.jot")),
    (
        "pocket",
        include_str!("../../../../examples/fieldday/pocket/main.jot"),
    ),
    ("pairs", include_str!("../../../examples/pairs.jot")),
    (
        "registration",
        include_str!("../../../examples/registration.jot"),
    ),
    ("market", include_str!("../../../examples/market.jot")),
    ("launch", include_str!("../../../examples/launch.jot")),
    ("trails", include_str!("../../../examples/trails.jot")),
    (
        "accordion",
        include_str!("../../../examples/ui/accordion.jot"),
    ),
    (
        "breadcrumbs",
        include_str!("../../../examples/ui/breadcrumbs.jot"),
    ),
    (
        "carousel",
        include_str!("../../../examples/ui/carousel.jot"),
    ),
    ("dialog", include_str!("../../../examples/ui/dialog.jot")),
    (
        "disclosure",
        include_str!("../../../examples/ui/disclosure.jot"),
    ),
    ("drag", include_str!("../../../examples/ui/drag.jot")),
    ("drawer", include_str!("../../../examples/ui/drawer.jot")),
    (
        "pagination",
        include_str!("../../../examples/ui/pagination.jot"),
    ),
    ("popover", include_str!("../../../examples/ui/popover.jot")),
    ("tabs", include_str!("../../../examples/ui/tabs.jot")),
    ("toast", include_str!("../../../examples/ui/toast.jot")),
    ("tooltip", include_str!("../../../examples/ui/tooltip.jot")),
];

pub(super) const TEMPLATES: &[&str] = &["app", "components", "blank"];

pub(super) fn known(name: &str) -> bool {
    TEMPLATES.contains(&name) || EXAMPLES.iter().any(|(id, _)| *id == name)
}

pub(super) fn manifest(name: &str, id: String) -> Result<String> {
    if name == "pocket" {
        let source = include_str!("../../../../examples/fieldday/pocket/jotkit.jd");
        let identity = source
            .lines()
            .find(|line| line.starts_with("  appId: "))
            .ok_or("Missing Pocket starter app ID.")?;
        return Ok(source.replacen(
            identity,
            &format!("  appId: {}", serde_json::to_string(&id)?),
            1,
        ));
    }
    let preset = matches!(name, "market" | "launch").then_some(name);
    project::starter_manifest(id, preset)
}

pub(super) fn target(name: &str) -> &'static str {
    match name {
        "components" | "trails" => " --target web",
        _ => "",
    }
}

pub(super) fn lesson(name: &str) -> &'static str {
    match name {
        "accordion" => "Group questions so only one answer opens at a time.",
        "breadcrumbs" => "Move through a trail guide using a navigation path.",
        "carousel" => "Browse full-screen slides with captions and controls.",
        "counter" => "Connect state, actions and a calculated value.",
        "dialog" => "Confirm before removing a saved walk.",
        "disclosure" => "Reveal details on demand.",
        "drag" => "Move tasks between columns and count completed work.",
        "drawer" => "Filter walks in a panel from the screen edge.",
        "launch" => "Manage a launch board with editing, filtering and undo.",
        "market" => "Calculate delivery fees and totals in a basket.",
        "pagination" => "Move between pages of results.",
        "pairs" => "Build a tile game with matching and undo.",
        "players" => "Filter a list and calculate a team score.",
        "pocket" => {
            "Save a festival session, then reopen it from Saved and remove it from your day."
        }
        "popover" => "Change sharing permissions beside the trigger.",
        "profile" => "Validate a draft before saving a name.",
        "registration" => "Keep form entries across multiple steps.",
        "tabs" => "Switch between sections of a trail guide.",
        "toast" => "Show a short notification after saving a walk.",
        "tooltip" => "Explain an action on hover or focus.",
        "trails" => "Compose reusable views, types and styles. Uses Cargo.",
        _ => "Explore the screen and its test.",
    }
}

fn example_test(name: &str) -> Result<String> {
    // Ordinary, editable JD assertions. No generator-only selectors or hooks.
    let steps: &[&str] = match name {
        "profile" => &[
            "expect text: \"Hello, Jacob\"",
            "edit tag: field value: Sam",
            "press text: Save",
            "expect text: \"Hello, Sam\"",
        ],
        "players" => &[
            "expect text: \"2 active · 10 points\"",
            "press text: Cy",
            "expect text: \"3 active · 18 points\"",
        ],
        "pocket" => &[
            "press tag: button key: 1",
            "press text: \"Save to my day\"",
            "press part: saved",
            "expect text: \"1 session saved\"",
            "press tag: button key: 1",
            "expect tag: main key: SavedSession",
            "press text: \"Remove from my day\"",
            "press part: saved",
            "press text: \"Browse program\"",
            "expect tag: main key: Program",
        ],
        "pairs" => &[
            "expect text: Undo disabled: true",
            "press text: \"6\"",
            "press text: \"4\"",
            "expect key: 0 tag: button disabled: true",
            "press key: 1 tag: button",
            "press text: Undo",
            "expect key: 0 tag: button disabled: true",
            "press text: Undo",
            "expect key: 0 tag: button disabled: false",
            "expect text: Undo disabled: true",
        ],
        "registration" => &["expect text: \"Join the team\"", "expect text: Continue"],
        "market" => &[
            "expect part: quantity key: 2 text: \"1\"",
            "press key: 2 text: \"+\"",
            "expect part: quantity key: 2 text: \"2\"",
            "expect part: quantity key: 1 text: \"1\"",
        ],
        "launch" => &[
            "expect text: \"Tide launch\"",
            "press part: add",
            "expect text: \"New task\"",
            "press part: cancel",
            "expect text: \"Tide launch\"",
        ],
        "trails" => &[
            "expect text: \"Weekend walks\"",
            "expect text: \"Opal Cove\"",
        ],
        "accordion" => &["expect text: \"Before you go\"", "expect part: meeting"],
        "breadcrumbs" => &["press text: Walks", "expect text: \"Explore by region\""],
        "carousel" => &["expect tag: carousel", "expect text: \"Opal Cove\""],
        "dialog" => &["expect tag: dialog", "expect text: \"In your saved walks\""],
        "disclosure" => &["expect tag: disclosure", "expect text: \"Juniper Ridge\""],
        "drag" => &["expect text: \"Trip prep\"", "expect text: \"1 of 3 done\""],
        "drawer" => &["expect tag: drawer", "expect text: \"Find a walk\""],
        "pagination" => &["expect tag: pagination", "expect text: \"Coastal walks\""],
        "popover" => &["expect tag: popover", "expect text: \"Opal Cove\""],
        "tabs" => &["expect tag: tabs", "expect text: \"Opal Cove\""],
        "toast" => &[
            "press text: \"Save walk\"",
            "expect text: \"In your saved walks\"",
        ],
        "tooltip" => &[
            "press text: \"Follow Opal Cove\"",
            "expect text: \"Following Opal Cove\"",
        ],
        _ => return Err("This example is missing its test.".into()),
    };
    let mut result = format!(">> {name}\n  > steps\n");
    for step in steps {
        result.push_str(&format!("    # [op: {step}]\n"));
    }
    Ok(result)
}

pub(super) fn sources(name: &str, title: &str) -> Result<Vec<(String, String)>> {
    let quoted = serde_json::to_string(title)?;
    let customize = |source: &str| source.replacen("\"My app\"", &quoted, 1);
    let main = match name {
        "app" => customize(include_str!("../../starters/app/main.jot")),
        "blank" => customize(include_str!("../../starters/blank/main.jot")),
        "components" => customize(include_str!("../../starters/components/main.jot")),
        _ => EXAMPLES
            .iter()
            .find(|(id, _)| *id == name)
            .ok_or("Run jot init --list to see the examples.")?
            .1
            .to_owned(),
    };
    let mut files = vec![("main.jot".into(), project::starter("main.jot", &main)?)];
    let extra: &[(&str, &str)] = match name {
        "components" => &[
            (
                "components/TaskRow.jot",
                include_str!("../../starters/components/components/TaskRow.jot"),
            ),
            (
                "styles/app.joss",
                include_str!("../../starters/components/styles/app.joss"),
            ),
            (
                "logic/tasks.jots",
                include_str!("../../starters/components/logic/tasks.jots"),
            ),
        ],
        "trails" => &[
            (
                "trails/Walk.jots",
                include_str!("../../../examples/trails/Walk.jots"),
            ),
            (
                "trails/Featured.jot",
                include_str!("../../../examples/trails/Featured.jot"),
            ),
            (
                "trails/TrailCard.jot",
                include_str!("../../../examples/trails/TrailCard.jot"),
            ),
            (
                "trails/guide.joss",
                include_str!("../../../examples/trails/guide.joss"),
            ),
        ],
        _ => &[],
    };
    for &(path, source) in extra {
        let text = if path.ends_with(".jot") {
            project::starter(path, source)?
        } else {
            source.into()
        };
        files.push((path.into(), text));
    }
    let (test, body) = match name {
        "blank" => (
            "screen",
            customize(include_str!("../../starters/blank/screen.test.jd")),
        ),
        "app" | "components" => (
            "checklist",
            include_str!("../../starters/checklist.test.jd").into(),
        ),
        "counter" => (
            "counter",
            include_str!("../../../tests/scenarios/counter.test.jd").into(),
        ),
        _ => (name, example_test(name)?),
    };
    files.push((format!("tests/{test}.test.jd"), body));
    Ok(files)
}

pub(super) fn guide(name: &str, title: &str, test: &str, manifest: &str) -> String {
    let heading = title.chars().fold(String::new(), |mut s, c| {
        if c.is_ascii_punctuation() {
            s.push('\\');
        }
        s.push(c);
        s
    });
    let target = target(name);
    let requirements = if target.is_empty() {
        "The preview runs with the standalone Jot command. You can build and open `build/preview/index.html` offline."
    } else {
        "This starter imports other files. Run `jot doctor` to check for Cargo and the WebAssembly target. If you use rustup, add it with `rustup target add wasm32-unknown-unknown`. The web build writes `build/web/index.html`."
    };
    let first=match name {
        "app"|"components"=>"Mark the second item as done, then add another item. The count changes and the input clears. Edit the starting items in `main.jot`. Each item needs a unique ID. Keep `nextId` above the largest starting ID.",
        "blank"=>"Change `title` in `main.jot` and the matching test expectation. Add a text element on its own line under the heading, for example `> text: Hello from Jot <`.",
        "counter"=>"Press **Add 2**, then **Reset**. Change `step` in `main.jot` and update the expected label and counts in the test.",
        _=>lesson(name),
    };
    let modules=match name {
        "components"=>"\n- `components/TaskRow.jot` renders an item and emits its ID.\n- `logic/tasks.jots` defines the task type and a pure toggle function.\n- `styles/app.joss` is the shared Jot Style Sheet.",
        "trails"=>"\n- `trails/` contains the two components, shared JotScript type and Jot Style Sheet.",
        _=>"",
    };
    let ios = if name == "pocket" {
        r#"
## Build for iPhone

On a Mac with Xcode and Rust, build a simulator app or create a device project for signing in Xcode.

~~~sh
jot build --target ios-sim-app --persist
jot build --target ios-project --persist
~~~

The navigation settings in a fresh Pocket manifest connect the iOS toolbar, menu and Back button to actions in the screen. Setup keeps any existing manifest unchanged. With persistence enabled, reopen the app to return to the same session.
"#
    } else {
        ""
    };
    format!(
        r#"# {heading}

Start in this folder with Jot 0.6 and the `{name}` starter. {requirements}

```sh
jot check --ux
jot dev{target}
```

Open the local address it prints. Save a change to rebuild and press Ctrl+C to stop.

## Try an edit

{first}

- `main.jot` is the entry screen.{modules}
- `{manifest}` contains project settings such as the language edition and profile.
- `{test}` is an editable JotData test. Run `jot test` with Rust and Cargo installed. The first run may download Rust dependencies. Use `jot test --offline` when cached.

## Build and inspect

```sh
jot build{target}
jot inspect
jot docs
```

Open `build/docs/index.html` for the local reference. Keep generated `build/` files out of source control. Use `jot dev{target} --persist` if you want this browser to remember changes to the app's state.
{ios}"#
    )
}

// Recover missing companions only when the entire entry matches a shipped
// starter. A similar-looking user screen never supplies a guessed layout.
pub(super) fn recognize(source: &str) -> Result<Option<(&'static str, String)>> {
    let title = source
        .lines()
        .take(12)
        .find_map(|line| line.trim().strip_prefix("let title = "))
        .and_then(|value| serde_json::from_str::<String>(value).ok())
        .filter(|s| super::valid_title(s));
    if let Some(title) = title {
        for &name in TEMPLATES {
            if sources(name, &title)?[0].1 == source {
                return Ok(Some((name, title)));
            }
        }
    }
    for &(name, raw) in EXAMPLES {
        if raw.lines().next() == source.lines().next()
            && project::starter("main.jot", raw)? == source
        {
            return Ok(Some((name, String::new())));
        }
    }
    Ok(None)
}
