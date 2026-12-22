# CitrusCon

A fictional two-day Citrilith Games convention in Seattle. One [Jot screen](views/page.jot) drives the server-rendered website and a native JotKit guest experience. The [Rust service](src/main.rs) owns the program, profiles, availability and reservations. The venue, people, dates, games program and tickets are demo material. No payments, emails or live registrations.

## Run the local demo

Use a Mac with Rust 1.89 or newer and Bun for the compiler build. From this folder, run the following command.

```sh
cargo run --locked -- --port 4389 --data target/citruscon.json
```

Open [CitrusCon](http://127.0.0.1:4389/desk). Use `--port 0` to choose an available port and open the printed address. The executable embeds all assets. Rebuild after editing them. Reuse the data file to keep plans across restarts or choose a new path for a fresh convention. The service only listens on loopback. Use fictional public demo profiles only. It has no password authentication, external services or production ticketing.

## Take a tour

1. Open **Inside AetherVale**, tap its location and explore Summit Stage. The fictional three-level map borrows the idea of stacked event spaces from [Seattle Convention Center’s Summit plans](https://seattleconventioncenter.com/sites/default/files/2022-06/SCC_Summit_Floor_Plans_Booklet_2022-06-14.pdf#page=12). All room names and directions are invented.
2. Save **Sketch a Spell**, then reserve the single seat at **Crosswind One-on-One**. My plan shows both. Their times overlap, so you can only reserve one.
3. Use the name in the header to switch between Mira and Rowan. Open the coaching session as Rowan. It should be full. Cancel Mira’s ticket, switch back to Rowan and try again. Each profile has a separate plan. A web refresh shows changes from another client.
4. Tap the arcade machine or press Space or Enter to play. Pause with its corner control. Flip the holographic souvenir on **Tickets** for a challenge. The artwork, reflections and motion use local browser enhancements. All booking, search and map flows also work with JavaScript disabled.

## Native preview and limits

The [native styles](views/native.json) and resolved Jot document travel over the existing [JotKit server view protocol](../../jotkit/apple/SERVER-VIEWS.md). An unchanged loopback Fieldday test build can open the convention from the Mira or Rowan guest login. Its original launcher and top-level title remain Fieldday. The system menus, navigation, fields and buttons are native. The host has no server-driven 3D, backdrop effects or arbitrary browser scripts. There is no phone deployment, organizer console or offline synchronization in this demo.

Reservations use the existing book and cancel operations. Resource IDs from 1 to 999 refer to seats, and 1000 plus the session ID refers to a personal plan entry. A cancellation includes the ticket serial so an old confirmation cannot release a replacement ticket. The server uses a single local writer with a locked file, atomic writes and up to 10,000 stored request receipts. Keep the catalog fixed for each data file. Search on the native host is transient and changing the day or track clears the search phrase.

## Verify

```sh
cargo test --locked
cargo clippy --locked --tests -- -D warnings
cargo build --locked
node tests/check.cjs
```

The last command needs Node with Playwright and headless Chromium available. Set `CHROMIUM_PATH` for a nondefault browser executable. Each suite starts a new ephemeral server and disposable database. Tests cover empty plans, schedule filters, map links, booking contention, retries, stale cancellations, persistence, keyboard and touch input, motion controls, focus, narrow viewports and the script-free fallback.

For the optional cross-client test, set `IPHONE` to the UDID of an already booted disposable simulator named `Fieldday isolated…` with the Fieldday loopback server-views build installed. Set `AXE` to the AXe executable if it is outside PATH. Run `node tests/check.cjs --ios`. The test launches and terminates the installed simulator app with a private port override. It never opens Simulator.app or operates a physical device.
