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

## Local storage

The standalone targets handle local state, components, ordinary forms and local stores. `--persist` saves a local screen snapshot per exact source schema. A source edit can start a fresh session. Rebuilding the earlier source restores its own snapshot. A damaged snapshot pauses saving for that schema. This is preview persistence. Keep sensitive data out of it and use explicit migrations for production storage.

## Live apps with JotWire

[Live Fieldday](../../examples/fieldday/live) builds with no Swift in the application. Its [manifest](../../examples/fieldday/live/jotkit.jd) configures the JotKit profile chooser, navigation bar, network client and durable editor. Run the following from the repository root with the current CLI.

~~~sh
cd examples/fieldday/live
jot check . --ux --deny-warnings
jot build . --target ios-sim-app --release --wire-policy policy.rs
~~~

The server and web build are described in the [Fieldday guide](../../examples/fieldday/live/README.md). The native build produces `build/ios-sim-app/JotApp.app`. The same command with `--target ios-project` generates a device project. The loopback transport shares the Mac server only in Simulator. A physical iPhone would address itself.

### Saved sign-ins

Build the HTTPS app and run its password server with `--session-file <private-path>`. Keep that file outside the public site and reuse it across server restarts. Sign in once with **Keep me signed in for 30 days** enabled. Turn this off for a shared device. Demo mode and servers without session support keep the previous temporary sign-in.

The native host stores a separate resume credential in the unlocked device’s Keychain, scoped to the app, storage name, HTTPS origin and trust settings. Only its public identifier goes in preferences. Passwords and short-lived access tokens stay out of saved state. Each resume verifies the configured profile, role, event and session with the server before opening the workspace. No app-specific Swift or Keychain sharing entitlement is required.

Relaunching or returning to the foreground resumes an expired sign-in automatically while the grant is valid. If access expires while the app stays open, tap **Continue**. Idle polling never renews access. An offline start keeps drafts locked and offers **Retry** or **Forget saved sign-in**. Forgetting removes automatic access but keeps drafts for a later sign-in. Revocation or a changed identity requires a fresh login. **Sign out** also removes the current profile’s local work. Both actions disable local resume immediately and attempt server revocation, which needs a network connection.

### Switch events on iPhone

For **one app account**, see the [Fieldday app login example](../../examples/citruscon/README.md#one-app-login). Pair the two signed configurations with reciprocal `signInPartner` values, set `appLogin` on the primary and `appGuest` on the companion. The host requires a single pair on the same HTTPS host with matching trust settings. The primary verifies the username and password or a saved app credential before showing the chooser. The companion has no password prompt or stored login. Its guest list limits the visible options, and both services enforce authorization. Signing out closes the app session, including any open companion workspace.

Turning on app login retires previous single-event sign-ins for these two configurations on this installation. It leaves organizer drafts in their existing account and event storage. Account changes, sign-out and app expiry remove in-memory views and forms. Reopening the app with a valid remembered login returns to the event chooser.

#### Independent event accounts

With multiple services in the signed event catalog, **Navigation menu → Switch event** lists the events and marks the current one. Switching preserves each valid workspace in memory, including its unsent form and offline mode. Background events stop polling. Finish or retry an unconfirmed submission before switching. Normal session timeouts still apply.

By default each event requires its own sign-in. To enable **Sign in to both events**, configure [paired services](../wire-server/README.md#paired-native-guest-sign-in) and set each signed configuration’s `signInPartner` to its peer’s `storage` name. The native host requires the same HTTPS host and trust settings, different ports and matching guest IDs. It never replaces an existing sign-in. [Fieldday and CitrusCon](../../examples/citruscon/README.md#sign-in-once-for-both-events) show both directions.

The last selected event opens first on relaunch. Enable **Keep me signed in** separately for each service to resume after quitting. In-memory form text is lost on quit or expiration. Persisted organizer drafts follow the existing offline storage rules. Signing out of one event leaves the others signed in. A single-event app has no switcher.

### Live layouts

[Native server views](SERVER-VIEWS.md) let an authenticated JotWire workspace use data-only Jot 0.6 screens. Fieldday has two layouts and an end-to-end switch test. The bundled app still handles offline work.

### Adapter contract

- `wire.transport` selects `loopback-demo-v1` or `https-v1`. Demo profiles are publicly selectable on loopback and use `port` and `portVariable`. For password sign-in, replace those two fields with `origin: "https://events.example.org"` and set `transport: "https-v1"`. Alternatively supply `--wire-origin https://events.example.org` with `--wire-policy` for this build. See the [phone setup](../../examples/fieldday/live/README.md#connect-a-phone-and-browser-over-https).
- `wire.accounts` configures the profile selector. The server must authenticate each account and authorize every operation. Both clients check the returned ID, role and session limits. The app keeps bearer credentials in memory and retires the group on a 401. No secrets belong in the manifest. HTTPS refuses redirects. A private `--wire-ca` replaces system roots just for this service and keeps hostname verification enabled.
- `wire.screen` names the group root. `wire.resource` selects its single session read with no parameters. The group takes a single command per write. This preview expects the versioned editor and snapshot conventions of [Fieldday's service](../../examples/fieldday/live/api.json), including its four [connection inputs](../../examples/fieldday/live/helpers.jots). Other service contracts may still need a custom host.
- `wire.collection` and `wire.lists` describe the snapshot arrays. The [store](JotWireStore.swift) projects the collection to integer IDs, versions and the allowlisted `wire.fields`. Declare either a maximum text length or a list of string or integer choices. Only the declared edit commands use offline receipts. Storage is scoped by origin (port for loopback), account and event. It excludes tokens and guest lists. In-process ownership checks prevent a stale writer from replacing a newer snapshot.
- The explicit `--wire-policy` argument supplies a trusted Rust module exporting a `WirePolicy` type that implements the runtime policy. The CLI generates the group and includes the same outbox as the browser. It never loads native code from the manifest. Do not supply `--persist` for this build. The ordinary whole-screen snapshot would be inappropriate for account data.

See the [JotWire protocol](../runtime/OBSERVATIONS.md) for retry and receipt rules. Automatic replays run while the app is active. Explicit sign-out removes that account's local work for the current event. Expiry preserves the scoped organizer draft for a later sign-in.

## Regression tests

From the repository root, set `JOT` to the absolute path of the native command. Run `bash jotkit/tests/apple-build.sh` with the two Rust targets and cached dependencies. It builds both variants in a temporary directory, checks a normal starter and verifies a rebuild keeps the Xcode project file. Device signing stays disabled.

For UI checks use an already booted, disposable simulator named with the prefix `Fieldday isolated `. Set `IPHONE` to its ID, `AXE` to the AXe binary, and `JOT_APP` to a Pocket simulator app built with `--persist`. Run `node jotkit/tests/apple-navigation.cjs`. The test installs and terminates the sample on that simulator. Node is used for the test driver only.
