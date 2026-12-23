# The native Jot command

This preview includes a native Rust command, a compiler and an HTTP server. The
compiler uses a bundled copy of the existing Jot 0.6 front end in QuickJS. The
server uses Axum. You can start a project, check a file, run a single-screen
preview and serve a data-backed page without installing Node, npm, Bun or Rust.
The complete app compiler calls Cargo to build generated Rust.

## Build for iOS

The native command carries the [Apple host](../apple/README.md). Run `jot build --target ios-sim-app --persist` in a local project to get `build/ios-sim-app/JotApp.app`. Use `jot build --target ios-project --persist` for a physical device project at `build/ios-project/JotApp.xcodeproj`. Both use Cargo and Apple's tools. Neither command launches an app, installs on a device, signs into an account or submits a build.

For the [multi-user Fieldday example](../../examples/fieldday/live), run `jot build . --target ios-sim-app --release --wire-policy policy.rs` inside the app directory. This explicitly compiles trusted Rust code. The [JotWire adapter](../apple/README.md#live-apps-with-jotwire) handles its own scoped storage, so omit `--persist`. Only the simulator shares the Mac's loopback server.

For a phone, use `jot build . -t ios-project --release --wire-policy policy.rs --wire-origin https://events.example.org`. This replaces the demo transport for that build only. The origin must have a lowercase host and optional nonzero port, without a trailing slash, credentials, query or fragment. System certificate trust is the default. For a private test server add `--wire-ca root.pem` with a single public CA certificate. Only this connection uses that CA. Neither flag loads a password. See [Fieldday HTTPS setup](../../examples/fieldday/live/README.md#connect-a-phone-and-browser-over-https).

### Password AutoFill and Associated Domains

JotKit can generate the iOS Associated Domains entitlement and the website's matching password association document. Add the following block under the root of `jotkit.jd`. Use the same keys in `jotkit.json` if that is your manifest.

```jd
  # ios
    bundleId: "org.example.events"
    appIdPrefix: "ABCDE12345"
    > associatedDomains | "webcredentials:events.example.org"
```

Use the app's registered bundle identifier and replace the example prefix with the first component of Apple's signed `application-identifier`. This can differ from the team ID. For JotWire apps, omit `ios.bundleId` to inherit `wire.bundleId`. If you specify both, they must match. The Jot storage key `appId` is unrelated.

Run `jot check .` and build the iOS project as above. Under `build/ios-project/JotAssociatedDomains/` you will find two generated files.

* `JotApp.entitlements` is already connected to the target through `CODE_SIGN_ENTITLEMENTS`. Sign with a team and provisioning profile that [enable the Associated Domains capability](https://developer.apple.com/help/account/identifiers/enable-app-capabilities). Check that the signed app's identifier matches the one printed by Jot.
* `website/.well-known/apple-app-site-association` contains the public app identifier. Serve it on each listed website over HTTPS as JSON without a redirect or sign-in. If the website has an existing file, merge the entry into `webcredentials.apps` and preserve other apps and services. Jot leaves publishing to the website owner. See [Apple's website verification guide](https://developer.apple.com/documentation/xcode/supporting-associated-domains).

The current option supports exact lowercase DNS hosts with the `webcredentials:` service. List multiple hosts as separate array items. IPs, ports, wildcards, URLs, duplicates and other services fail validation. For a private development website, [Apple's developer mode](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.developer.associated-domains) supports an explicit `?mode=developer` suffix with a development profile and a device opted into Associated Domains Development. Use the ordinary host for distribution.

The domain list comes only from the local manifest. JotWire server updates and `--wire-origin` cannot add domains. Removing the `ios` block and rebuilding removes unmodified generated files and the generated signing setting. Keep website edits outside that generated folder. The simulator carries simulated entitlements. A signed phone and verified website are needed to test real password suggestions.

## Start a project

Run `jot init` in your terminal. The wizard asks for a folder and a display name, offers templates and examples, then lists the files it will add. Press Enter to accept a default. Type `:quit` to cancel. You can enter a path beginning with `~/` at the folder prompt. If project files conflict, `jot init` lets you choose a different folder and keeps your project name and starter. Press Enter at that retry prompt to cancel. The CLI checks the generated entry and test structure. It leaves the server stopped until you run the printed command.

| Goal | Command |
| --- | --- |
| Set up this folder | `jot init .` |
| Inspect the plan without writing | `jot init . --template components --dry-run` |
| Create a working checklist | `jot init weekend --template app --name "Weekend plan"` |
| Split that app into Jot, JotScript and Joss | `jot init weekend-ui --template components` |
| Start with one heading | `jot init hello --template blank` |
| Explore a small game | `jot init match --example pairs` |
| Build a native festival planner | `jot init festival --example pocket` |
| List the examples | `jot init --list` |

**Fresh projects.** The default App starter includes a checklist. Each new project gets `main.jot`, a strict `jotkit.jd` with a fresh local app ID, a JD test under `tests/`, a guide and an ignore rule for `/build/`. The Components starter also includes `components/TaskRow.jot`, `logic/tasks.jots` and `styles/app.joss`. Inside the project run `jot check` and `jot dev`. Components and the Trails example use `jot dev --target web` and `jot build --target web`. Setup checks for Rust, Cargo and the WebAssembly target when needed. It never installs them or opens a browser.

**Choosing a folder.** The wizard suggests `.` in an empty directory, a fresh repository or a Jot project. In a busy directory or your home folder it suggests an unused subfolder such as `my-app`. Type `.` to choose the current folder explicitly. Existing Git history, README files and ignore rules stay in place. In a fresh project with a README, the guide uses `JOT-START.md` if available.

**Existing screens.** Run `jot init --dry-run` to see the plan, then `jot init` without a starter. It checks an existing `main.jot`. A standalone screen can gain a local manifest. A configured project keeps its settings and app ID, including a legacy `jotkit.json`. If the screen exactly matches a bundled starter, setup can restore missing companion files and tests. It leaves custom code alone. If a project uses a different entry file, check that file directly. To deliberately add `main.jot` to a compatible local project, select a template or example.

**Scripts.** Use `jot init path --yes` to accept defaults or specify a folder and `--template` or `--example`. Without a terminal, a busy directory requires an explicit path or `--yes`. Use `--interactive` for prompts on standard input. Piping `jot init --list` produces one example name per line.

## Project files

New projects use `jotkit.jd` by default. Existing `jotkit.json` projects continue to work. Keep one per directory. Quote the edition as `"0.6"` and keep each manifest self-contained. JotData imports and references are available in ordinary data files.

```jd
>> jotkit
  edition: "0.6"
  profile: local
  strict: true
```

Use `jot check` on a Jot screen (`.jot`), JotScript module (`.jots`), Joss stylesheet (`.joss`) or JotData document (`.jd`). The old `.jotstyle` extension remains readable. For a template, `--data` accepts JSON or JD. Workspaces, package imports and the `jot add` command are still proposals.

### Run interaction tests

`jot test` runs [headless JD scenarios](TESTING.md) against the compiled local screen. The default app starter includes a checklist test. Use `jot test --case tests/checklist.test.jd --json` for a single case. This build uses Rust and Cargo. A prebuilt native test host can run without them.

### Check results in other tools

```sh
jot check main.jot --json
jot check input.jd --json
jot check main.jot --data input.jd --json
```

The native CLI and `jotlang check --json` emit a JSON array on standard output. A successful check with no messages returns `[]`. Warnings exit with status 0 by default. An error exits with status 1. Invalid command usage can still produce a usage error on standard error.

Each diagnostic includes `code`, `severity`, `message`, `line`, `column`, `endLine` and `endColumn`. A diagnostic may include a `hint` and the affected `file`. Locations start at one, and the end is exclusive. JD errors point to the start of the affected line. An imported JD error identifies the imported file. Editor diagnostics use zero-based ranges and can link to that file.

For a screen, try `jot check --ux`. Add `--deny-warnings` to make warnings exit with status 1, including in `--json` mode. These switches belong to the standalone command. Use `jot check --ux --deny-warnings` for a build check. The [loading guide](../host/LOADING.md) explains the checks and their limits.

A template check without data verifies the source and its declarations. Pass a sample explicitly to exercise data-dependent checks. Checking a JD file alone permits concrete cycles. Passing it as template data also requires conversion to a JSON tree.

## Check the toolchain and review edits

```sh
jot doctor
jot init --list
jot fmt main.jot --check
jot inspect main.jot
jot review before/main.jot after/main.jot --json
```

`jot doctor --json` reports local compiler and target availability. Missing Rust or Cargo returns status 1. Previews, checks and review still work. The doctor does not build an app, fetch dependencies or certify a device.

`jot fmt` prints the formatted 0.6 source. Pass `--check` to fail on differences or `--write` to update a regular file. A standalone file needs `--edition 0.6`. The formatter will leave syntax errors for you to fix.

[Inspect a screen or compare two versions](../tools/REVIEW.md) with their own project settings and imports. Use `--data` for a shared template sample, or pair `--before-data` with `--after-data`.

## Try the Mac preview

For local screens with resource boundaries, try [automatic loading layouts](../host/LOADING.md) with `jot build --target web --skeletons`. Supply a loader for the service calls in the host. A custom `~> loading:` branch takes precedence.

Use the included `./jot` executable in the extracted folder. macOS also ships
an unrelated `/usr/bin/jot`. No system files or shell settings need to change.

```sh
./jot init hello --example pairs
./jot check hello/main.jot
./jot dev hello/main.jot
```

Open the printed URL. Tap **6**, then **4**, and try **Undo**. Change the
heading in `hello/main.jot` and save. The server keeps the last working page
if a build fails. Compatible edits keep the model and the attached DOM.
Press Control-C to stop. The server listens only on this computer.

### Generate an API reference

```sh
./jot docs hello
./jot docs hello/main.jot -o my-reference
./jot docs trails/trails/Walk.jots -o walk-reference
```

Run the third command after `./jot init trails --example trails`. A folder uses `main.jot`. With no argument the current folder is used. The main screen writes to `build/docs` next to the source. A different file gets its own subfolder named after the file. Use a new directory for `-o`. Documentation and application builds have separate ownership markers.

Open `index.html` for the searchable reference. It works offline and supports direct links without JavaScript. `API.md` contains the same declarations in Markdown. `api.json` contains the versioned declaration tree, relative filenames, one-based source positions, inferred signatures and descriptions. These files are for developers. They include private declaration names and comments. Check them before sharing.

The compiler checks the entry and follows local imports. A shared declaration appears in its own file. The command skips unrelated files, styles and service schemas. An individual `.jots` entry requires local JotScript. The command never runs app code, reads runtime state or copies initializers and function bodies. A type error leaves the last successful reference in place. No Cargo installation is needed for this command.

```jot
%% Undo the last matched pair or cancel the selection.
%% @example > button [on.press=@undo]: Undo <
action undo() {
  % Update the board here.
}
```

Use the same `%`, `%{ … }%` and `%%` comments in markup and JotScript. See [the documentation tags](../../spec/EDITION-0.6.md#comments-and-generated-documentation) and the [Pairs starter](../examples/pairs.jot) for working examples.

### Keep state while editing

With `jot dev`, type in a bound field or change a counter. Edit a heading or
action in the source. The browser starts the new code in a separate instance,
checks that it can restore the current state and paints the new view through
the same host. The snapshot stays in this tab's memory. Hot reload sends
no form data to the loopback server and does not enable persistent storage.

The preview interpreter checks its typed layout. `jot dev --target web` can
also transfer a plain screen's state between compiled builds when its layout
matches. The compiled `--persist` path keeps the stricter full-source schema.
On an incompatible edit the previous screen stays active with a notice.
Undo the incompatible edit to resume, or reload when ready for a fresh model.
State initializers for compatible fields do not run again on the restored
state. Reload to try a new initial value.

This first version pauses during input composition. Finish unsaved work
before a manual reload. Edited forms, password controls, open dialogs,
host inputs, private sessions, pending services and compiled state outside
the root snapshot can prevent a swap. Document pages and custom HTML
shells use ordinary reloads. `jot build` and `jot serve` omit the development
bridge. A running dev server only offers its latest compiled model via
`/_jot/update` and build status via `/_jot/status`.

## Start with a control

Use the name of a component as a starter project. The Jot file and project settings are yours to edit. Change the `.accent` rule at the end of the starter to customize the controls. See [Joss](spec/JOTSTYLE.md) for colors, spacing and public parts.

```sh
./jot init walks --example pagination
./jot dev walks/main.jot
```

Change `let size = 2` to `let size = 3`. The pager and the visible results both follow. Other starters include `accordion`, `breadcrumbs`, `carousel`, `dialog`, `disclosure`, `drag`, `drawer`, `popover`, `tabs`, `toast` and `tooltip`.

The gallery bundles an example theme, including the three illustrated landscapes. Starting from a Jot source file uses the default Citrilith theme. Choose **Save web app** in the gallery to include its example-specific artwork.

## Try the tutorial projects

Start with the basket to see how an item change feeds a subtotal and a delivery
rule. Use the board to see how one change affects several views.

```sh
./jot init basket --example market
./jot init launch --example launch
./jot dev launch/main.jot
```

Complete **Polish the board**, choose **Team**, then **Activity** and **Undo**.
The total goes from 9 to 12 points and back. In `launch/main.jot`, change the
body of `credit` to double the points for urgent work. Both the board and
each teammate use this same pure function. Try adding a task with a duplicate
title to see why the submit action has not run.

To keep a shareable copy of a small example, run the following commands.

```sh
./jot build hello/main.jot --target preview
./jot serve build/main/index.html
```

The generated HTML also opens directly in a browser with WebAssembly and
JavaScript enabled. The preview includes the source model and a bounded Rust
interpreter. Keep secrets out of anything shipped to a browser.

## Build an app

Use stable Rust and Cargo for the full local language. A web build also needs
the Rust standard library for `wasm32-unknown-unknown`. The offline Mac kit
includes the project's locked Rust library sources.

```sh
./jot build hello/main.jot --target web --release --offline
./jot build hello/main.jot --target native --release --offline
echo '{"op":"view"}' | build/main/native
```

The web output contains a compiled WebAssembly model plus its DOM host. The
native output is a local JSON runner for a native host, without a window.
Use `--target rust` to inspect the generated project without invoking Cargo.
Use `--target wasm` for just the compiled model. `--persist` opts a web app
into browser storage. Keep sensitive data out of saved models. If a prior save
is incompatible, damaged or unreadable, the app preserves it and runs in memory.
A failed write also pauses saving. The warning distinguishes blocked or full
storage, incompatible or unreadable data and a change made by another tab.
A paused tab keeps its in-memory work when the server publishes a new build.
Copy any edits you need before manually reloading it.

The interactive preview accepts standalone files. Choose `./jot dev main.jot
--target web` for imported components, helpers, stores, persistent forms with
collection fields, project breakpoints, regular-expression validators, links
or external media. Those builds take longer and require Cargo.

## Compare screens by size and theme

Add `--previews` to any standalone `web`, `preview` or `html` build. To try
the self-contained version without Cargo, use the bundled preview interpreter.

```sh
./jot init market --example market
./jot build market --target preview --previews --report -o market-preview
```

Open `market-preview/previews.html` locally. Each theme runs its own instance.
Changing the logical viewport or hiding one pane keeps the state. Reset
restarts both. Pick 320, 390, 768 or 1280 pixels or type a width between
240 and 2400. The label shows the actual viewport and the scale used to fit.
This previews a browser layout, without simulating a native device or OS.

The developer page embeds the build once. It adds no scripts to `index.html`
and is counted separately by `--report`. Keep it out of published assets.
The sandbox blocks access to the parent page and storage. It is for trusted
projects, can load referenced images and cannot exercise a custom shell or
persistent sessions. For imported components, build a small screen that
instantiates the component with representative props.

### Optional visual regression test

Maintainers with Playwright and Chromium can compare a self-contained page at
all eight combinations from the repository root. The first command captures
a candidate reference. Review it before using the second command.

```sh
node jotkit/tools/visual.mjs market-preview/index.html reference
node jotkit/tools/visual.mjs market-preview/index.html current reference
```

Each run requires a fresh output directory. The comparison reads the
reference without changing it, writes PNGs and `results.json` and fails on
changed pixels, different dimensions, unexpected requests, script errors or
horizontal overflow. Reuse the same browser version, fonts and OS. The
runner uses CSS pixels, reduced motion and no external assets. Tests can
import `captureScreens(browser,{html,output,baseline,sizes,beforeCapture,asset})`
from `tools/visual.mjs`. Await a state transition in
`beforeCapture(page,{width,height,theme})` or provide local responses for
same-origin requests via `asset(url)`. The pointer returns to the top left
before capture unless the test requests `preserveHover:true`.
See `tests/previews-browser.mjs` for
an interaction, a comparison and a deliberate regression.

## Try a service without a server

The Mac kit includes an account screen, its JotScript store, a typed service contract and an offline browser host. Check the examples with the native command. The web build needs the Rust WebAssembly target.

```sh
./jot check examples/services/feed.jot
./jot check examples/services/collections.jot
./jot check examples/services/edit.jot
./jot build examples/services/feed.jot --shell examples/services/host.html --release --offline
```

Open `build/feed/index.html`. Type a note, choose **Hold reply**, **Switch account** and **Release reply**. The new profile keeps its own note. Use **Fail refresh** to try the retry branch. The controls simulate service responses in memory. The host supplies the sign-in signal. Edit `examples/services/feed.jot` and repeat the build to see both the updated profile and its source. The [JotScript guide](spec/JOTSCRIPT.md#read-asynchronous-data) explains how requests follow the active UI.

To edit the current profile, run `./jot build examples/services/edit.jot --shell examples/services/save.html --release --offline`. Open `build/edit/index.html`. Choose **Hold reply**, save a name, edit the field again and release the reply. The heading receives the confirmed name and the field keeps the newer draft. **Lose reply** starts one profile read. The service receives only one write. Both example services run entirely in memory.

## Render a page on the server

Use a Jot 0.6 project with the template profile. A server page gets its data
from the one JSON file selected by the operator.

```sh
./jot serve news/index.jot --data news/data.json
```

Visit `/` for escaped HTML or `/document.json` for rendered Jot IR. Edit the
JSON and reload. Only values used by the template are rendered. A bad update
returns HTTP 503 until the source is repaired. The server never lists the
project directory. Choose `./jot build news/index.jot --data news/data.json`
for a static snapshot.

The built-in server is a local preview for one app or read-only page. It has
no production TLS, authentication, application database or public network
listener. Use the local profile for forms and actions. The server HTML
adapter currently renders text, lists, links, images and basic layout.
Use `--target ir` for the full template representation.

## Compile a static page

Use `--target html` for a reader or page whose content is complete at build
time. A local screen runs one compiled native view. It never builds a Wasm
module or adds a startup script. A Rust host toolchain is required on the
build machine. The browser needs neither Rust nor a Jot runtime.

```sh
./jot build main.jot --target html --offline -o build/static
```

Use `index.html` as a page or `initial.html` as an unformatted fragment in
your own site. Only copy those files and the assets you reference. The hidden
`.jot-model` subdirectory is the compiler's temporary native project. Existing
document and template projects use their regular HTML and JSON output.

Native links, headings and disclosures work immediately. An unbound button is
disabled until a trusted host adapter takes ownership. Prefer a real link for
navigation. For example, [the gallery](../host/GALLERY.md) adds an optional
viewer while preserving each link. Jot action handlers, fields, forms,
model-controlled dialogs, pending
resources, session data and unresolved host props fail a static build. Use
`--target web --prerender` for those supported interactive screens.

## Choose a runtime per screen

```sh
./jot build main.jot --target auto --release --offline --report -o build/page
```

The opt-in `auto` target evaluates the first frame with the supplied public
props. It builds static HTML for native links, layout, images and disclosures.
A reachable event handler, form, field or dialog triggers an embedded
WebAssembly model and hydration. One source can therefore produce a static
reader and an interactive editor from different public data. The decision
is fixed for that build. Documents and templates keep their usual HTML.

The CLI explains its choice. With `--report`, `bundle.json` includes
`selection.mode` (`html` or `hydrate`), `selection.reason` and
`selection.embeddedWasmBytes`. The latter counts raw embedded model bytes,
already included in the page after encoding. Publish `index.html` and your
referenced assets. Keep `.jot-model` and any older output files private.
The interactive version embeds public props and image variant data.

The unit of selection is one complete screen. Jot never cuts across a
shared model. Use separate roots and `hydrateWhen` below for independently
activated sections. Choose `--target html` to require a scriptless page,
`--target web --prerender` to require hydration, or `--target wasm
--prerender` for a custom host. The automatic build rejects missing host
inputs, resources awaiting a host and unsupported prerender elements.
It cannot infer custom adapters, future host updates or persistent sessions.
See `jotkit/tests/static-html.mjs` and `jotkit/tests/auto-browser.mjs`.

## Build direct URLs with typed data

Use `--props public.json` for a local `--target html` or `--prerender`
build. Supply a complete record matching the screen's `props` block.
Standalone interactive pages embed the entire object. Only use public data.
A custom host calls `hydrate(root, send, {props})` with the same record.
Use `--page-meta page.json` to override static `>> meta` fields such as
title, description, canonical, image, imageAlt and lang for each route.
Local fragments include `head.html` for the host. Omit it when empty.
See [direct pages and the optional history router](../host/ROUTING.md)
for a complete example, fallback behavior and deployment requirements.

## Describe the page in Jot

```jot
> nav [aria.label="Books"]:
  > link [url="#guide" aria.current=page]: Field guide <
< nav
> main [id="guide" aria.labelledby="title" aria.describedby="summary"]:
  > heading.1 [id="title"]: Field guide <
  > text [id="summary"]: Choose a region. <
  !> image [src="/coast.webp" alt="Coastal forest" width=480px height=320px loading=lazy decoding=async fetchPriority=low]
< main
```

The 0.6 browser target accepts `aria.labelledby`, `aria.describedby` and
`aria.controls` as space-separated IDs in the same screen, plus
`aria.current`, `aria.haspopup`, `aria.busy`, `aria.atomic` and `aria.selected`.
Continue giving controls visible text or an explicit accessible label.
A conditional target appears in an ID reference only while present and
unambiguous. Each keyed row can reuse the same heading ID, for example
`id="name"`. A control in that row can use `aria.labelledby="name"`.
The browser and HTML renderers look in the current row first, then its
enclosing rows and the document. A missing label never points to a sibling
row. Field descriptions include help and validation text. Tooltips add to
existing descriptions.

Initial HTML and document pages publish unambiguous fragment IDs.
Client-only mounts scope the IDs and local hash links per instance by
default. Use `mount(root, send, { documentIds:true })` for one page owner
when its IDs must match the public URL. Use `data-id` and `data-part` for
stable host selection. A page with multiple HTML fragments must coordinate
their public IDs. The browser accepts image loading and decoding hints and
uses positive, integral width and height attributes to reserve space.
Choose eager loading for an important image in the initial viewport.

## Let the browser choose an image

A Jot image still needs a working `src` and meaningful `alt` text or an
explicit decorative flag. For example, an image displayed up to 800 pixels
wide can reserve its aspect ratio and load after the main content.

```jot
!> image [src="/coast.webp" alt="Cliffs above the bay" width=800px ratio=1.777778 loading=lazy decoding=async]
```

Add `--images images.json` to a `--target html` or `--prerender` build.
Use an object keyed by the exact fallback URL. For this example the file is

```json
{
  "/coast.webp": {
    "sizes": "(max-width: 800px) 100vw, 800px",
    "sources": [
      { "src": "/coast-400.webp", "width": 400 },
      { "src": "/coast-800.webp", "width": 800 },
      { "src": "/coast-1600.webp", "width": 1600 }
    ]
  }
}
```

Use root-relative or absolute HTTPS URLs, encoding spaces and commas. List
1–32 sources per image with actual, increasing widths in pixels. The maximum
is 65535. Use positive integral `px`, `rem` or `vw` lengths in `sizes`.
Optional `min-width` or `max-width` conditions use `px` or `rem`. Finish
with an unconditional length. Match the sizes to the page layout. The
browser chooses a candidate using the viewport and display density.

Use public manifests only. Standalone interactive exports embed the entire
manifest. For custom hosts pass the same parsed JSON as `images` in
`hydrate(root, send, {images})` or in the lazy loader's `options`.
Candidate attributes are checked before activation and removed if a new
URL has no entry. The image manifest never changes application data.
Authors supply and host the actual variants. Jot does not resize files or
contact an image service. Use eager loading for the main image on a page.

## Responsive layouts in initial HTML

A local `--target html` or `--prerender` build writes the initial responsive
rules to `initial.css`. Standalone pages already include the rules. When
embedding `initial.html` yourself, load any nonempty `initial.css` after the
theme. Each set of declarations uses a content-derived selector. The sheet
is empty when the screen has no responsive rules or container settings.

```jot
> flex [gap=8px dir=col gap^tablet=16px dir^tablet=row]:
  > text: Forest <
  > text: Coast <
< flex
```

Breakpoints follow the viewport by default. Add `--container` to a local
HTML or prerender build for the width of the screen's content box. Hydration
reads this mode from the markup. A client-only `mount` also accepts
`{ container:true }` for the screen or `{ container:element }` for an
explicit measuring element. An explicit `width()` takes priority. With
ResizeObserver the host updates on changes to that box. Otherwise call
`app.resize()` when the panel changes independently of the window.

`grid.flow [cols="fit 160px"]` gives as many columns as fit without
overflowing a narrower panel. Fixed rows and basic numeric tracks also
work. Named grid areas, track caps and arbitrary CSS expressions are outside
this slice. Unspecified flex defaults live in the theme so a site can set
them in its stylesheet. Explicit Jot attributes still take priority.
See `jotkit/tests/hydration/layout.jot` and `testLayouts(browser)` in
`jotkit/tests/layout-browser.mjs`.

## Share browser modules and measure output

```sh
./jot build note.jot --target wasm --prerender --shared-host --report --release -o build/notes
```

Serve the emitted `host/` folder once at the same URL across screens. It
contains the bundled DOM adapter, Wasm loader, lazy loader and optional
`tokens.css` and `theme.css` (load in that order). Each compiled screen
still has its own `screen.wasm`. Cache the host under a versioned path and
switch the files together when upgrading. Independently imported extensions
such as the gallery, renderers and interaction helpers stay opt-in.

`--report` adds `bundle.json` to a browser build. It lists paths, raw
bytes, roles and SHA-256 digests for the current target. `pageBytes` counts
a standalone page or the exported screen files. `sharedScriptBytes` and
`optionalStyleBytes` are separate. A fragment or Wasm file embedded in
`index.html` is listed but never counted twice. Source files, private Cargo
projects, unrelated files and stale artifacts are excluded. These are build
sizes. Network compression, server headers and assets requested by a page
depend on its deployer. Read the report from a successful build using
`--report`. Use a separate output directory per target.

Unchanged generated inputs keep their timestamps so Cargo can reuse prior
builds. The compiler still checks the source and runs the initial view
again. Only the single-use native renderer skips optimizing the generated
screen in release mode. Deployed Rust and Wasm keep the release settings.

Use a separate output folder for each publication. Projects may share a
`CARGO_TARGET_DIR` when they use the same trusted Jot compiler. The CLI
tracks the generated screen and runtime contents as build inputs. It holds
a per-name file lock until the native frame and final artifact have been
read. This prevents two independent projects named `main.jot` from taking
each other's cached page. Use a fresh cache or a separate target directory
when mixing older compilers or direct Cargo builds with Jot builds.

## Load only the sections in use

Keep ordinary content, links, disclosures and image galleries in the static
page. Compile independent interactive sections with separate output folders.

```sh
./jot build note.jot --target wasm --prerender --field-scope notes --shared-host --offline -o build/notes
```

Insert the unmodified `initial.html` in its own element, here `#notes`.
Load any nonempty `initial.css`, serve `screen.wasm` and copy the host ESM directory once for all sections.
Under this example's URL layout, the page starts with one small module.

```js
import { hydrateWhen, wasmScreen } from '/host/lazy.mjs'

const notes = hydrateWhen(document.querySelector('#notes'), wasmScreen('/notes/screen.wasm'), {
  when: 'visible',
  rootMargin: '160px',
  onError() { document.querySelector('#retry').hidden = false }
})
document.querySelector('#retry').onclick = async event => {
  event.currentTarget.hidden = true
  try { await notes.start() } catch { /* onError shows the retry control */ }
}
// On route teardown call notes.dispose() or abort the supplied signal.
```

Use `visible` (default) for actions that must be ready on sight. It also
wakes on user intent and starts immediately without IntersectionObserver.
Use `interaction` for editable or natively actionable content such as a form
or summary. Pointer entry, focus, typing or a click starts the model. A
disabled button by itself may receive no input, so use visibility or a
separate enabled trigger in that case. `now` starts immediately. The host
never replays a click, submission or navigation. An in-progress composition
finishes before draft adoption. The first failure leaves the original
markup usable and waits for explicit `start()`. Provide a visible retry
control outside the fragment. `state`, `error` and `app` expose status.

Each model belongs to one disjoint root. Give each form fragment a unique
`--field-scope` for its generated labels, descriptions and radio names.
Authored document IDs and deep links stay literal and must be unique across
the page. The same JS modules are cached by URL. The models and their state
are independent. Pass host settings such as `parts` and `renderers` under
`options`. A custom loader can replace `wasmScreen` with
`async ({ signal }) => ({ hydrate, send })`. Return a fresh model per
attempt. The controller owns its close handle, including after cancellation.
Call `dispose()` on the controller when removing the section. It preserves
unclaimed markup and unmounts a connected screen after activation.

This API scopes hydration to entire screen roots. Shared mutable state,
form ownership and cross-section actions must stay together or have an
explicit host protocol. No compiler pass splits arbitrary component trees.

## Render initial HTML and hydrate it

For a compiled local screen with links and actions, use the Rust CLI with
`--prerender`. A web build produces a self-contained `index.html` that attaches
automatically. For your own page shell, use the Wasm build.

```sh
./jot build main.jot --target web --prerender --release -o build/page
./jot build main.jot --target wasm --prerender --release -o build/embed
```

Both commands compile and run the generated native Rust model for one
`view` request, then build Wasm from the same source. Use trusted local
projects and a native toolchain for the build machine. No browser, jsdom,
Node or service calls are needed to generate the HTML. Only distribute the
intended web assets. Keep the HTML, model and host from the same build together.

For an embed, put `build/embed/initial.html` verbatim **inside** one container
such as `<div id="app">…</div>` in the HTTP response. Serve
`build/embed/screen.wasm` at `/screen.wasm` and bundle the following module
using the matching JotKit host. Load it after the container is parsed.

```js
import { hydrate } from './jotkit/host/dom.mjs'
import { openModel } from './jotkit/host/wasm.mjs'

const root = document.getElementById('app')
let app
try {
  const response = await fetch('/screen.wasm')
  if (!response.ok) throw new Error('Model unavailable')
  const send = await openModel(await response.arrayBuffer())
  app = hydrate(root, send, { ownModel:true })
} catch (error) {
  console.warn('Keeping the initial page.', error)
}
```

Links work immediately. Buttons start disabled. Unique, whitespace-free Jot
IDs become fragment targets such as `#projects`. Repeated IDs remain scoped
as `data-id`. Targets of row-local accessibility references also receive
internal IDs. Use `--field-scope` to distinguish these across fragments.
Avoid collisions with IDs in your outer page. Use `data-part`
for styling. Layout starts with base values and applies responsive overrides
on attachment. A host can decorate elements in `onResponse` after each view.

`hydrate` checks the entire initial structure, text, key types, link and image
destinations, and disabled buttons before binding events from the model.
Whitespace inside the screen is significant. Avoid reformatting the fragment.
A failed initial model call or a mismatch throws and leaves the HTML untouched.
No automatic remount occurs. A matching screen keeps the original nodes,
including the focused link. The return value shares the `mount` API. Call
`app?.dispose()` when removing the screen. Ordinary `mount` still replaces the
container contents and is the explicit option for a fresh start.

### Find an attachment mismatch in source

Add `--diagnostics` to a `--prerender` build during development. On a
standalone web page the notice can then point to `Header.jot:12:7`. For
a Wasm export, pass the parsed `hydration.map.json` alongside the model.

```js
const diagnostics = await fetch('/dev/hydration.map.json').then(r => r.json())
try {
  hydrate(root, send, { ownModel:true, diagnostics })
} catch (error) {
  if (error.code === 'hydration-mismatch') {
    console.warn(error.path, error.reason, error.location)
  }
}
```

Coordinates are one-based. Generated text uses its nearest authored tag.
The map describes the **initial** branches, rows and component instances
selected by the native model. Pair it with that exact fragment. It contains
structural paths, sanitized basenames, lines and columns. It omits full
paths, source text and field values. Basenames may repeat across folders.
The location can be absent for an outer wrapper or an invalid map. A
missing or stale map cannot authorize a mismatch or attach any listeners.
Omit `--diagnostics` for normal distribution. The sidecar is listed
separately in `bundle.json` and the standalone page embeds it when enabled.

A dialog initially renders its trigger only. To make that trigger a working
link before startup, mark one enabled link in the dialog with
`data.fallback=true`. Once hydrated, a normal click opens the dialog and a
modified click can still follow the link.

```jot
> dialog [label="Preview the puzzle" title="Puzzle"]:
  > text: Match the pairs in six moves. <
  > link [url="/puzzle" data.fallback=true]: Play the puzzle <
< dialog
```

Disclosures render as native `details` and `summary`. They work before the
model loads, including with JavaScript disabled. A user’s choice to open or
close one while the model loads takes precedence over the initial `open` flag.
Style `[data-piece=trigger]` and `[data-piece=content]`. Preserve the structure
and avoid replacing summaries or replaying clicks.

For an existing host-owned form, editor or custom element, place one trusted
element inside an empty named `flex` or `section` in the initial HTML. Register
that same element when hydrating. The host owns its controls and listeners.

```js
const wrapper = root.querySelector('[data-part="contactForm"]')
const parts = new Map([['contactForm', wrapper.firstElementChild]])
const app = hydrate(root, send, { ownModel:true, parts })
```

If the initial wrapper is empty the host may instead provide a detached
element. A registered part cannot claim siblings, other Jot content or
a different element with the same markup. Mount the browser adapter once
after hydration succeeds. If the adapter needs JavaScript for submission,
ship it with sending disabled and show an explanation until it is ready.

Jot forms render native labels, controls, descriptions and an inactive submit
button. Users can type, select options and paste before startup. The initial
form uses `method="dialog"` with no action so an implicit submit does not put
drafts in a URL. Keep the screen outside a host `dialog`. The waiting hint
remains visible if startup fails. No draft is persisted across page loads.

On a complete match the host sends changed values to a fresh model as one
typed `adopt` batch. This updates bindings without replaying input, change or
submit actions. Validation and errors use regular Jot rules after attachment.
An invalid submit focuses the field and opens any surrounding disclosure.
Email, URL and telephone fields infer autocomplete. Set `data.autocomplete`
to supply a browser hint explicitly. Nonempty password defaults fail the
build. Keep all private defaults out of the page and generated assets.

On iOS, local Jot forms use the same hints for Password AutoFill. Pair the
username with a secure input. Use `new-password` when creating a password.

```jot
!> field [name="login" type=text label="Username" data.autocomplete="username"]
!> field [name="password" type=password label="Password" data.autocomplete="current-password"]
```

An unmarked password field uses the current-password hint. A password
hint on a plain text field is ignored. The OS decides which credentials to
offer. Site-specific matching requires a [website associated with the signed app](https://developer.apple.com/documentation/security/about-the-password-autofill-workflow).

See [the contact example](../tests/hydration/contact.jot) for typed options,
drafts, a local rejection and manual retry. A form with no submit handler
emits a `form.submit` effect to the host. An effect alone never sends a network
request. Applications own their service adapter and retry policy. Keep the
draft on failure, block duplicate submissions while pending and show success
only after confirmation.

This version covers semantic sections, flex layouts, cards, headings, text,
lists, links, images, progress, buttons, disclosures, forms, fields and closed
dialogs. Unsupported initial controls such as tabs and carousels fail the build.
Use an ordinary build for those screens, persistence or a custom `--shell`.
Template rendering, `dev`, preview builds and grouped sessions are unchanged.
See the [sample screen](../tests/hydration/home.jot) and run
`node --test jotkit/tests/hydration.mjs` from the repository root with the
Rust release CLI and workspace dependencies installed. Set `JOT_BIN` to
select a different CLI binary. With Playwright available, pass a Chromium
browser and the directory of a `--target web --prerender` build of
`contact.jot` to `testContact(browser, output)` in
[the browser checks](../tests/hydration-browser.mjs). They intercept requests,
including the blocked-model test, and never contact a service.

## Optional image galleries

Use ordinary image links in [a static gallery](../tests/hydration/gallery.jot).
The existing `data.gallery` and `data.photo` string values appear on links as
`data-gallery` and `data-photo`. A site can load
[the standalone gallery](../host/GALLERY.md) without a Jot screen runtime.
It shares the modal, keyboard, zoom and swipe controls with carousels.

## Host-owned renderers

[Registered renderers](../host/RENDERERS.md) can own a custom element,
editor or canvas inside a keyed Jot part. Each instance has its own lifetime,
typed properties and events. The optional modules also work on static pages
with an accessible fallback. The [keyed example](../tests/hydration/islands.jot)
uses `data.*` expressions on named sections.

## Custom web hosts

Supply a trusted HTML shell with exactly one `%%JOT_WASM%%` marker. Optionally
add `%%JOT_SOURCE%%` to include the entry file. Both markers are replaced with
base64. The host owns DOM integration, persistence, styles and device services.
The demo website includes a prepared shell so its Jot file can be rebuilt
without a JavaScript package manager.

```sh
./jot build website/index.jot --shell website/browser.html --release --offline
./jot build website/components.jot --shell website/components.html --release --offline
./jot dev website/index.jot --shell website/browser.html --release --offline
```

The planner also has a dedicated shell with **Save locally**. Turn it on
to keep edits and Undo in the same browser. It can store unfinished tasks,
so use sample data. To build it from the included Jot program, run the
following command and open `build/launch/index.html`.

```sh
./jot build examples/launch.jot --shell website/launch.html --release --offline
```

## Building the compiler from source

From the repository root, build the Rust interpreter first, then the native
CLI. The source build uses Bun to bundle the shared compiler and browser adapter.
To build from precompiled sources without Bun, point `JOT_COMPILER_BUNDLE` at the compiler bundle and `JOT_DOM_BUNDLE` at the self-contained ES module from `packages/compiler/dist/jotkit/host/dom.mjs`. With a
custom Cargo target directory, set `JOT_PLAY_WASM` to the absolute Wasm path.

```sh
cargo build --locked --release --manifest-path jotkit/play/Cargo.toml --target wasm32-unknown-unknown
cargo build --locked --release --manifest-path jotkit/cli/Cargo.toml
cargo test --locked --manifest-path jotkit/cli/Cargo.toml
```

The integration tests use an empty executable search path in child processes.
Three tests bind short-lived loopback ports. The original TypeScript CLI stays
available for 0.5, editing tools, migration and platform packaging.

## Checking a release

Stage the small Apple silicon kit in a new folder after building both release
binaries above. Run the browser check with Playwright and Chromium available
to the maintainer's Node installation. Set `PLAYWRIGHT_EXECUTABLE_PATH` to use
a local Chromium executable if needed.

```sh
bun jotkit/tools/native.ts ./build/Jot-MVP --mvp
node jotkit/tests/mvp.mjs ./build/Jot-MVP
```

Run the second command again against the extracted distribution. The test
copies the executable and sample into a temporary folder with spaces. It
removes external tools from the child's search path and exercises the app
offline, then starts a temporary loopback server. Live edits, touch gestures,
validation, restore and protected saves use a fresh browser profile. The kit
and user projects stay untouched. Developers using the kit only need the
extracted files and a browser.
