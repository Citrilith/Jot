# Jot

Build an app with a `.jot` screen, local state and typed actions. JotKit compiles the app logic to Rust for native hosts or WebAssembly for browsers. The same counter can run as a standalone web page or drive a SwiftUI view.

**Jot 0.6 is a developer preview.** Start from this checkout for the current compiler and examples. The [0.5 server and Flutter path](packages/server/README.md) remains available.

[Build your first app](#build-your-first-app) · [Examples](jotkit/examples) · [Language guide](spec/family.md) · [Contribute](CONTRIBUTING.md)

## Build your first app

If you have the **Jot 0.6 preview** executable, run `jot --version` first. On macOS, `/usr/bin/jot` is a different program. Use `./jot` in the extracted folder or put the framework's directory first on your terminal's search path.

Need the executable? [Build it from this checkout](#build-the-jot-command) once. Project creation, checking, formatting, previews, documentation and behavior review run in the standalone executable. They need no Node, npm or Bun.

Run **`jot init`** in a terminal. Pick a folder and project name, choose a starter and review the files before creating them. Use **`jot init .`** to set up the current folder. Setup protects existing files.

| Choose | What you get | Start from the project folder |
| --- | --- | --- |
| [App](jotkit/cli/starters/app/main.jot) | A checklist with state, a form, progress and an interaction test | `jot dev` |
| [Components](jotkit/cli/starters/components/main.jot) | The same app with a reusable row, typed JotScript and a shared Joss stylesheet | `jot dev --target web` with Cargo and the Wasm target |
| [Blank](jotkit/cli/starters/blank/main.jot) | A title and a test you can build on | `jot dev` |
| Examples | Twenty small apps and controls with tests | `jot init --list` shows the names |

In an empty folder or a fresh repository, accept the defaults and run `jot dev`. In a busy directory the wizard suggests an unused subfolder. Follow the printed command and open the local address. Try marking the second item done, then add another item. See [project setup](jotkit/cli/README.md#start-a-project) for scripts, dry runs and existing folders.

### Follow the counter tutorial

For this walkthrough, use the specific counter example in a new or existing folder.

```sh
jot init my-counter --example counter
cd my-counter
jot check
jot inspect
jot build
```

**Open `build/preview/index.html` in a browser.** Click **Add 2**. The count becomes **2** and the line below reads **Double is 4**. Click **Reset**. The page works offline.

For live edits, run `jot dev` and open the printed local address. Save `main.jot` to rebuild. Stop the server with Ctrl+C. For an app with imports, stores or the full Rust compiler, use `jot dev --target web`. Run `jot doctor` to check your local Rust installation.

With Rust and Cargo installed, run `jot test`. The [included test](jotkit/cli/TESTING.md) presses the counter buttons, checks the displayed values and restores a saved count. It opens no windows and runs without Node.

### Make it yours

Open [the counter source](jotkit/examples/counter.jot) in your own copy at `my-counter/main.jot`. Look for these lines in the script.

```jot
state count = 0
state step = 2
```

Change `state step = 2` to `state step = 5`. Repeat the build command and reload the page. One edit changes both what the button says and what it does.

```jot
> button.primary [part="increase" on.press=@add(&step)]: Add &step <
```

`&step` reads a value. `@add` calls an action that changes `count`. The derived value `doubled` updates automatically. After one click you should see **5** and **Double is 10**. Run `jot test` again to see which step the edit affected. Update `tests/counter.test.jd` with the new label, count, double and restored count when the change is intentional.

### Check a change

```sh
jot fmt main.jot --check
jot docs
jot build --target web --release
```

`jot fmt main.jot` prints a preview. Add `--write` to apply it. Open `build/docs/index.html` for your local API reference. The compiled web app is at `build/web/index.html`. Compiled targets require Rust and Cargo. A web build also requires `rustup target add wasm32-unknown-unknown`. The first Cargo build can take a few minutes.

Use `jot review before/main.jot after/main.jot` to [compare two saved revisions](jotkit/tools/REVIEW.md). A review reports changes and any controls it cannot match. `jot check --json` returns diagnostics for a script or a build pipeline.

Try `jot check --ux` to catch hidden controls and review [loading and recovery](jotkit/host/LOADING.md). Add `--deny-warnings` when a build needs to stop on warnings. `jot review before.jd after.jd` can also identify references that now select different data.

## Build a native iPhone app

[Fieldday Pocket](examples/fieldday/pocket) is a local festival planner. Its two source files hold the screens, actions, styles, route map and menu. The native Jot command includes the SwiftUI host. You can build this app without writing Swift or running Node.

On an Apple silicon Mac with Xcode and the [Jot command](#build-the-jot-command), run these commands from the checkout.

```sh
rustup target add aarch64-apple-ios-sim aarch64-apple-ios
jot build examples/fieldday/pocket --target ios-sim-app --persist
jot build examples/fieldday/pocket --target ios-project --persist
```

The first build produces a simulator app. The second produces a device project ready for team selection in Xcode. See the [iOS guide](jotkit/apple/README.md) for setup, navigation, persistence, deployment limits and the features that still need a custom host.

[Multi-user Fieldday](examples/fieldday/live) runs on iPhone and the web with no app-specific Swift. Both clients use the same Jot screen and Rust conflict policy. Try the [loopback simulator demo](examples/fieldday/live/README.md#run-the-native-iphone-simulator-app) or [connect a phone and browser over HTTPS](examples/fieldday/live/README.md#connect-a-phone-and-browser-over-https) using password-protected accounts and the [JotWire server](jotkit/wire-server).

[CitrusCon](examples/citruscon) is a fictional Citrilith Games convention. Browse 22 sessions, build a personal schedule and compete for the last seat with a second guest. The website and a native simulator use one Jot template. The web version adds an interactive arcade and a flip-over fan badge.

## Build the Jot command

Use Git, [stable Rust with rustup](https://rustup.rs/) and [Bun](https://bun.sh/) for the one-time source build. The commands below use a POSIX shell. They put the new executable first for this terminal session.

```sh
git clone https://github.com/Citrilith/Jot.git
cd Jot
rustup target add wasm32-unknown-unknown
cargo build --locked --release --manifest-path jotkit/play/Cargo.toml --target wasm32-unknown-unknown
cargo build --locked --release --manifest-path jotkit/cli/Cargo.toml
export PATH="$PWD/jotkit/cli/target/release:$PATH"
jot --version
cd ..
```

See the [source build notes](jotkit/cli/README.md#building-the-compiler-from-source) for custom Cargo paths. On Windows use `jot.exe` from the release folder. The [contributor workflow](CONTRIBUTING.md) also builds the TypeScript tools, which still cover 0.5 migration and Apple app packaging.

## Try a four-file app

[Trail log](examples/trail) tracks walking distance. From the repository root, build it and open `build/trail/index.html`. Press **Add a loop** to go from 0 km to 2 km.

```sh
jot build examples/trail/main.jot --target web -o build/trail --release
```

| File | What to try |
| --- | --- |
| [main.jot](examples/trail/main.jot) | Change the heading and button text in the screen. |
| [distance.jots](examples/trail/distance.jots) | Change the loop length in a shared JotScript function. |
| [trail.joss](examples/trail/trail.joss) | Adjust spacing and type in a Joss stylesheet. |
| [jotkit.jd](examples/trail/jotkit.jd) | See how JotData selects the edition, local profile and style checks. |

New projects use `jotkit.jd`. Existing `jotkit.json` projects still work. Keep one manifest per folder. Joss uses `.joss` and the compiler also accepts older `.jotstyle` files.

## Where to go next

- **Run an event** with [Fieldday](examples/fieldday). Create a festival session, reserve a seat, find the ticket at check-in and undo a mistake. Use the offline example or [run the shared JotWire version](examples/fieldday/live) to test concurrent bookings, check-in and offline edits across [browser profiles](examples/fieldday/live#try-an-offline-conflict) or [iPhone Simulator and the web](examples/fieldday/live#run-the-native-iphone-simulator-app).
- **Build another app** with `jot init --list`. Explore [matching pairs and undo](jotkit/examples/pairs.jot), [forms](jotkit/examples/registration.jot) or [a component gallery](jotkit/examples/trails.jot).
- **Use an editor** with [IntelliSense, diagnostics and API docs in VS Code or Cursor](packages/vscode-extension/README.md#installation). The [Zed extension](packages/zed-extension) targets 0.5.
- **Review a screen edit** with the [experimental behavior reviewer](jotkit/tools/REVIEW.md). See which buttons changed actions, inputs or possible state writes.
- **Choose a target** in the [JotKit guide](jotkit/README.md). The [native CLI](jotkit/cli/README.md) includes a local server, static HTML, hydration and the [iOS host](jotkit/apple/README.md). The [Flutter adapter](flutter/jotl_flutter/README.md) remains available.
- **Read the language guides** for [Jot](spec/EDITION-0.6.md), [JotScript](spec/JOTSCRIPT.md), [Joss](spec/JOTSTYLE.md) and [JD](spec/JOTDATA.md). [Package installation, workspace resolution and lockfiles](spec/drafts/packages/README.md) are proposals. The preview supports local file imports.

## Help shape Jot

[Report a bug, ask a question or propose a change](https://github.com/Citrilith/Jot/issues/new/choose). Small fixes can go straight to a pull request. Discuss a new language rule before implementing it. The [contribution guide](CONTRIBUTING.md) covers the checks and review process. Report vulnerabilities [privately](SECURITY.md).

[MIT license](LICENSE) · [Third-party notices](THIRD_PARTY.md) · [Source history](docs/RECOVERY.md)
