# JotKit local runtime

Each screen owns a Rust model. The same runtime crate builds for native targets and WebAssembly. A host renders a versioned Jot document, sends a typed interaction, and displays the next accepted document. No platform toolkit is required for the runtime itself.

## Native web command

The [Rust CLI and server](cli/README.md) support single-file previews, server-side
templates and complete web builds without a Node installation. Run the packaged
`./jot init hello` and `./jot dev hello/main.jot` to try a project with no other
tools installed. The TypeScript CLI below remains available for features such as
Apple packaging, migration and legacy editions.

Use [initial HTML and hydration](cli/README.md#render-initial-html-and-hydrate-it)
to ship working links before WebAssembly loads. Run `jot build main.jot --target web --prerender`
for a standalone page or use `--target wasm --prerender` for a custom host.

## Jot Voice

The [Jot Voice example](voice/README.md) uses one typed Jot view for an
on-device room, an offline browser file and a Rust server that pushes shared
UI updates. Optional Soniox sessions use the same checked screen format.
The local demo and test fixtures need no external account.

## Editable examples

The [Jot website](site/README.md) teaches state, list transformations, form validation, disabled controls and shared scoring in [five editable programs](site/README.md#follow-the-lessons). [Launch board](examples/launch.jot) lets you plan a release, filter by owner, edit tasks, compare points across views and undo the last six changes. It uses [Citrilith Luma](citrilith/README.md) for the site, examples and standalone downloads. The [bounded preview runtime](play/README.md) runs edits locally. Full builds compile JotScript to Rust.

See [Jot controls](../spec/CONTROLS.md) for editable examples, slots, styling hooks, drag and drop, overlays, notifications and navigation.

[Weekend Walks](examples/trails.jot) uses [Joss](../spec/JOTSTYLE.md) to highlight only the featured instance of a shared trail card. Choose a different walk, reopen a persisted build and use Undo. The shared [Jot Style Sheet](examples/trails/guide.joss) and the two component files are in [trails](examples/trails). The native CLI can create them with `./jot init walks --example trails`. Use `./jot dev walks/main.jot --target web` with Cargo and the WebAssembly target for the component build.

## Start a new app

Build the CLI with `npm run build --workspace jotlang`. The command in a checkout is `node packages/compiler/dist/jotl.mjs`. Its installed name is `jotlang`. The portable kit uses `node jot.mjs`.

```sh
node packages/compiler/dist/jotl.mjs doctor
node packages/compiler/dist/jotl.mjs init my-app --example registration
node packages/compiler/dist/jotl.mjs check my-app/main.jot
node packages/compiler/dist/jotl.mjs build my-app/main.jot --target web --release
```

Open `build/main/index.html`. Use `init --list` for the other starters. A new project has a strict local manifest, one screen, a short guide and a build-directory ignore rule. Existing nonempty directories are protected.

Run `npm run kit:jotkit -- ./build/Jot --vendor` to create a portable kit with the built CLI, runnable examples, versioned fixtures and pinned Cargo sources. Omit `--vendor` to use Cargo's ordinary cache. The kit includes no native binaries. The [quick start](tools/START.md) walks through the browser and native targets. `npm run test:kit` relocates a fresh kit, empties the build cache by using a new temporary directory and compares a native and WebAssembly interaction offline.

## Live local preview

Run `node packages/compiler/dist/jotl.mjs dev my-app/main.jot --port 0` and open the printed loopback URL. With a populated Cargo cache or vendored kit, add `--offline`. Stop it with Ctrl+C. The preview builds a real Wasm module on save. A markup edit retains the screen's own state if the script is unchanged and the new model accepts its snapshot. The preview watches each imported module and component. A script edit in any of those files starts fresh. A new Wasm module starts fresh stores. Form drafts outside the model, focus and selection are reset on remount. An invalid edit keeps the last successful app interactive and displays the compiler diagnostic. The inspector shows the current view, including field values. Use test data.

The preview serves only its fixed assets, the latest compiled module and build status on IPv4 loopback. It has no write endpoint. The phone and tablet controls vary the available layout width within your browser window. They do not simulate an operating system or replace device testing. The legacy HTML `serve` command remains separate.

## Share JotScript code

```sh
node packages/compiler/dist/jotl.mjs init shop --example basket
node packages/compiler/dist/jotl.mjs check shop/basket/money.jots
node packages/compiler/dist/jotl.mjs dev shop/main.jot --offline
```

Change the currency symbol in `shop/basket/money.jots`. The row prices and the subtotal use the same function. Edit the button text in `shop/basket/Adjust.jot` to update every quantity control. The row forwards each event to a single action in `shop/main.jot`. See [modules](../spec/JOTSCRIPT.md#modules) and [components](../spec/JOTSCRIPT.md#components) for complete examples.

## Build a screen

Use a Jot checkout with its npm workspace dependencies and a stable Rust toolchain. For WebAssembly, the Rust target `wasm32-unknown-unknown` must be installed. Run the following from the repository root.

```sh
npm run build --workspace jotlang
node packages/compiler/dist/jotl.mjs check jotkit/examples/pairs.jot
node packages/compiler/dist/jotl.mjs build jotkit/examples/pairs.jot --target all --out-dir jotkit/build/pairs
printf '%s\n' '{"op":"view"}' '{"op":"press","revision":0,"event":0}' '{"op":"press","revision":1,"event":6}' '{"op":"save"}' | jotkit/build/pairs/native
```

The first two presses match a six and a four. Six pairs become five. A fresh session can restore the object under `saved`. Activating Undo restores the two tiles and the original count. This is a standalone demonstration with its own rules and assets.

| Build target | Output in the generated directory |
| --- | --- |
| `rust` | A Rust crate, including `screen.rs` and a native trace runner source |
| `native` | Host library and native executable that reads newline-delimited JSON |
| `library` | Host dynamic library and `jotkit.h` |
| `static` | Host static archive and `jotkit.h` for linking a native application |
| `ios`, `ios-sim`, `android` | Static archive for one target architecture and `jotkit.h` |
| `mac-app`, `ios-sim-app` | Local SwiftUI application linked to the generated Rust screen. Requires macOS and Xcode. |
| `wasm` | The crate and `screen.wasm`, loadable through [the Wasm adapter](host/wasm.mjs) |
| `web` | The crate, `screen.wasm` and a standalone `index.html` with the model embedded |
| `all` | Host-native, Wasm and web together. Mobile cross-compilation is opt-in. |

Use `--release` for optimized output or `--offline` for cached Rust dependencies. The default output directory is `build/<screen>` under the current directory. Each generated crate references the CLI's bundled runtime by relative path. Keep the CLI and its `jotkit` directory together. An existing output directory needs the matching build marker. The preview derives the save schema from the source so a changed screen needs a fresh snapshot. Storage migration is an application concern.

```js
import { openModel } from './jotkit/host/wasm.mjs'
import { readFileSync } from 'node:fs'
const send = await openModel(readFileSync('jotkit/build/pairs/screen.wasm'))
console.log(send({ op: 'view' }))
send.close()
```

Use `npm run test:jotkit` to compile the example screens and compare native and WebAssembly responses, including an offline restore followed by Undo and 1,024 additional deterministic interactions. The [language preview](../spec/JOTSCRIPT.md) lists the supported subset.

Run `node --test jotkit/tests/language.mjs` for the small [language check](tests/language/core.jot). It compiles in debug and release modes, then compares the native and WebAssembly frames for a counter, typed error propagation and signed 32-bit integer wraparound. Build the compiler first in a source checkout. The developer kit includes the compiler.

## Try the examples offline

Run `npm run preview:jotkit` and open `jotkit/build/preview.html` in a browser. Each tab runs its own compiled WebAssembly module. The inspector shows the original Jot, generated Rust and live view document. Make ten stores its last accepted state locally when browser storage is available. The other examples keep their state in memory. Try Sign up to see a two-step typed submission, Guests to reorder a list of edited fields and Preferences to compare regex validation on input with numeric validation on submit.

Build just one browser app with

```sh
node packages/compiler/dist/jotl.mjs build jotkit/examples/pairs.jot --target web --release --persist
```

Open `build/pairs/index.html`. The default web build keeps the model in memory. `--persist` opts into storing the screen snapshot under a path-specific key in local storage. Only enable it for data appropriate for this device and origin. Some browsers restrict storage on local files. The page continues to run if saving is unavailable.

A missing key allows a fresh start. An empty, damaged or incompatible save, a denied read or a failed write pauses persistence for this mount. The user can keep editing in memory. Remount after recovery. An ordinary edit, Undo or in-app reset cannot overwrite the rejected bytes. When using browser Storage, the adapter compares the most recently observed bytes before writing. That catches an earlier change in another tab. It cannot serialize simultaneous writes. A custom adapter owns concurrency and migration. Use a transactional store when multiple writers are expected.

Use `storage:'local'` with a `storageKey` to let the host acquire browser storage only for an eligible screen. A denied getter is handled like a denied read. A custom storage object with `getItem` and `setItem` works as before. An optional `onStorageError(cause, issue)` callback receives the original error and a safe `{ code, message }` for the UI. The codes are `unavailable`, `quota`, `unreadable`, `incompatible`, `stale`, `save-too-large` and `snapshot`. Display `issue.message` instead of raw storage errors or saved bytes.

[The DOM adapter](host/dom.mjs) renders a subset of Jot using browser controls, including keyed updates, keyboard activation, bound fields, headings, lists, links, grids and flex layouts. The included theme is an example host theme. Applications embedding a model can pass `onEffect`, `onStorageError` and `onResponse` to `mount`. Use `describeError(error, node)` to translate typed validation failures to text. The adapter associates inline errors with fields, focuses the first invalid editable control and supports Enter inside forms. Call `dispose()` when removing the mounted tree. Pass `ownModel: true` to close the model with the tree, or manage `send.close()` yourself. The adapter needs a compiled, trusted local model.

In [Guests](examples/guests.jot), a keyed row can move while someone is composing text. The browser keeps the active editor attached. Only the final value reaches the current Rust field handle. A reset, account change or removal discards the pending editor. The browser ignores a form submission during composition. Submit again after committing the text.

## Native navigation on iOS

Start with [Fieldday Pocket](../examples/fieldday/pocket). Run `jot build examples/fieldday/pocket --target ios-sim-app --persist` from the repository root on a Mac set up for iOS. Its [manifest](../examples/fieldday/pocket/jotkit.jd) declares the native menu, destinations and Back actions. The [iOS guide](apple/README.md) covers the device project and the limits of the standalone host.

### Embedding in an existing SwiftUI app

For an iOS 17+ SwiftUI host, wrap one session in `JotNavigationStack` to opt in to the system navigation bar, Back button and interactive edge swipe. Keep route state and leave actions in Jot. The host maps the current document to an ordered list of destinations above the root and supplies the trailing toolbar content. Ordinary `JotScreen` hosts keep their inline controls.

```swift
JotNavigationStack(session: screen, title: "Program", replacing: ["mast"]) { root in
    let route = root.first { $0.tag == "main" }?.attrs["key"].text
    return route == "Desk"
        ? [JotDestination(id: "desk", title: "Organizer", back: "program")]
        : []
} controls: {
    if let button = screen.navigationButton("organize") {
        Button("Organizer", systemImage: "calendar") {
            if let current = screen.navigationButton("organize") { screen.press(current) }
        }.disabled(button.disabled)
    }
}
```

Use distinct, stable destination IDs. Each `back` names a unique Jot button part in the current document. The host resolves the button again at each step of a pop. Missing, ambiguous or disabled buttons prevent that step. The `replacing` set hides the corresponding inline parts in this stack only. The buttons remain in the document for dispatch. Include only parts that the native UI replaces.

[Live Fieldday](../examples/fieldday/live) opts into the [JotWire host](apple/JotWireApp.swift), which uses `JotNavigationHost` to append sign-out to a menu defined in [JotData](../examples/fieldday/live/jotkit.jd). Its [Jot screen](../examples/fieldday/live/main.jot) stores the origin and decides how to leave a draft.

## SwiftUI apps on a Mac

The optional SwiftUI adapter pairs the Citrilith Luma palette, raised buttons, pressed states and outlines with platform text styles, Dynamic Type, native fields, toggles and pickers. The system color scheme controls light and dark colors. An increased contrast setting strengthens outlines. The source model stays independent of this theme.

On macOS with Xcode, Swift 6 and a stable Rust toolchain, a generated application can use [the SwiftUI adapter](apple/JotView.swift). It links one static Rust screen and requires no server or embedded web view. Build from this checkout with

```sh
node packages/compiler/dist/jotl.mjs build jotkit/examples/pairs.jot --target mac-app --app-name "Make ten" --persist --release
open build/pairs/mac-app/pairs.app
```

Choose 6 and 4. Five pairs remain. Quit and reopen the app. Undo restores both tiles. The `--persist` flag opts into an atomic snapshot in the app's Application Support directory. Keep secrets out of the model. A path-based preview bundle ID separates different inputs with the same filename. Moving the source creates a new identity. An incompatible save starts a new screen with a warning. The original bytes stay in place while this session continues in memory.

For an Apple silicon simulator, install the `aarch64-apple-ios-sim` Rust target. On an Intel Mac, install `x86_64-apple-ios`. With one simulator already running, the following builds, installs and launches your local preview.

```sh
node packages/compiler/dist/jotl.mjs build jotkit/examples/pairs.jot --target ios-sim-app --app-name "Make ten" --persist --release
app=build/pairs/ios-sim-app/pairs.app
xcrun simctl install booted "$app"
xcrun simctl launch booted "$(plutil -extract CFBundleIdentifier raw "$app/Info.plist")"
```

The two commands target macOS 14+ and iOS Simulator 17+ respectively. The CLI applies and checks an ad hoc signature. Distribution signing and device provisioning are separate. For a device project, build with `--target ios`, add the archive and the Swift sources, and set the generated `jotkit.h` as the bridging header. To embed in an existing SwiftUI app, omit `JotApp.swift` and create a `JotSession` for `JotScreen(session:)` on the main actor. Supply `onEffect` to handle navigation and system requests.

The adapter supports the starter screens, keyed controls, typed choices, ordinary text and numeric edits, keyboard submission, validation focus, basic grids and responsive attributes. The host loads images from the app’s asset catalog, uses text input for dates and native pickers for radio groups, and supports a subset of spacing and layout rules. Unavailable assets fall back to their alternative text. The [macOS input test](tests/appleComposition.swift) uses an AppKit field editor to compose Japanese in either row of Guests during a reversal. Focus and unchanged text callbacks must leave the Rust revision alone. Remote image loading, advanced tracks, VoiceOver announcements, mobile keyboards and behavior on hardware still need work. Model calls, JSON decoding and optional snapshot writes are synchronous. Use small local models.

The [SwiftUI controls](apple/JotControls.swift) support edge, floating and full drawers. A bottom drawer uses the system sheet on iOS. Tabs can use a segmented picker, underline, pills or tiles. The [carousel](apple/JotCarousel.swift) supports four matched image viewers. Set `fullscreen` for the default or choose `viewer=full`, `viewer=lightbox`, `viewer=filmstrip` or `viewer=details`. A picture can come from `image [src="OpalCove" alt="A sailboat below the cliffs"]` in your own Xcode asset catalog or from a card’s cover mapping below. Help text uses system tooltips and accessibility hints. Keep essential instructions visible. The move grip offers a process-local drag and a popover with compatible destinations. The app can pass a pure `upgrade` function to `JotSession` to migrate a known snapshot before Rust checks it. If restoration fails, the previous file stays intact and new changes stay in memory.

For decorative artwork, give a Jot element a public `part` and let the SwiftUI host choose a local asset. In this example the card uses `part="cove"` and the distance text uses `part="length"`.

```swift
let art = JotDecorations(
    covers: ["cove": "OpalCove"],
    symbols: ["length": "figure.walk"],
    triggers: ["drawer": "line.3.horizontal.decrease.circle"]
)
JotScreen(session: session).environment(\.jotDecorations, art)
```

Use `marks` for small images beside headings, `covers` for cards and tab panels, and `thumbnails` for compact card rows. The names refer to assets bundled with the app. Symbols and trigger icons use system names. A decoration is hidden from accessibility. Keep the meaningful title or description in Jot. With no mapping, the ordinary text and controls remain.

A document’s `>> meta [theme=juniper]` selects the same palette in SwiftUI and the web host. A host can also set `paletteField` in `JotDecorations` to the public part name of a select field to try palettes at runtime. After editing the shared color tokens, run `node jotkit/tools/apple-palette.mjs --write` and check the generated colors into source control. The app doesn’t load CSS at runtime.

Run `npm run test:apple` to exercise the Swift bridge against 23 compiled models, including all twelve component examples, and verify local app packaging. Add `-- --controls --simulator` to activate native buttons in an offscreen Mac test window, round-trip a local drag through `NSItemProvider` and verify a Simulator build. These tests do not boot a simulator.

## Native embedding

The [C header](host/jotkit.h) declares a byte-oriented ABI shared across targets. The host loads a single screen library and can open multiple independent instances. The [Dart transport](../flutter/jotl_flutter/lib/native.dart) uses `dart:ffi` with no allocator dependency. Use `JotNative.open(path)` for a trusted dynamic library or `JotNative.linked()` when the symbols are exported by the executable. Call `close()` on disposal. Run `dart jotkit/tests/native.dart` after `npm run test:jotkit` to exercise the Dart bridge against the compiled examples. The [Flutter integration](../flutter/jotl_flutter/README.md#local-jotkit-preview) has a local controller, a view and widget tests that load the actual host libraries.

To exercise the C interface with a statically linked counter on macOS, run

```sh
node packages/compiler/dist/jotl.mjs build jotkit/examples/counter.jot --target static --release -o jotkit/build/counter
cc -std=c11 -Ijotkit/build/counter jotkit/tests/abi.c jotkit/build/counter/libjot_counter.a -o jotkit/build/counter/check-abi
jotkit/build/counter/check-abi
```

The archive owns the six symbols in the header. Link one generated screen library per executable for this preview. Independent handles of the same library have separate state. On Linux, append the system libraries required by the Rust toolchain when linking, such as `-ldl -lpthread -lm`.

For mobile targets install the corresponding Rust standard library and build the static archive for each architecture. For example, with the ARM64 targets installed, run

```sh
node packages/compiler/dist/jotl.mjs build jotkit/examples/pairs.jot --target ios --release
node packages/compiler/dist/jotl.mjs build jotkit/examples/pairs.jot --target ios-sim --release
node packages/compiler/dist/jotl.mjs build jotkit/examples/pairs.jot --target android --release
```

Each archive name contains its Rust target triple. The default architecture is `arm64`. iOS Simulator also accepts `--arch x86_64`. Android also accepts `--arch armv7`, `--arch x86` or `--arch x86_64`. An Android app needs a native linker step for the target ABI. These commands produce libraries only. Signing, device startup, keyboard, accessibility and app lifecycle require separate platform testing.

## Provide screen inputs

Use [a root props block](../spec/JOTSCRIPT.md#host-inputs-on-a-screen) when the host knows the data, for example an authoritative score or the confirmed value of a shared resource. The first view has `needsProps: true` and no live controls until the host supplies a complete set. For account screens, establish the owner first. The signed-out view always takes precedence.

```js
const board = { round: 1, players: [{ id: 1, name: 'Amber', score: 10 }] }
const updated = app.replaceProps(board, app.value.revision)
if (!updated.ok) console.error(updated.error.code)
```

- On the web use `app.replaceProps(values, revision)` on the result of `mount`. In Swift use `session.replaceProps(values, revision: revision)`. Both default to the current frame for immediate updates.
- In Rust call `root.replace_props(revision, values)`. To batch several screens use `screen.replace_props(values)` inside each `prepare_update` closure and commit only after every screen validates.
- Check a delayed reply against the operation that started it. A revision is a frame check. It cannot identify which network operation or user produced a reply. A host with a resource cache can verify its token first and then apply accepted data at the latest revision in a synchronous batch.

The [typed scoreboard](tests/resources/board.jot) derives points from the player list. Its [integration tests](tests/resources.mjs) exercise replacement, nullable fields, edits, stale messages, duplicate IDs and snapshot isolation. A replacement has no write access to action handlers, local state or stores. Restoring a snapshot preserves the live inputs. A screen remount, identity change or reset discards them. Screens without a props block reject `props` with `no-props`.

## Share data across screens

Use a [session group](runtime/RESOURCES.md#session-groups) for several compiled screens with one signed-in owner. [Home](tests/resources/home.jot), [Profile](tests/resources/edit.jot) and [Settings](tests/resources/settings.jot) import [the same account store](tests/resources/feed.jots). Only the host may change accounts. All three receive the confirmed result of one save. Local edits and errors stay in their own screens.

```sh
node jotkit/tests/resources/lab.mjs --session
node --test jotkit/tests/group.mjs
```

Open `jotkit/build/session-release/index.html` for the standalone simulation. In a source checkout with the Rust CLI build prerequisites installed, `cargo run --locked --manifest-path jotkit/cli/Cargo.toml --example account -- jotkit/build/session-release/http.html` serves the same models against a disposable loopback service. Open the printed address. Stop the process to discard the service data. The two accounts are fixtures and the service performs no authentication.

```js
import { mountGroup } from './host/dom.mjs'
const app = mountGroup({ home, profile, settings }, send, { load, write })
app.changeSession(true)
```

Here `home`, `profile` and `settings` are separate DOM elements. `send` is an open group model and the app supplies the service methods described below. Call `app.changeSession(false)` on logout and `app.dispose()` before removing the elements. With `ownModel:true`, disposal also closes the model. Each frame lists pending calls once. A rejected form submission reports its own error under `screens.profile`.

Run `node jotkit/tests/apple-group.mjs` on a Mac with Xcode and Swift 6. Append `--simulator-project` with XcodeGen and the Rust Simulator target installed to create the iOS UI test project. Run the GroupCheck scheme’s tests on an iPhone simulator.

On Apple platforms, link the group static library and keep one `JotSessionGroup` in the authenticated workspace. Each child is a regular `JotSession`. The [SwiftUI test](tests/appleGroupWindow.swift) mounts all three together. The [service test](tests/appleGroup.swift) uses deterministic async replies and holds a save open while the user types.

```swift
let account = try JotSessionGroup(load: load, write: write)
account.changeSession(active: true)
// When rendering a route in a SwiftUI view
if let profile = account["profile"] {
    JotScreen(session: profile)
}
```

The host supplies `load` and `write`. Use `account.changeSession(active: false)` before releasing the group or discarding credentials. Keep the group alive while using its children. A child cannot issue further operations once the group is released. Each screen's bindings are scoped to its own window and account lifetime. The host can omit the adapters and complete each item in `pendingReads` and `pendingWrites` manually. Private screens do not write a shared snapshot to disk.

### Manual cache ownership

A Rust host can keep one [resource cache](runtime/RESOURCES.md) per store and loader. Mounted screens share a single pending read per key. A confirmed save replaces the cached value. Late results, including replies from before logout, are ignored. Use `Session::prepare_update` to validate several screens before publishing their frames together.

The [profile trace](tests/resources/trace.rs) drives three independent mounts of a [compiled Jot view](tests/resources/account.jot). It exercises the real editor and button events with a deterministic service. The host still manages the I/O, subscription graph and authentication. The new lifecycle request changes the in-memory owner. It makes no network request.

For an editor that accepts another change while saving, opt into [queued optimistic edits](runtime/RESOURCES.md#preview-overlapping-edits). The Rust store applies each patch to its last confirmed value. Only one request per key is active. A rejection removes the affected patch, and a lost response requires reconciliation before the next request. The default cache continues to wait for confirmation.

## Run service reads

Map a [contract](tests/resources/api.json) in [jotkit.json](tests/resources/jotkit.json). The [JotScript store](tests/resources/feed.jots) declares reads and the [screen](tests/resources/feed.jot) chooses where loading, refreshing and typed failures appear. The host authenticates the user and provides the service. A contract supplies types and method names without opening a network connection.

```js
const app = mount(element, send, {
  async load({ method, args }, signal) {
    switch (method) {
      case 'app/api.getCurrentUser': return { value: await profile.current(signal) }
      case 'app/api.notifications': return { value: await profile.notices(args[0], signal) }
      case 'app/api.activity': return { value: await profile.activity(args[0], signal) }
      default: throw new Error('Unknown method')
    }
  },
})
app.changeSession(true)
```

The application supplies `profile` in this example. Allow only known methods. Return `{ error: { code: 'offline', message: 'Try again later.' } }` for a declared `ApiError`. A thrown exception or malformed reply gives a generic host warning. `app.retryLoads()` retries those failures. `app.refresh('account.user')` revalidates an active resource. A canceled call receives an aborted signal and cannot update the screen even if the adapter ignores cancellation.

On Apple platforms, create a `JotSession(load: ...)` with an async closure receiving a `JotRead`. Return `.value` or `.error` with the corresponding `JotValue`. The session owns one task per active request. It cancels obsolete tasks. Use `session.refresh("account.user")` to reload. A manual adapter can omit the loader, observe `pendingReads` and call `complete(_:with:)` on the originating session.

A committed frame's optional `reads` array contains **all** pending calls. Each entry has `request` (an opaque string), `resource` (such as `account.user`), `method` and `args`. Begin work once for each new request. Cancel work that has disappeared. Keep handles separate even when their strings match. Match replies to an active operation on its original handle. A form edit can advance the frame revision without invalidating a pending call. A new account invalidates private calls. Never persist or reuse request IDs.

## Run service writes

Use the [profile editor](tests/resources/edit.jot) with its [JotScript store](tests/resources/feed.jots) and a trusted service. Pass both callbacks to `mount`. Here `load` is the read adapter above. The application supplies `profile.rename`.

```js
const app = mount(element, send, {
  load,
  async write({method, args}, signal) {
    if (method !== 'app/api.updateUser') throw new Error('Unknown write')
    const result = await profile.rename(args[0].name, signal)
    if (result.rejected) return {error:result.error}
    if (result.confirmed) return {value:result.user}
    return {uncertain:true}
  },
})
app.changeSession(true)
```

A response contains exactly one of `value`, `error` or `uncertain:true`. Only send a typed error when the operation definitely failed. Its message can be visible to the user. A thrown exception, malformed response or wrong subject triggers a reconciliation read. The host never retries a write automatically. Optional `onWriteError(cause, request)` receives unexpected adapter failures for local diagnostics. The request metadata omits the arguments.

On Apple platforms, pass `write:` to `JotSession(load:write:)`. A `JotWrite` exposes `resource`, `method`, `arguments` and `id`. Return `JotWriteReply.value`, `.error` or `.uncertain`. The session cancels obsolete tasks. A manual adapter can observe `pendingWrites` and call `complete(_:with:)`.

The frame's optional `writes` array uses the same shape as `reads`. Execute each operation once per handle and request. Later frames may list the same pending operation while the user types. The runtime fences stale reads and checks subject and schema. A typed save failure reaches the editor's `catch` or the response's separate `actionError`. A read boundary handles read failures only. An interrupted write needs a fresh read before another save. The host must invalidate credentials when the account changes. A local token alone cannot prevent a remote duplicate after a process crash.

## Offline edits and interrupted writes

For apps with an idempotent service, the [JotWire preview](runtime/OBSERVATIONS.md#connect-a-screen) shares queue and receipt decisions between native Rust and WebAssembly. Use `export_wire_group!` to bind a screen to its policy. The browser's `connectWire` adapter and Swift's `JotWireOutbox` use the same compiled endpoint. [Fieldday](../examples/fieldday/live) demonstrates an explicit offline save, conflict review, and recovery when the server committed a change but its reply was lost.

To [call JotWire from JotScript](runtime/OBSERVATIONS.md#call-jotwire-from-jotscript), import `{ wire }` from `"jot/wire"`. Synchronous screen actions can draft, enqueue, discard or leave an editor. The browser's `onIntent` and Swift's `bindWire` route each accepted request to a handler for its screen and session resource. Screen actions and derived values can [read connectivity, pending changes and sync errors](runtime/OBSERVATIONS.md#read-delivery-status). Use `wire.conflicts` and `wire.resolve` for [three-way review](runtime/OBSERVATIONS.md#review-concurrent-edits).

## Account lifetime

A screen using a [session store](tests/resources/owner.jots) starts signed out. No private view is rendered until a trusted host establishes the session. A normal screen without a session store keeps its existing behavior. The same signal works on the native transport and WebAssembly.

- On the web, call `app.changeSession(true)` on the handle returned by `mount` after successful authentication. Use `app.changeSession(false)` on logout or revocation.
- In Swift, call `session.changeSession(active: true)` or `session.changeSession(active: false)` on `JotSession`.
- With Rust, call `root.request(json!({"op":"session","revision":root.revision(),"active":true}))`. Keep the lifecycle signal inside the authenticated host. It carries no credential or user ID. An action in markup cannot issue it.

A new start always creates a new owner. Its frames include `session.active` and a per-handle `session.generation`. The signed-out generation is null. It is a display lifetime, never proof of authentication. A stale command cannot replace a newer account. If the replacement fails to render, the reply includes a signed-out view with `session-start-failed`. Dispose old controls and present that safe frame even though `ok` is false.

A Rust host can bind its resources to `root.session_scope()`. The scope expires before account replacement, logout or reset and on root destruction. The host must still clear private service data, stop unnecessary work and revoke credentials. The generic `save` and `restore` operations do not partition snapshots by account, so account screens reject both. The web and Swift hosts skip shared persistence on these screens.

## Verify the runtime

From the repository root, run these commands with a recent stable Rust toolchain.

```sh
cargo test --locked --manifest-path jotkit/Cargo.toml
cargo clippy --locked --manifest-path jotkit/Cargo.toml --all-targets -- -D warnings
```

[The integration tests](runtime/tests/session.rs) implement a model using Rust alone. An action receives the argument snapshot attached to the pressed control. A stale event or disabled control fails before the handler can run. The runtime builds a complete candidate view before changing the mounted model. Invalid keys and application failures leave the prior model, view and revision intact. The transaction covers owned model data. External side effects cannot be undone by copying the model.

## Local host protocol

A native trace runner reads and writes a single JSON value per line. The WebAssembly and C interfaces carry the same UTF-8 values.

| Request | Behavior |
| --- | --- |
| `{"op":"view"}` | Read the mounted document and revision. |
| `{"op":"press","revision":0,"event":0}` | Activate the current `on.press.event` or `on.dismiss.event` handle. |
| `{"op":"drop","revision":0,"source":0,"target":1}` | Match `drag.id` to `drop.id` in this frame and append the original typed value to the drop action. The host sends only the handles. |
| `{"op":"page","revision":0,"pager":0,"page":2}` | Select a one-based page using the control’s `pager` handle. Binding and change handler commit together. |
| `{"op":"edit","revision":0,"field":0,"value":"Ada"}` | Update a field draft and its writable binding, if present. The field handle lives on the field node. |
| `{"op":"focus","revision":0,"field":0}` | Send an explicit field focus event. |
| `{"op":"blur","revision":0,"field":0}` | Complete a pending change and apply the blur validation policy. |
| `{"op":"submit","revision":0,"form":0}` | Request normal submission from the keyboard using the mounted form handle. |
| `{"op":"refresh","resource":"account.user","revision":2}` | Revalidate an active read. An existing flight continues. |
| `{"op":"resolve","request":"1","value":{"id":"a","name":"Sam"}}` | Complete a pending read with its declared success value. |
| `{"op":"reject","request":"1","error":{"code":"offline","message":"Try again."}}` | Complete it with a typed failure. An accepted failure is a successful frame update. |
| `{"op":"confirm","request":"4","value":{"id":"s","name":"Sam"}}` | Accept the complete write response with the same subject and continue the originating action. |
| `{"op":"decline","request":"4","error":{"code":"taken","message":"Name taken."}}` | Report a known rejection to the caller and keep the last good value. |
| `{"op":"uncertain","request":"4"}` | Reconcile an unknown outcome. Never repeat the save silently. |
| `{"op":"save"}` | Return a versioned screen snapshot. Stores and unbound drafts are excluded. The host controls storage. |
| `{"op":"restore","saved":{…}}` | Restore a compatible snapshot after checking the candidate view. Live stores keep their current values. |
| `{"op":"props","revision":0,"values":{"round":1,"players":[]}}` | Replace all declared host inputs. Compatible drafts and local state survive. |
| `{"op":"remount"}` | Start a fresh screen including screen stores and form drafts. Keep app and active session stores. |
| `{"op":"session","revision":0,"active":true}` | Begin or replace an account. Use false to end it. Preserve only app stores. |
| `{"op":"reset"}` | Reset the whole application including stores. |

A successful response has `ok: true` and a revision. A failed response has `ok: false` and a structured error. Focus and blur that only change validation feedback keep the same revision and control handles. A handler that can change the model produces a fresh frame. Revision-bound handles are ephemeral and must never be persisted. Applications can opt into storage of a snapshot. Do not persist secrets. Model schema identifiers must change with incompatible state layouts. The application can implement `Model::validate` for invariants that field types cannot express.

### Forms

Each mounted form has a `form` handle. Its enabled controls can request `form.submit`, `form.reset` and `form.cancel`. A form can provide its own submit and cancel handlers. A missing handler returns the operation as a host effect. Reset is local. It releases hidden values, restores bound initial values and clears interaction history. On cancel the handler or host owns the navigation and draft policy.

Enabled named fields participate, including read-only values and unchecked boxes. `name="guests[]"` collects values in visible order. An active empty group is encoded in the form's `attrs.collections`. A missing or fully disabled group contributes no property. A named `persist` field retains its draft when a step disappears. Unmounting its form, resetting the model or restoring a model snapshot ends that in-memory retention. A writable `bind` cell is ordinary app state and can be saved with the model.

A retained field still participates in validation while hidden. For a multi-step form that submits on each step, keep completed earlier inputs with `persist`. Use a binding without `persist` for a later input that must leave the submission when going back. The [registration example](examples/registration.jot) demonstrates both. An unfinished team name cannot block the user from returning to the step where they can correct it. Its model bindings are included in any explicitly requested model snapshot.

The default `adaptive` timing waits for an edited field to lose focus, then rechecks each edit while an error is visible. `input`, `blur` and `submit` override that behavior. A form supplies the inherited timing, and a field's setting wins. An invalid submission returns `ok: false` with `error.code = "validation"`, a new view and revision, and a `focus` field handle when an editable invalid field is visible. Render that view, present each field's `error`, and use the new revision. Keep the form mounted. A failed application action leaves the prior view and revision intact.

The built-in rules cover required values, typed options, grapheme limits, numeric ranges and steps, and ordinary email, date and URL shape checks. These checks assist editing. Services still validate their own inputs. A Rust host using `pattern` must enable the `patterns` Cargo feature. Patterns use Rust regex syntax and match the complete string. An unavailable or invalid rule raises an explicit fault.

### Native buffers

Check that `jot_abi()` returns `1`. Call `jot_open()` for a nonzero model handle. For each request, call `jot_prepare(handle, length)` to reserve up to 8 MiB. A null pointer means the request was refused. Copy exactly that many bytes into the returned buffer. Call `jot_send(handle)` once to obtain the response pointer, then `jot_size(handle)` for its byte length. Copy the bytes before preparing another request. Refresh WebAssembly memory views after calls that can grow memory.

Serialize the full exchange on a single handle, including buffer copies and `jot_close(handle)`. Handles can move between threads. Separate handles can be used concurrently. The runtime owns all returned memory. Close each handle when its screen is disposed. Closing an already closed handle is harmless. The ABI number, document IR version and saved model schema are independent.

The runtime supports local button dispatch, field edits, form commands, error reporting and explicit snapshots. Navigation and other system actions are reported to the host as an effect. A platform adapter is responsible for enacting effects, rendering, accessibility, local storage and lifecycle notifications. Cross-compiling the library alone does not verify a packaged application on a device.
