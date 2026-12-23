# Jot developer kit

This preview compiles one local screen to Rust. Start in this directory. Use Node 22 or newer, a stable Rust toolchain with Cargo and a linker for your platform. A browser build also needs the Rust `wasm32-unknown-unknown` target. The kit needs no npm installation.

## Build your first screen

```sh
node jot.mjs doctor
node jot.mjs init score --example counter
node jot.mjs check score/main.jot
node jot.mjs build score/main.jot --target all --offline
```

Open `build/main/index.html` in a browser. Press **Add 2**. Look for a count of 2 and a double of 4. Change `state step = 2` in `score/main.jot`, build again and reload the page.

Run `build/main/native` on macOS or Linux, or `build\main\native.exe` on Windows, in a terminal. Send each of these JSON messages on its own line. The second one presses Add 2.

```json
{"op":"view"}
{"op":"press","revision":0,"event":1}
```

The native executable is a JSON host for the compiled model. The browser uses its own controls and the WebAssembly build of that model. No mobile SDK is required for these two builds.

## Check shared data across screens

Run `node --test jotkit/tests/resources.mjs` from the kit. The [profile test](jotkit/runtime/RESOURCES.md) builds three instances of the same Jot view and tests late replies, a failed save, switching users and dependency retries. It runs once natively and once in WebAssembly. A vendored kit includes everything except Node, Rust and the `wasm32-unknown-unknown` Rust target. The service replies are simulated.

## Check asynchronous reads

Run `node jot.mjs check jotkit/tests/resources/feed.jot`. Compare the [store](jotkit/tests/resources/feed.jots) and the [screen](jotkit/tests/resources/feed.jot). The profile must load before its two lists. The tests above also check retry, conditional demand and account replacement with the same inputs on native Rust and WebAssembly. A standalone screen using an account starts signed out. A [trusted host](jotkit/README.md#run-service-reads) provides service calls and starts a session.

Build the interactive version with `node jotkit/tests/resources/lab.mjs` and open `jotkit/build/resource-lab/index.html`. Type a note, hold a reply, switch accounts and release the reply. The profile should belong to the new account with an empty note. All responses are simulated locally.

## Check a shared account

Run `node jotkit/tests/resources/lab.mjs --session`, then open `jotkit/build/session-release/index.html`. The page includes the three compiled screens and a simulated service. Type a note on Home, save a name on Profile and check the name on Settings. One profile request and two list requests suffice. Hold a reply to test a newer draft or switch accounts before releasing it.

On macOS with Xcode and Swift 6, run `node jotkit/tests/apple-group.mjs`. The first check uses async service replies and separate windows. The second mounts all three screens together in a private SwiftUI window. It edits both fields, preserves the selection through a confirmed save and checks that switching accounts clears the drafts.

To reproduce the iOS test, install the matching Rust Simulator target and XcodeGen, then run `node jotkit/tests/apple-group.mjs --simulator-project`. Open the printed project in Xcode, choose the GroupCheck scheme and an iPhone simulator, then press Command-U. The generated project is simulator-only. Its local service can hold, reject or lose replies. No account or signing setup is required.

Run `node --test jotkit/tests/group.mjs` to compare the same models on native Rust and WebAssembly without opening a browser. See [session groups](jotkit/runtime/RESOURCES.md#session-groups) for the wire format and ownership rules.

## Try a save

Build the [editor](jotkit/tests/resources/edit.jot) with `node jotkit/tests/resources/lab.mjs --saves` and open `jotkit/build/save-lab/index.html`. Choose **Reject** and save a name to see how the form handles an error. **Hold reply** lets you edit again or switch accounts before a save completes. **Lose reply** simulates a successful update that needs a read to verify the outcome. The [service adapter](jotkit/README.md#run-service-writes) never resends a write automatically.

## Open a native Mac app

With macOS 14 or later, Xcode with Swift 6 and a matching native Rust toolchain, run

```sh
node jot.mjs init game --example pairs
node jot.mjs build game/main.jot --target mac-app --app-name "Make ten" --offline --persist --release -o build/game
open build/game/mac-app/main.app
```

Select 6 and 4. Quit and reopen the app. Press Undo. This preview saves the puzzle in Application Support. Leave off `--persist` for an in-memory model. Use `--target ios-sim-app` with the matching Rust simulator target for a separate iOS Simulator app. See [SwiftUI apps on a Mac](jotkit/README.md#swiftui-apps-on-a-mac) for details. Apple previews use ad hoc local signatures.

To check an unfinished Japanese text edit while two rows reverse, run these commands in zsh or bash on a Mac. The [test](jotkit/tests/appleComposition.swift) uses an unshown window and leaves the keyboard settings alone.

```sh
node jot.mjs build jotkit/examples/guests.jot --target static --offline -o build/guests
xcrun swiftc -target "$(uname -m)-apple-macosx14.0" -swift-version 6 -parse-as-library \
  -import-objc-header jotkit/host/jotkit.h \
  jotkit/apple/{JotModel,JotField,JotView,JotControls,JotCarousel,JotStyle}.swift \
  jotkit/tests/appleComposition.swift build/guests/libjot_guests.a -o build/guests/composition
build/guests/composition
```

## Edit live

Run `node jot.mjs dev score/main.jot --offline --port 0`. Open the local URL printed by the CLI. Add two, edit the words `Double is` in the document and save. The counter should still be two. A script change starts a new model. An invalid edit leaves the last successful screen visible while you fix the indicated line. Select **Inspect** to see its current IR. Stop the preview with Ctrl+C.

## Explore

- Run `node --test jotkit/tests/language.mjs` from this directory to compare [one Jot screen](jotkit/tests/language/core.jot) in native and WebAssembly builds. The check covers a counter, typed error recovery and integer overflow in both debug and release modes.
- `node jot.mjs init --list` shows the included examples. Use `node jot.mjs init puzzle --example pairs` and `node jot.mjs build puzzle/main.jot --target web --persist --out-dir build/puzzle --offline`. Open `build/puzzle/index.html`, choose 6 and 4, reload and press Undo. Persistence depends on browser storage being available.
- `node jot.mjs init delivery --example market` starts a shopping basket. In `delivery/main.jot`, reduce the free delivery threshold from 2000 cents to 1000. Add a bag of apples and check that delivery becomes free.
- `node jot.mjs init walks --example drawer` starts a filter sheet. Change `edge=end` to `edge=bottom` in the Jot file. Try `node jot.mjs init --list` for other [control examples](spec/CONTROLS.md). Customize the `.accent` rule at the end of the file with [Joss](spec/JOTSTYLE.md).
- `node jot.mjs init planner --example launch` starts a board with three connected views. Change the `credit` function to double the points for urgent tasks. Build with `node jot.mjs build planner/main.jot --target mac-app --app-name "Launch Board" --persist --offline --release` on macOS. Complete **Polish the board**, quit and reopen, then choose **Undo**.
- `node jot.mjs init form --example registration` starts a two-step sign-up form. Use a separate output directory such as `--out-dir build/form` when several projects have a `main.jot`.
- `node jot.mjs init workspace --example studio` creates an app with two in-memory stores. Run `node jot.mjs dev workspace/main.jot --offline --port 0`. Choose **Edit**, rename the workspace and open **Settings**. The name and banner share the same store.
- `node jot.mjs init shop --example basket` creates an app with two reusable controls and three shared JotScript modules. Run `node jot.mjs dev shop/main.jot --offline --port 0` and change the currency symbol in `shop/basket/money.jots`.
- `node jot.mjs fmt score/main.jot` previews markup formatting. Use `--write` to apply it.
- `node jot.mjs compile conformance/v06/scoreboard.jot --data conformance/v06/scoreboard.json` compiles a server template to IR. Add `--ir-version 0.5` to project it to the legacy protocol.

## What's included

The [JotScript guide](spec/JOTSCRIPT.md), [Jot guide](spec/EDITION-0.6.md) and [runtime reference](jotkit/README.md) describe this preview. Some sections refer to tests, adapters and source files in the full repository. Use `node jot.mjs` for the compiler commands shown there.

The CLI bundles Chokidar and Readdirp with licenses in `notices/`. In the offline edition, `jotkit/vendor/` contains the sources and license files for the Rust dependencies pinned in `jotkit/Cargo.lock`. If `doctor` does not report bundled dependencies, Cargo needs cached dependencies or an initial build without `--offline`. A toolchain and platform SDKs are separate. Build trusted projects only. Native execution was tested on Apple silicon macOS and the browser host in Chromium. Other platforms need separate testing.
