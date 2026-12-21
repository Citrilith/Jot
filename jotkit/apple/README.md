# Build for iPhone with Jot

[Fieldday Pocket](../../examples/fieldday/pocket) has two app source files. [main.jot](../../examples/fieldday/pocket/main.jot) contains the UI, styles, state and actions. [jotkit.jd](../../examples/fieldday/pocket/jotkit.jd) describes the navigation bar, menu and Back behavior. JotKit supplies the Apple code and compiles the screen logic to Rust. The prebuilt Jot command needs no Node or Bun at build time.

## Try the app

Use the [native Jot command](../cli/README.md), Rust and Xcode on a Mac. These commands assume Apple silicon. Use `x86_64-apple-ios` for an Intel simulator.

```sh
rustup target add aarch64-apple-ios-sim aarch64-apple-ios
jot init festival --example pocket
cd festival
jot check --ux
jot build --target ios-sim-app --persist
```

Install `build/ios-sim-app/JotApp.app` on a running simulator. Open **Riverfront photo walk** and save it. Use Back, open the bookmark shortcut, then open the walk again. Quit and relaunch. The app restores the saved session. Back returns to **My day** and then the program. The same source works with `jot build --target web`, where the inline buttons remain visible.

For a physical iPhone, run the following from the same project.

```sh
jot build --target ios-project --release --persist
```

Open `build/ios-project/JotApp.xcodeproj` in Xcode 16 or newer. Select the JotApp target, choose your team under **Signing & Capabilities**, select the phone and run. The device project includes a compiled arm64 library. The simulator build is separate. Both target iOS 17 or newer. Jot does not assign a signing team, provision an app ID, install an app or publish a release.

After editing Jot, rebuild with the same flags and output folder. Jot refreshes the Rust archive, generated host files and resources while preserving changes to the Xcode project file. Keep your app source outside the build folder. To change a generated setting such as a bundle identifier, override it on the Xcode target. The default preview ID derives from the entry file path. Moving a project can change the ID and isolate its saved state.

## Connect the native controls

Here is a small navigation map inside a `jotkit.jd` manifest. Use the same fields as JSON objects and arrays in existing `jotkit.json` projects.

```jd
>> jotkit
  edition: "0.6"
  profile: local
  # navigation
    title: Fieldday
    root: Program
    > replace | mast
    > routes
      # [id: Saved title: Saved back: program]
      # [id: SavedSession title: Session parent: Saved back: saved]
    > menu
      # [part: program title: Program icon: "sun.horizon"]
      # [part: saved title: Saved icon: bookmark shortcut: true]
```

- Put the current string route ID on the visible `main` element with `> main [key=&page]:`. JotScript changes the page. Each route has one parent, defaulting to the root. A saved route rebuilds its entire path without replaying actions.
- Use `back` and `menu.part` to name unique, live Jot button parts. The system Back button and edge swipe dispatch the same action. A disabled button cannot fire. Duplicate or missing buttons never dispatch an arbitrary action. If two pages can open the same editor, use separate route IDs for the two histories.
- Use `replace` to hide inline parts served by native controls. An unrecognized route leaves the inline UI in place. A menu entry appears only when its corresponding button is present. `shortcut: true` also exposes the action on the root toolbar. Icons are optional Apple system symbol names. `menuTitle` labels the menu section.
- Run `jot check` to catch duplicate routes, missing parents, cycles, duplicate menu parts and invalid settings. A dynamic button's availability is checked at runtime. This manifest section is a preview feature of the native CLI.

## What still needs a host

The standalone targets handle local state, components, ordinary forms and local stores. `--persist` saves a local screen snapshot per exact source schema. A source edit can start a fresh session. Rebuilding the earlier source restores its own snapshot. A damaged snapshot pauses saving for that schema. This is preview persistence. Keep sensitive data out of it and use explicit migrations for production storage.

Root inputs, authenticated sessions and service resources need a custom host for now. The compiler diagnoses those cases before packaging.

[Live Fieldday](../../examples/fieldday/live) uses the same manifest and [navigation adapter](JotNavigation.swift). The custom host supplies sign-in and JotWire transport. Its [storage adapter](JotStorage.swift) checks file size and ownership of the last snapshot before replacement or deletion. The application still selects the data it may store. File coordination covers writers in the same process.

The next acceptance test is a live Fieldday build with no app-owned Swift. It must preserve account isolation, survive a lost reply and a restart, and reconcile two conflicting offline edits. Future native capabilities should pair typed JotScript operations with a platform implementation, declared permissions, a useful unsupported-platform error and tests for denial, cancellation and lifecycle changes.

## Regression tests

From the repository root, set `JOT` to the absolute path of the native command. Run `bash jotkit/tests/apple-build.sh` with the two Rust targets and cached dependencies. It builds both variants in a temporary directory, checks a normal starter and verifies a rebuild keeps the Xcode project file. Device signing stays disabled.

For UI checks use an already booted, disposable simulator named with the prefix `Fieldday isolated `. Set `IPHONE` to its ID, `AXE` to the AXe binary, and `JOT_APP` to a Pocket simulator app built with `--persist`. Run `node jotkit/tests/apple-navigation.cjs`. The test installs and terminates the sample on that simulator. Node is used for the test driver only.
