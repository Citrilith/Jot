# Fieldday with JotWire

One festival shared between a browser and a native iPhone app. The guest and organizer screens run in compiled Jot and JotScript. Each browser tab owns one WebAssembly session. JotKit builds the iOS group and supplies the SwiftUI controls, sign-in, network client and offline storage. This app has no Swift source files. A Rust process owns bookings, check-in, permissions and session details. The [standalone version](../) still works without a server.

To reuse this pattern, start with the [JotWire connection guide](../../../jotkit/runtime/OBSERVATIONS.md#connect-a-screen). [group.rs](group.rs) registers the screen with one policy. [client.mjs](client.mjs) uses `connectWire` for observation, online saves and offline delivery. The [JotKit store](../../../jotkit/apple/JotWireStore.swift) calls `JotWireOutbox` on the same compiled Rust endpoint.

## Run locally

Use a checkout with the standalone Jot command on your PATH, Python 3, Rust 1.89 or newer and the wasm32-unknown-unknown target. This example server requires macOS or Linux. From this directory run

~~~sh
python3 build.py --serve
~~~

Open the loopback address printed by the server. Use **New tab** in the account bar for each additional profile. To select another port or start a fresh event without deleting the first, use `python3 build.py --serve --port 4390 --data data/second.json`. Stop the server with Control-C. Add `--offline` for a build with cached dependencies. Use `JOT=/path/to/jot` to select a particular CLI.

The four sample accounts are intentionally selectable by anyone with access to this local server. Use fictional names and addresses. There is no password check. Each login issues a distinct in-memory bearer session, expiring after 12 hours or a restart. The browser keeps that credential in session storage for reloads. Signing out clears the current profile. Guest profiles see only their own tickets. Both organizers can view all reservations and check guests in. Users of the same demo profile share that profile's tickets.

## Server-rendered edition

Fieldday can serve a second design at [`/desk`](http://127.0.0.1:4393/desk) alongside the [original app](http://127.0.0.1:4393/). Both use the same festival, permissions and version checks. The desk sends complete HTML and handles ordinary forms with JavaScript and WebAssembly disabled. It needs a connection. Reload to see another organizer's edits. The original web app and the bundled iPhone workspace retain their offline queues.

Start in this directory. If `build/public` is missing, first run `python3 build.py` to prepare the original app. The optional [server views library](../../../jotkit/server-views/) needs Bun or a prepared compiler bundle at build time.

~~~sh
cargo build --locked --release --features server-ui --manifest-path server/Cargo.toml
server/target/release/fieldday-server --site build/public --views views --confirm-layouts \
  --data data/desk.json --port 4393
~~~

Sign in as Mira at `/desk`, reserve a place, then open `/` as Organizer and check in the guest. Reload **My tickets** at `/desk`. Change the headline in [page.jot](views/page.jot) and the colors in [page.css](views/page.css), then reload the program and select **Update**. The server reads both files on each request. No rebuild or restart is needed for layout or style changes. The [HTML adapter](server/src/edition/html.rs) supports a limited set of elements and form actions. New operations still require server code.

Keep the trusted views directory outside the public site. The server only supplies data authorized for the session. Invalid templates return an error. The desk uses a separate HTTP-only session cookie, same-origin form checks and per-session request tokens. To use the HTTPS setup below, use the feature-enabled server binary above and add `--views views` to its launch arguments. Use the same configured endpoint for a paired phone.

With Playwright and Chromium installed, run the headless regression against a disposable event. It changes **copies** of the views while both users stay signed in, verifies client files stay unchanged, and exercises booking, check-in, edits and conflicts with browser scripts disabled.

~~~sh
FIELDDAY_SERVER="$PWD/server/target/release/fieldday-server" node tests/pages.cjs
FIELDDAY_SERVER="$PWD/server/target/release/fieldday-server" node tests/pages.cjs --confirm-layouts
~~~

### Change both layouts during a session

Generate Fieldday with a current Jot CLI using the iPhone instructions below. The [manifest](jotkit.jd) opts in to [native server views](../../../jotkit/apple/SERVER-VIEWS.md). When the server advertises support at login, Fieldday opens the live program. Earlier builds keep using their bundled program. Sign in as **Studio** on iPhone and **Mira** in the browser at `/desk`. Book a fictional guest and check them in from the phone.

The root [Common Ground](views/page.jot) template lists sessions chronologically. [After Hours](views/afterhours/page.jot) moves the navigation, adds a shortcut for organizers and puts music first. To switch a private copy of the views directory, run these commands in that directory. Keep the server running.

~~~sh
printf 'afterhours\n' > edition.next
mv edition.next edition.txt
~~~

The [Fieldday manifest](jotkit.jd) sets `updates: notify`. The active iPhone checks every three seconds. The current screen stays in place until you choose **Update**. Close **Update available** or let it time out and find **Update** again in the **Navigation menu** (•••).

Fieldday renders the server's Jot document as native controls. Organizers can choose **Work offline** from **Navigation menu** to edit cached sessions in a sheet. Choose **Reconnect**, resolve any pending changes, then tap **Done** to return to the same screen. A brief network outage keeps the last valid screen visible. Sign-in and offline editing ship with the app.

For a navigation check, change the category, open the calendar shortcut, then choose **New session**. Use system Back to return to Event desk and swipe from the left edge to return to the program. After Hours adds a plus shortcut in the navigation bar. In either edition an update accepted inside Event desk keeps the same Back destination. The [native interaction test](tests/ios-views.cjs) covers this alongside the [bundled screen checks](tests/navigation.cjs).

For the script-free browser desk, add `--confirm-layouts` alongside `--views views` when starting the server, including over HTTPS. Reload or navigate to Program or My tickets to see the toast. After **Dismiss**, use **Update** at the bottom of the page. Decisions apply to the current browser session. Other sessions can update independently. Omitting the flag retains immediate web updates. A fresh sign-in starts on the latest release.

To restore Common Ground, move `edition.txt` out of the views directory. The release combines `page.jot`, `page.css`, `native.json` and an optional `release.txt` in the active edition's directory. Change the contents of `release.txt` to offer an update with no visual changes. A booking or an edit to the program never triggers a release. The server keeps the last eight revisions in memory for native clients. It requests an explicit update if a pinned revision expires. Only templates and styles are versioned. Server-side operations and permissions always run against current code and data.

For the headless Apple client and browser test on macOS, run the native regression setup below first. Keep the same `CARGO_TARGET_DIR` as the native checks and point `FIELDDAY_SERVER` to the feature-enabled executable. From this directory run

~~~sh
export FIELDDAY_SERVER="$PWD/server/target/release/fieldday-server"
python3 ../../../jotkit/tests/fieldday/remoteRoundTrip.py --views
~~~

This uses a temporary HTTPS service and two isolated credentials. It checks booking, check-in, a server layout switch, undo and restoration in one session per client. Separately, with the disposable simulator setup below, run `node tests/ios-views.cjs` for actual SwiftUI controls, error recovery, navigation and layout switching. Set `FIELDDAY_SHOTS` to an existing directory for captures.

### Try a new workflow on the installed app

[Gatehouse](views/gatehouse/page.jot) uses the same service and native capabilities to run an admission desk. Copy its directory into your private views folder, then select it using the same atomic change as above with `gatehouse` in place of `afterhours`.

1. As Studio, accept **Update**. **Arrivals** shows the checked-in and booked counts for each session.
2. Open **Guest list**. Choose **Check in** for an expected guest. Their name moves to **Checked in** and the total increases. **Undo check-in** moves them back. Search by ticket number, name or email to narrow the list.
3. As Mira, open the same release. Guests see booking options and their own tickets. The server denies requests for the organizer roster.

The new workflow combines existing event data, authorized actions and native controls. It ships as three files in `views/gatehouse/`. A new operation would need server support. A new native capability outside the installed app's allowed actions or controls would need an app update.

For a disposable test, set `FIELDDAY_SERVER` as above. The iOS command expects an already running, isolated Fieldday simulator selected by `IPHONE`. Set `JOT_APP` if the matching simulator bundle is outside the default build directory. The test compares the installed executable and configuration files before it launches.

~~~sh
node tests/pages.cjs --gatehouse
FIELDDAY_USE_INSTALLED=1 node tests/ios-views.cjs --gatehouse
~~~

## Connect a phone and browser over HTTPS

Use a dedicated HTTPS origin reachable from both devices. The server hosts the web app and API together. Choose a certificate whose names include that host, with the full certificate chain in PEM format. The example address below is illustrative. Replace it with your interface IP and matching DNS name. Keep private files outside the repository and web directory.

From this directory, build the site and provision accounts once. On macOS or Linux use a private terminal. Choose a different password for each profile, with 15–128 characters each. Provision only the IDs you intend to use. `desk` (Organizer) and `studio` (Studio) can manage the festival. `rowan` and `mira` are guests.

~~~sh
umask 077
python3 build.py
private="$HOME/.fieldday"
mkdir -m 700 -p "$private"
python3 provision.py "$private/accounts.json" desk studio rowan mira
~~~

Reuse this same private `accounts.json` with `--auth-file` across builds and restarts. Provisioning is a one-time step. The optional session file below lets a remembered device reconnect after a server restart. Store the passwords separately from the verifier file and keep both outside the site, app bundle and repository.

Place the certificate chain and key in the private directory as `chain.pem` and `key.pem`. The key, account file and event must be regular private files. Use a fresh event file. The server refuses to read protected events in demo mode and treats legacy events as demo data.

~~~sh
chmod 600 "$private/key.pem"
origin=https://events.example.org:8443
build/fieldday-server --listen 192.168.1.25:8443 --origin "$origin" \
  --tls-cert "$private/chain.pem" --tls-key "$private/key.pem" \
  --auth-file "$private/accounts.json" --session-file "$private/sessions.json" \
  --data "$private/event.json" --site build/public
~~~

Open that origin in the browser and sign in as `desk`. In a second terminal on the Mac, generate the iOS project from this directory.

~~~sh
rustup target add aarch64-apple-ios
jot build . -t ios-project --release --wire-policy policy.rs \
  --wire-origin https://events.example.org:8443
~~~

Use Xcode to sign and run `build/ios-project/JotApp.xcodeproj`. Choose **Studio**, enter its password and allow local networking if iOS asks. The phone and browser must reach the exact same origin. Keep the server running. To use a private test CA, pass `--wire-ca /path/to/public-root.pem` to the build and arrange trust separately for the test browser. Do not put a password or private key in a build. With a publicly trusted certificate omit the CA flag.

### Keep a device signed in

Use the same private session file across launches. The server creates it in the private directory (mode `0700`) and keeps it separate from accounts and event data. Omit `--session-file` for temporary logins only. The option requires the HTTPS password service.

1. On iPhone, sign in with **Keep me signed in for 30 days** enabled. This is the default. Turn it off on shared devices.
2. On the web, check the same option on a private browser profile. The interactive app at `/` and the script-free desk at `/desk` have separate sign-ins. Each defaults to off.
3. Close the app or browser. Start it again with the server reachable. The server confirms the saved sign-in before the app opens the account. On an offline start, reconnect and select **Retry** on iOS or **Continue** on the web. The phone stores the resume credential in Keychain. Web clients use secure HTTP-only cookies. Neither stores the password.
4. Choose **Sign out** to clear the current client's saved sign-in and its local work. Online, this also revokes other tabs sharing that sign-in. Other devices remain signed in. **Forget saved sign-in** on the locked screen preserves drafts for the next verified login. If the service is unreachable, local sign-out still takes effect but server revocation is unconfirmed.

For the [one app login](../../citruscon/README.md#one-app-login) preview, sign in to Fieldday and then choose your event. Only the app has a saved login. Opening CitrusCon requests temporary guest access. Use **… → Switch event** to change events. Signing out of either closes both.

Other builds can keep independent event accounts or use [shared guest sign-in](../../citruscon/README.md#sign-in-once-for-both-events). In those modes each service stores its own sign-in and **Sign out** applies only to the selected event.

The 30 days start at password sign-in. Relaunches never extend that deadline. A replacement event, changed origin or regenerated password file invalidates saved sign-ins. Start the service with a fresh session file to retire all devices and never restore the old one. [JotWire session details](../../../jotkit/runtime/OBSERVATIONS.md#remembered-devices) cover client integration.

### Enable iPhone Password AutoFill

Keep the demo manifest as-is for IP-based tests. To associate a website, add this block alongside `# wire` in `jotkit.jd`, replacing the sample prefix and hostname. Use a registered `wire.bundleId` and follow the [JotKit signing steps](../../../jotkit/cli/README.md#password-autofill-and-associated-domains).

```jd
  # ios
    appIdPrefix: "ABCDE12345"
    > associatedDomains | "webcredentials:events.example.org"
```

Rebuild `ios-project` with the HTTPS command above. If Fieldday serves the website, place the generated file from `build/ios-project/JotAssociatedDomains/website/.well-known/apple-app-site-association` under the site's `.well-known/` directory. Merge the app ID with existing website entries if needed. Keep it in the site's deployment inputs so site rebuilds preserve it. Only that exact path is public inside `.well-known`. A missing file returns 404.

Check that `https://events.example.org/.well-known/apple-app-site-association` returns the correct JSON directly on standard HTTPS. When the API runs on a private port, the website still needs a reachable HTTPS endpoint on port 443. Install the signed app after verification and use a saved login for that hostname and the selected profile ID. The key icon alone only confirms access to the password picker.

Try **Organizer → Edit session → Work offline** on the phone. Change the location, select **Save offline**, then **Reconnect**. Wait for the browser to show that location. Change the title on the web, save and reopen the editor on the phone. Both changes should be present. The linked [protocol](../../../jotkit/runtime/OBSERVATIONS.md#password-sessions-over-https) describes the session rules.

### Session and deployment limits

- Remote clients require online verification after a reload, app restart or expiry. Without a remembered sign-in this requires a password. While signed in, organizers can work offline. Reauthentication recovers saved changes only for the same origin, account and event. Explicit sign-out removes local work. The demo's **Open offline** option is disabled over HTTPS.
- The server expires short access tokens after 30 minutes without a full connection, write or receipt request, or after 12 hours total. Background polls cannot extend the deadline. Login attempts and concurrent password checks are limited. For password changes or account removal, provision a new verifier file with the desired accounts and restart the server using that file. Restarting always revokes short access tokens. A new verifier file also invalidates remembered devices.
- This is a single-process reference deployment for four predefined identities. The [server crate](../../../jotkit/wire-server) supplies password verification, TLS and session management. There is no enrollment, self-service recovery, MFA, SSO or distributed revocation. Event files and device drafts have no application-level encryption. Protect the host, browser profile and backups. Before handling real attendee data, review access policy, retention, backups, monitoring, credential lifecycle and certificate renewal for your deployment.

## Run the native iPhone simulator app

On an Apple silicon Mac with Xcode, an iOS 17 or newer simulator and the web build prerequisites above, build the shared screen and start one server. If a matching server is already listening on port 4388, skip the last command.

~~~sh
rustup target add aarch64-apple-ios-sim
ios/build.sh
build/fieldday-server --port 4388 --site build/public --data data/mobile.json
~~~

In a second terminal, set `IPHONE` to a booted test simulator's UDID. Run from this directory.

~~~sh
xcrun simctl install "$IPHONE" build/ios-sim-app/JotApp.app
xcrun simctl launch "$IPHONE" com.citrilith.fieldday
~~~

The calendar shortcut opens **Organizer** for staff. Guests get **My tickets** instead. The ellipsis opens the navigation menu and account actions. Use the system Back button or swipe from the left edge to return to the previous screen. An editor opened from **Organizer** goes back there. Reopening a draft on **Program** takes you back to **Program**. Leaving the editor keeps your draft without publishing or queuing an edit. The connection controls stay at the bottom.

The [Jot screen](main.jot) owns navigation and the decision to queue an edit. The [manifest](jotkit.jd) declares routes, toolbar shortcuts, demo profiles, the session resource and the exact fields allowed on disk. JotKit supplies the [account UI](../../../jotkit/apple/JotWireApp.swift), [transport](../../../jotkit/apple/JotWireClient.swift) and [store](../../../jotkit/apple/JotWireStore.swift). The browser and iOS builds use the same [Rust conflict and receipt policy](policy.rs).

To build just the native app from this folder, use the current native CLI and the iOS simulator target. JotKit supplies the Swift code. The app needs the local server to sign in.

~~~sh
jot check . --ux --deny-warnings
jot build . --target ios-sim-app --release --wire-policy policy.rs
~~~

The policy is trusted Rust source. Jot reads it only on explicit request. Use the updated server and both matching clients together. Login now returns the selected profile ID so a client can reject a mismatched identity before opening its storage. This is a sample identity picker. It does not verify a password or prove ownership of a profile.

Open [Fieldday on the web](http://127.0.0.1:4388/). Use **Organizer** on both clients. In the same session, choose **Edit session → Work offline**. Change the title in the browser and the location in iOS, then choose **Save offline** in each. Reconnect one at a time. Check **Program** for both changes. Repeat with different locations and review the conflict on whichever device reconnects second. Applying a choice prepares a draft. **Save changes** publishes it.

For another server port, set `SIMCTL_CHILD_FIELDDAY_PORT=4390` before the launch command and use that port on the web too. Use `ios/build.sh --offline` with cached dependencies or `ios/build.sh --reuse` after a web build with unchanged Jot sources. The simulator links the generated Rust static library directly. The build checks its dependencies for embedded web runtimes.

The [iOS client](../../../jotkit/apple/JotWireClient.swift) owns login, polling and receipt checks. Its [local store](../../../jotkit/apple/JotWireStore.swift) keeps public program fields, organizer drafts and pending commands in a file per event and account. In the loopback demo, login credentials stay in memory. After terminating the demo, select the same profile online or choose **Open offline** and later **Reconnect**. An unexpected outage retries automatically while the app runs. **Work offline** waits for an explicit reconnect. Only **Save offline** schedules automatic delivery. Sign-out removes the selected account's local work for this event.

## Try a last-seat race

1. As **Organizer**, open the desk and add a session with capacity **1 seat**.
2. Open **Rowan** and **Mira** in other tabs. Both see the new session. Start a reservation in each using different sample emails.
3. Confirm one. The other form retains its draft and shows that the session is sold out. The automated test also sends both requests simultaneously to exercise the server constraint.
4. Check the guest in at the desk. Their ticket changes to **Checked in**. Undo the check-in, cancel the ticket as the guest and watch the other form become available again.

## Try an offline conflict

Use two separate browsers or browser profiles on the same computer. Choose **Organizer** in both. The same profile in two tabs shares storage, so Fieldday allows only one tab to edit that organizer's device copy. To test two different organizers in the same browser, select **Organizer** and **Studio**.

1. Open **Organizer → Edit session** for the same session on both devices. Choose **Work offline** in each. This pauses JotWire for the current tab and leaves the computer's network alone.
2. Change the title on the first device and the description on the second. Select **Save offline** on both. Reconnect each device. Both changes should appear without manually saving again.
3. Repeat with different locations. Reconnect one device and wait for **Changes synced**. Then reconnect the other. The second device keeps its edit for review and shows the published location alongside the local value.
4. Choose a location, then **Apply to draft** and **Save changes**. If the server changes again, review the new version before saving. You can also discard the draft and load the published version.

**Typing saves a draft on this device. Save offline authorizes delivery.** A queued editor stays locked while the outcome is uncertain. Ordinary drafts remain editable and private to this browser profile. The automatic queue accepts organizer session creation and edits. Ticket sales, check-in, cancellation and pausing reservations still require a live connection.

## Close and reopen offline in the loopback demo

First visit online and let the service worker install. After closing the browser, reopen the same address in the same browser profile. Choose **Open offline** to resume a draft or edit the cached program. When the connection returns, sign back in to sync. While an authenticated app is open, a real network reconnection starts sync automatically. If you used **Work offline**, choose **Reconnect** to end the simulation.

The browser needs local storage and Web Locks for durable editing. A full or unavailable store shows a warning. Keep the tab open until the problem is resolved. Browser storage can be evicted or cleared. This sample stores public session details and unpublished organizer text in plain text. Anyone using this browser profile can open them. Use fictional data only.

Closing a tab or expiring a credential leaves device edits available for the same organizer and event. **Sign out** clears that device's drafts, scheduled saves and cached program for the selected event and organizer. It cannot recall a change that has already reached the server.

## Follow an edit through JotScript

Open [main.jot](main.jot) and look for `import { wire } from "jot/wire"`. This built-in preview uses the current checkout's compiler and runtime. An older installed CLI may reject the import. See the [JotWire integration guide](../../../jotkit/runtime/OBSERVATIONS.md#call-jotwire-from-jotscript).

1. Open an editor or change a field. The action calls `wire.draft(live.board, checkpoint)` with the accepted values. It can run with only the cached program available.
2. Select **Save offline**. Only this action calls `wire.enqueue(live.board, checkpoint)`. The host checks and persists that draft, then updates the screen's delivery list. Ordinary **Save changes** uses the online service action.
3. Leave the editor to keep the work, or discard the active draft. These actions call `wire.leave` and `wire.discard`. Renaming a button or changing its visual part has no effect on delivery.

The editor reads [delivery status](../../../jotkit/runtime/OBSERVATIONS.md#read-delivery-status) directly. `wire.pendingCount(live.board)` includes queued changes, blocked items and saves awaiting confirmation. `wire.error(live.board)` describes a sync issue. Pass the session ID as a second argument for a blocked change's reason. A local draft alone does not increase the pending count.

During review, `wire.conflicts` identifies overlapping fields. `wire.resolve` returns the combined record once each overlap has a choice. A newer published version invalidates earlier choices. Applying a merge updates the local draft. Publishing remains a separate action.

Both clients apply the same [Rust policy](policy.rs). The [browser](client.mjs) and [iOS client](../../../jotkit/apple/JotWireClient.swift) publish delivery status atomically with the app-specific props for saved drafts, cached sessions, storage availability and confirmed edits. The headless checks below cover failed storage, stale events, repeated edits, interrupted delivery and account replacement.

## What runs where

- [main.jot](main.jot), [helpers.jots](helpers.jots) and [live.jots](live.jots) implement both workflows, draft handling, validation, a session resource and a typed write. [api.json](api.json) is the service contract registered in [jotkit.jd](jotkit.jd). The browser never computes availability from a private guest list.
- [group.rs](group.rs) opts the compiled screen into JotKit's experimental [observation protocol](../../../jotkit/runtime/OBSERVATIONS.md). The [browser host](client.mjs) handles the profile chooser and HTTP. The [adapter](../../../jotkit/host/wire.mjs) observes a scoped snapshot and polls for a newer revision every 500 ms while connected. Quiet responses are empty. It never forwards arbitrary wire messages to the runtime.
- [The server](server/src/main.rs) serves the local site, authentication and sync endpoints, and optional server views. A guest cannot supply their role, owner ID or authoritative totals. Capacity, paused sessions, duplicate emails, ticket ownership, organizer actions and edit versions are checked on every relevant write. State and request receipts are saved together to a replacement file before an update becomes visible. One server can own a data file at a time.
- The server assigns a durable event ID when opening a new or legacy data file. Each login returns that ID. Changing event files on the same port cannot transfer the previous event's queue to a new festival.
- [draft.mjs](draft.mjs) stores an allowlist of editable session fields, the original version, drafts and a pending manual receipt. The tab retains its login separately. In the loopback demo the [service worker](offline-worker.js) installs an integrity-checked application shell. It never caches API responses, credentials, tickets or the roster.
- The [JotWire outbox](../../../jotkit/runtime/src/outbox.rs) and [Fieldday policy](policy.rs) compile to both native Rust and WebAssembly. They validate saved commands, select the next item, construct the write body, decide whether to merge, retry or pause, and check confirmations. The [web adapter](../../../jotkit/host/wire-queue.mjs) and [iOS store](../../../jotkit/apple/JotWireStore.swift) retain existing v1 queue files and browser entries, including request IDs. Each host owns its local storage and connection. The build links the Rust runtime from the same JotKit checkout as those adapters.
- Every queued save checks its exact receipt before delivery. Failed attempts retain their request ID. A confirmed stale version can be merged against the original draft and sent under a fresh ID. A conflict pauses just that row. If both clients picked the same value, the second client can finish without a duplicate write. The editor waits for the observed board to catch up before showing success.
- A manual save persists its request ID and original draft before dispatch. A full store declines the save locally. Rust validates both the submitted fields and the returned program. A lost reply or mismatched success triggers an exact receipt lookup. An accepted save clears only its matching draft once the program has caught up, even if someone has since changed the same field.
- An unapplied request waits for explicit retry. Retrying the same normalized edit uses the original request ID. Each organizer and event has one manual receipt slot per device. Retry or discard an unresolved draft before manually publishing a different session. Other queued sessions can still sync. Only **Save offline** schedules automatic delivery.

## Regression checks

Run from this directory after installing the repository's locked JavaScript dependencies. The first command builds both the server and the browser artifacts.

~~~sh
python3 build.py
cargo test --locked --manifest-path ../../../jotkit/Cargo.toml --features observe-preview --test outbox
cargo test --locked --manifest-path build/Cargo.toml
cargo test --locked --manifest-path server/Cargo.toml
cargo test --locked --manifest-path ../../../jotkit/wire-server/Cargo.toml
node --test ../../../jotkit/tests/wire.mjs ../../../jotkit/tests/wire-dom.mjs ../../../jotkit/tests/outbox.mjs
node --test tests/compiled.mjs tests/drafts.mjs tests/worker.mjs tests/sync.mjs
~~~

CI runs those checks. One compiled test launches a temporary local server and mounts two independent copies of the real Wasm app with jsdom. The guests contend for one seat, cancel and retry without retyping. The test also counts full snapshot reads to detect redundant network calls. A second compiled test checks conflict resolution against a newer revision that arrives mid-review.

For the additional four-browser exercise run `node tests/browser.cjs` with Playwright and Chromium installed. Optionally set `CHROMIUM_PATH` for a custom executable. The test uses isolated headless contexts, a random loopback port and a temporary data directory. It tests the simultaneous writes, live validation and focus, lost booking replies, concurrent organizer edits, reconnecting after a check-in, sign-out and an expired session with an empty HTTP 401. Never point tests at a working event's data file.

Run `node tests/offline.cjs` for both organizer reconnect orders in headless Chromium. The test disables the network inside isolated browser contexts, reloads offline, merges independent changes, resolves competing locations, drops requests and responses separately, checks an unrelated receipt and verifies cache and sign-out behavior. The browser tests use temporary event files and do not run in CI.

Run `node tests/devices.cjs` for one organizer with two independent Chromium profiles. It restarts the browser offline, changes the order of reconnection, loses a request and a response, runs two queued sessions, simulates full storage and checks a competing tab. It also restarts the server with a different event file on the same port and verifies the queued creation only reaches the original festival after a new login.

### Native regression checks

On macOS, `ios/build.sh` followed by `ios/check.sh` runs the native adapter and certificate tests. Then run `python3 ../../../jotkit/tests/fieldday/remoteRoundTrip.py`. This creates temporary accounts, a private CA and a protected loopback event. It runs the HTTPS browser tests, then pairs Chromium with the Apple client linked against the compiled Rust group. It checks that one offline location edit and one title edit produce exactly two receipts. No simulator or phone is needed.

For [server-driven booking recovery](../../../jotkit/apple/SERVER-VIEWS.md#recovering-an-unanswered-submission), run `bash ios/check.sh --recovery` on macOS after `ios/build.sh`. It needs cached Rust dependencies and a server with the `server-ui` feature. The script builds this server offline unless you set `FIELDDAY_SERVER` to a local binary. The test drops a successful reservation response, renders eight newer layouts, and checks both a retry and a complete client process restart. The native client and the HTML tickets page must show one reservation. It uses a temporary event on loopback and does not install or open an app.

For saved sign-ins, run `node tests/sessions.cjs` after the web build. On macOS, set `IPHONE` to the UDID of an already booted, disposable simulator named `Fieldday isolated …`, set `AXE` and `JOT` to the tools, and run `python3 ../../../jotkit/tests/fieldday/sessionSimulator.py`. Both checks create a temporary HTTPS service with disposable credentials. The simulator check installs a separate test app. To cover the script-free desk and server-driven native layouts, point `FIELDDAY_SERVER` at a binary built with `--features server-ui` and append `--views` to each command. Add `--guest` after `--views` on the simulator to test Rowan instead of Organizer.

For a two-event test, set `FIELDDAY_SERVER` to the server with the `server-ui` feature and `CITRUSCON_SERVER` to the CitrusCon server binary. Run `python3 ../../../jotkit/tests/fieldday/sessionSimulator.py --switch`. It uses independent guest accounts, checks a draft across a switch, relaunches the app, takes one service offline and verifies separate sign-outs.

For secure simulator sign-in, build the `ios-sim-app` target with the HTTPS settings above and point `JOT_APP` to the generated bundle. Supply `FIELDDAY_URL` and a disposable alphanumeric desk password in `FIELDDAY_PASSWORD` through the test environment. Run `node tests/auth.cjs` with the isolated simulator settings below. Remove both variables before running the loopback tests.

Run `node tests/navigation.cjs` with the isolated simulator and environment described below. Run simulator tests one at a time. This check exercises the system toolbar, Back, edge swipe and menu, then compares the organizer draft, queue and server data with their expected values. A separate guest session opens tickets, leaves a reservation and reopens it with the name intact. Neither journey should publish a change.

Run `node tests/auth.cjs` to check two guest accounts with the same event revision, sign-out, an empty 401 during ticket cancellation and an explicit retry after signing in. It uses the generated simulator bundle, as do the other two simulator tests. To override the bundle path for all three, set `JOT_APP`.

After the simulator build, run `ios/check.sh` for transport, storage, binding and table checks and `node ../../../jotkit/tests/apple-group.mjs --headless` for the Apple group bridge. These run without opening windows.

For the paired test use a disposable, already booted iPhone 17 simulator named with the prefix `Fieldday isolated `. Set `IPHONE` to its UDID and `AXE` to the path of the AXe simulator accessibility CLI, then run `node tests/ios.cjs` with Playwright and Chromium installed. The test installs and terminates the sample app on that simulator. It uses a fresh event, a loopback relay for the iOS connection and an isolated headless browser. It exercises process restart, both conflict orders, interruption and dropped responses to queued and manual saves. It checks actual server receipts and rendered results. Set `EVENT_QA` to an existing directory for screenshots. This macOS test runs separately from CI.

## Limits

The HTTPS path supports physical iPhones and browsers. External identity providers, email delivery, payments and background delivery while closed are outside the example. Offline delivery covers organizer session edits and creation. Reservations and check-in require a connection. Each device can queue one pending change per session and one new session at a time. The transport uses JSON over HTTPS (HTTP on loopback for the demo) with full authorized snapshots and a revision check. It does not require a WebSocket connection. The server limits the largest complete board to 63 KiB, retains at most 10,000 successful request receipts per event and accepts up to 256 concurrent sessions. The runtime limit is 64 KiB per observed value. An oversized change is rejected without publishing partial state. Larger events need narrower, separately authorized views or a new projection strategy.
