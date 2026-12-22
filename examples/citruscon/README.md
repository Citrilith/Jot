# CitrusCon

A fictional two-day Citrilith Games convention in Seattle. One [Jot screen](views/page.jot) drives the server-rendered website and a native JotKit guest experience. The [Rust service](src/main.rs) owns the program, profiles, availability and reservations. The venue, people, dates, games program and tickets are demo material. No payments, emails or live registrations.

## Run the local demo

Use a Mac with Rust 1.89 or newer and Bun for the compiler build. From this folder, run the following command.

```sh
cargo run --locked -- --port 4389 --data target/citruscon.json
```

Open [CitrusCon](http://127.0.0.1:4389/desk). Use `--port 0` to choose an available port and open the printed address. The executable embeds all assets. Rebuild after editing them. Reuse the data file to keep plans across restarts or choose a new path for a fresh convention. The default service listens on loopback. Anyone on the Mac can use the demo profiles without a password. Use sample data only. The optional phone listener below requires guest credentials.

## Use Citrilith fonts in a private build

The default build uses system fonts. To enable the four variable faces, set the following in the shell where you run Cargo and the iOS attachment step. Use the directory containing your own copies.

```sh
export CITRUSCON_FONTS="$HOME/Library/Fonts"
```

The expected files are `CitrilithTextAlpha12-Roman.ttf`, `CitrilithSprintAlpha12-Roman.ttf`, `CitrilithOrbitAlpha12-Roman.ttf` and `CitrilithValeDisplayAlpha12-Roman.ttf`. Text handles reading, Sprint covers headings and controls, Orbit identifies the event, and Vale Display accents Guild Faire vendor names.

Keep these files outside Git. The local web executable embeds the fonts and serves them only on loopback. The phone uses copies bundled before signing. Both builds contain the raw assets, so keep them private unless you have redistribution rights. To switch back, run `unset CITRUSCON_FONTS`, rebuild the web executable and use a fresh iOS staging directory.

## Take a tour

1. Open **Inside AetherVale**, tap its location and explore Summit Stage. The rooms and directions are fictional.
2. Save **Sketch a Spell**, then reserve the single seat at **Crosswind One-on-One**. My plan shows both. Their times overlap, so you can only reserve one.
3. Use the name in the header to switch between Mira and Rowan. Open the coaching session as Rowan. It should be full. Cancel Mira’s ticket, switch back to Rowan and try again. Each profile has a separate plan. A web refresh shows changes from another client.
4. Tap the arcade machine or press Space or Enter to play. Pause with its corner control. Flip the holographic souvenir on **Tickets** for a challenge. Booking, search and booth links work in the browser with JavaScript disabled.
5. Open [Expo](http://127.0.0.1:4389/desk?page=expo) and try [A02 · Moonlit Margins](http://127.0.0.1:4389/desk?page=expo&booth=A02). You can tap the drawing or choose a name. The browser also filters by name, zone and category. On iOS open the expanded map and pinch to zoom or choose a booth from Map locations. Tapping a booth keeps the view in place. Tap the selected name at the top to close the expanded map and read details.

## The Guild Faire

The illustration takes its proportions from [Seattle Convention Center’s Summit Level EX plan](https://seattlecc.com/wp-content/uploads/2026/04/SCC_Summit_Floor_Plans_Booklet_2026-04-13.pdf#page=4). The hall is rotated to put Hall 1 at the top. At two drawing units per foot the 540 × 270 ft rectangle spans 540 × 1,080 units. Hall 1, Swing and Hall 2 take 180, 60 and 300 feet respectively. The illustrated surroundings, lobby, amenities, vendor placements and directions are fictional. Use this only for the demo.

Hall 1 holds 60 artist tables in rows A–F. Cross the compass in Swing to reach Hall 2 and 24 numbered exhibits. The [directory](views/expo.json) defines one rectangle per vendor in a 1200 × 1440 coordinate system. The [SVG](views/atlas.svg) and its [2× PNG](views/atlas.png) share that space. If the artwork changes, regenerate the PNG from this folder with Sharp installed and rerun the tests.

```sh
node -e "require('sharp')('views/atlas.svg',{density:144}).resize(2400).png({palette:true,colours:256,dither:0}).toFile('views/atlas.png')"
```

## Native preview

The [base styles](views/native.json) and resolved Jot document travel over the [JotKit server view protocol](../../jotkit/apple/SERVER-VIEWS.md). Hosts that request visuals also receive [glass and motion styles](views/effects.json), [model scenes](views/scenes.json) or the interactive map. The iOS host draws the arcade and badge locally. It respects Reduce Motion. Older clients receive the base layout with ordinary directory links.

1. Generate the [Fieldday project](../fieldday/live/README.md) with this checkout’s Jot CLI. Use the HTTPS project for a phone or a loopback build for an isolated simulator.
2. Run `python3 ios/attach.py ../fieldday/live/build/ios-project/JotHost` **before signing**. For a staged simulator bundle pass the path to its unsigned `.app` instead. Rerun this step after every export, host or certificate change. Use a clean output directory for a single-event build. The extra configuration is a signed resource and inherits Fieldday’s connection policy, with separate CitrusCon storage and guest accounts.
3. For a phone, run the server with `--phone /private/path/service.json` in addition to the same `--port` and `--data` arguments. The file contains `listen` (private IP and port), `origin` (matching HTTPS URL), `cert`, `key` and `credentials` (absolute paths to the TLS chain, private key and existing Fieldday demo accounts file). Keep these outside the project. The host and trust chain must match Fieldday’s. The default CitrusCon port is 48444. Override with `ios/attach.py … --port NUMBER` before signing. The phone endpoint accepts Mira and Rowan only. Browser sessions and the password-free demo login stay on loopback. Both listeners share the reservation file.
4. Select the **CitrusCon** card at sign-in and choose Mira or Rowan. The next launch preselects the last event you chose and asks you to sign in again. To change events from a live session, use the top-right menu to sign out. Use the same profile in the web demo to compare bookings. Refresh the browser after a change on iOS. For the simulator, use the loopback server on port 4389 or set `CITRUSCON_PORT` at launch.

The iPhone app turns the Jot navigation links into five native tabs for Schedule, My plan, Tickets, Map and Expo. The book in the toolbar opens Guide. Selecting a tab starts at its root. Session details use system Back. Room, floor and booth changes stay on the same screen. The browser keeps all six navigation links.

This guest preview needs the server online. Organizer tools and offline synchronization remain in Fieldday. The model format supports a bounded set of shapes and local interactions. Web and iOS render the same designs with separate drawing code.

Reservations use the existing book and cancel operations. Resource IDs from 1 to 999 refer to seats, and 1000 plus the session ID refers to a personal plan entry. A cancellation includes the ticket serial so an old confirmation cannot release a replacement ticket. The server uses a single local writer with a locked file, atomic writes and up to 10,000 stored request receipts. Keep the catalog fixed for each data file. Search on the native host is transient and changing the day or track clears the search phrase.

## Verify

```sh
python3 tests/attach.py
cargo test --locked
cargo clippy --locked --tests -- -D warnings
cargo build --locked
node tests/check.cjs
```

The last command needs Node with Playwright and headless Chromium available. Set `CHROMIUM_PATH` for a nondefault browser executable. Each suite starts a new ephemeral server and disposable database. Tests cover empty plans, schedule filters, map links, booking contention, retries, stale cancellations, persistence, keyboard and touch input, motion controls, focus, narrow viewports and the script-free fallback.

For the optional cross-client test, set `IPHONE` to the UDID of an already booted disposable simulator named `Fieldday isolated…` with the Fieldday loopback server-views build installed. Set `AXE` to the AXe executable if it is outside PATH. Run `node tests/check.cjs --ios`. With the extra event installed, this also checks the event preference after a cold launch, native tabs, Guide, score, pause, badge flip, room and floor changes, and inline and expanded booth selection at different zoom levels. The test launches and terminates the installed simulator app with a private port override. It never opens Simulator.app or operates a physical device.

To check a branded app on macOS, set `APP` to its built `.app` directory. This tests the actual Core Text faces and weights without installing the app.

```sh
swiftc -swift-version 6 -parse-as-library ../../jotkit/apple/JotTypefaces.swift tests/typefaces.swift -o target/check-faces
target/check-faces "$APP"
```
