# Fieldday with JotWire

A browser application for one shared festival. The guest and organizer screens run in compiled Jot and JotScript. Each browser tab owns one WebAssembly session. A local Rust process owns bookings, check-in, permissions and session details. The [standalone version](../) still works without a server.

## Run locally

Use a checkout with the standalone Jot command on your PATH, Python 3, Rust 1.89 or newer and the wasm32-unknown-unknown target. This example server requires macOS or Linux. From this directory run

~~~sh
python3 build.py --serve
~~~

Open the loopback address printed by the server. Use **New tab** in the account bar for each additional profile. To select another port or start a fresh event without deleting the first, use `python3 build.py --serve --port 4390 --data data/second.json`. Stop the server with Control-C. Add `--offline` for a build with cached dependencies. Use `JOT=/path/to/jot` to select a particular CLI.

The four sample accounts are intentionally selectable by anyone with access to this local server. Use fictional names and addresses. There is no password check. Each login issues a distinct in-memory bearer session, expiring after 12 hours or a restart. The browser keeps that credential in session storage for reloads. Signing out clears the current profile. Guest profiles see only their own tickets. Both organizers can view all reservations and check guests in. Users of the same demo profile share that profile's tickets.

## Try a last-seat race

1. As **Organizer**, open the desk and add a session with capacity **1 seat**.
2. Open **Rowan** and **Mira** in other tabs. Both see the new session. Start a reservation in each using different sample emails.
3. Confirm one. The other form retains its draft and shows that the session is sold out. The automated test also sends both requests simultaneously to exercise the server constraint.
4. Check the guest in at the desk. Their ticket changes to **Checked in**. Undo the check-in, cancel the ticket as the guest and watch the other form become available again.

## Try an offline conflict

1. Open **Organizer** and **Studio** in separate tabs. Both profiles have organizer access and separate sessions. In each, go to **Organizer → Edit session** for the same session. Choose **Work offline** in each tab. This pauses that tab’s JotWire connection. It does not change your computer's network.
2. Change the location in both tabs. Change the title in one and the description in the other. To check recovery, reload one tab and choose **Resume draft**. For a real network cut, first load the application online and let its service worker install.
3. In either tab choose **Reconnect**, wait for **Live**, then **Save changes**. Reconnect the other tab. It will show the published location and your draft, along with changes to the other fields.
4. Choose a location, then **Apply to draft**. The title and description are combined. Check the resulting fields before choosing **Save changes**. A further remote revision invalidates the previous choices. You can also discard your draft and load the published version.

A reconnect never publishes a draft. If a save was already sent and the reply was lost, Fieldday checks the server's receipt before interpreting the latest board. If the server did not receive the command, the organizer can retry the same unchanged edit with the original request ID. A missing receipt cannot prove a request will never arrive, so the client does not resubmit it automatically.

## What runs where

- [main.jot](main.jot), [helpers.jots](helpers.jots) and [live.jots](live.jots) implement both workflows, draft handling, validation, a session resource and a typed write. [api.json](api.json) is the service contract registered in [jotkit.jd](jotkit.jd). The browser never computes availability from a private guest list.
- [group.rs](group.rs) opts the compiled screen into JotKit's experimental [observation protocol](../../../jotkit/runtime/OBSERVATIONS.md). The [browser host](client.mjs) handles the profile chooser and HTTP. The [adapter](../../../jotkit/host/wire.mjs) observes a scoped snapshot and polls for a newer revision every 500 ms while connected. Quiet responses are empty. It never forwards arbitrary wire messages to the runtime.
- [The server](server/src/main.rs) serves only the local site and five endpoints. A guest cannot supply their role, owner ID or authoritative totals. Capacity, paused sessions, duplicate emails, ticket ownership, organizer actions and edit versions are checked on every relevant write. State and request receipts are saved together to a replacement file before an update becomes visible. One server can own a data file at a time.
- A confirmed write reuses the returned full snapshot for its new watch. A refusal or missing receipt triggers a fresh read. The adapter never automatically resubmits a write. On interruption, the last board stays visible and the adapter retries reads with increasing delays. Check the current ticket or session before manually trying again.
- [seed.json](seed.json) supplies the same three sessions and seven sample tickets as the offline example. The server writes changes to `data/fieldday.json` by default. The browser keeps only the selected organizer form fields, their original version and a pending editor receipt in tab-scoped draft storage. An expired session or sign-out clears them. Guest form text stays in memory. [The service worker](offline-worker.js) installs an integrity-checked application shell and never stores API calls, credentials, tickets or the roster. Offline relaunch requires a previously loaded shell, the same signed-in tab and available session storage. Start with an open editor to work through a disconnection. After a reload, the saved draft can be resumed without displaying cached guest data. Closing the tab can lose the draft.

## Regression checks

Run from this directory after installing the repository's locked JavaScript dependencies. The first command builds both the server and the browser artifacts.

~~~sh
python3 build.py
cargo test --locked --manifest-path server/Cargo.toml
node --test ../../../jotkit/tests/wire.mjs ../../../jotkit/tests/wire-dom.mjs
node --test tests/compiled.mjs tests/drafts.mjs tests/worker.mjs
~~~

CI runs those checks. One compiled test launches a temporary local server and mounts two independent copies of the real Wasm app with jsdom. The guests contend for one seat, cancel and retry without retyping. The test also counts full snapshot reads to detect redundant network calls. A second compiled test checks conflict resolution against a newer revision that arrives mid-review.

For the additional four-browser exercise run `node tests/browser.cjs` with Playwright and Chromium installed. Optionally set `CHROMIUM_PATH` for a custom executable. The test uses isolated headless contexts, a random loopback port and a temporary data directory. It tests the simultaneous writes, live validation and focus, lost booking replies, concurrent organizer edits, reconnecting after a check-in, sign-out and an expired session with an empty HTTP 401. Never point tests at a working event's data file.

Run `node tests/offline.cjs` for both organizer reconnect orders in headless Chromium. The test disables the network inside isolated browser contexts, reloads offline, merges independent changes, resolves competing locations, drops requests and responses separately, checks an unrelated receipt and verifies cache and sign-out behavior. The browser tests use temporary event files and do not run in CI.

## Limits

This is a local web preview. It has no remote access, real identity provider, email delivery, payments, native app or offline write queue. The transport uses JSON over HTTP with full authorized snapshots and a revision check. It does not require a WebSocket connection. The server limits the largest complete board to 63 KiB, retains at most 10,000 successful request receipts per event and accepts up to 256 concurrent sessions. The runtime limit is 64 KiB per observed value. An oversized change is rejected without publishing partial state. Larger events need narrower, separately authorized views or a new projection strategy.
