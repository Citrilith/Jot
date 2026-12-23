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
5. Open [Expo](http://127.0.0.1:4389/desk?page=expo) and try [A02 · Moonlit Margins](http://127.0.0.1:4389/desk?page=expo&booth=A02). You can tap the drawing or choose a name. The browser also filters by name, district and category. On iOS open the expanded map and pinch to zoom or choose a booth from Map locations. Tapping a booth keeps the view in place. Tap the selected name at the top to read details without losing your zoom.

## Explore the venue

The [venue map](http://127.0.0.1:4389/desk?page=map) is a fictional, five-level convention center. On iOS, drag the cutaway to rotate the building or tap a floor to bring it into focus. The building stays in place when you switch floors or rooms. The browser uses ordinary floor and room links. Use the dedicated drawings for exact booth locations.

| Floor | Destinations |
| --- | --- |
| 1 | Badge desk, Citrus Arcade, Tabletop Hall |
| 2 | The Forge, Prism Studio, The Grove |
| 3 | [Expo Hall](http://127.0.0.1:4389/desk?page=expo) with 216 numbered exhibits across Willow Market and Skyward Quay, a demo stage and play tables |
| 4 | [Artist Alley](http://127.0.0.1:4389/desk?page=expo&hall=alley) with 240 tables in rows A–L across Inkspire Court and Emberforge |
| 5 | Summit Stage and Sky Terrace |

The [PAX West show maps](https://west.paxsite.com/en-us/info/show-maps.html) inspired the contrast between major exhibitors, small stalls and open circulation areas. The two halls, Lantern Bridge, floor numbering, landmarks and exhibitors are original demo material. These maps cannot be used for real-world wayfinding.

On Level 3, Willow Market covers the 100, 300–500 and 900–1300 aisles. Skyward Quay covers the 200, 600–800 and 1400–1800 aisles. Each aisle has 12 booths. On Level 4, tables 01–05 and 11–15 are in Inkspire Court, and 06–10 and 16–20 are in Emberforge. The central banks keep the original 01–10 numbers on each row.

The [directory](views/expo.json) holds names, descriptions, directions and a rectangle per exhibitor in the appropriate 1200 × 1440 drawing. [Expo](views/atlas.svg) and [Artist Alley](views/alley.svg) each have an SVG for the web and a 2× PNG for iOS. IDs are unique across floors. Existing booth links select the correct floor automatically. The iPhone uses the same footprints to draw the 3D overview. Heights are illustrative.

Run `node maps.cjs` with Sharp installed to regenerate both SVGs, their PNGs and the directory from the map generator and vendor catalog. Rerun the tests and rebuild the server after every artwork change.

## Native preview

The [base styles](views/native.json) and resolved Jot document travel over the [JotKit server view protocol](../../jotkit/apple/SERVER-VIEWS.md). Hosts that request visuals also receive [glass and motion styles](views/effects.json) and [model scenes](views/scenes.json). The iOS host draws the arcade and badge locally. It respects Reduce Motion. Hosts with presentation controls also receive [native layout hints](views/presentations.json) and interactive maps. Older hosts can browse each floor’s complete directory and read booth details without loading a map that would exceed their 128-point limit.

The Expo tab switches between the two floor plans. The list icon opens a searchable directory. Tap a name or a number on the drawing, then tap its selected label for details and directions. Selecting a different booth keeps the map and its zoom in place. The expanded map supports up to 12× zoom.

1. Generate the [Fieldday project](../fieldday/live/README.md) with this checkout’s Jot CLI. Use the HTTPS project for a phone or a loopback build for an isolated simulator.
2. Run `python3 ios/attach.py ../fieldday/live/build/ios-project/JotHost` **before signing**. For a staged simulator bundle pass the path to its unsigned `.app` instead. Rerun this step after every export, host or certificate change. Use a clean output directory for a single-event build. The extra configuration is a signed resource and inherits Fieldday’s connection policy, with separate CitrusCon storage and guest accounts.
3. For a phone, run the server with `--phone /private/path/service.json` in addition to the same `--port` and `--data` arguments. The file contains `listen` (private IP and port), `origin` (matching HTTPS URL), `cert`, `key` and `credentials` (absolute paths to the TLS chain, private key and existing Fieldday demo accounts file). Keep these outside the project. The host and trust chain must match Fieldday’s. The default CitrusCon port is 48444. Override with `ios/attach.py … --port NUMBER` before signing. The phone endpoint accepts Mira and Rowan only. Browser sessions and the password-free demo login stay on loopback. Both listeners share the reservation file.
4. For the [app login](#one-app-login) build, sign in first and then choose **CitrusCon**. For builds with independent event logins, select the **CitrusCon** card at sign-in and choose Mira or Rowan. On the private phone service, the form pre-fills the username (`mira` or `rowan`) and focuses the secure password field. The username must match the chosen profile. If your password manager fills a different account, choose that profile before signing in. The next launch preselects the last event you chose. With a saved sign-in, it reconnects to the event if the server is reachable. To switch without signing out, open the top-right **…** menu and choose **Fieldday** or **CitrusCon** under **Switch event**. Use the same profile in the web demo to compare bookings. Refresh the browser after a change on iOS. For the simulator, use the loopback server on port 4389 or set `CITRUSCON_PORT` at launch.

### One app login

The Fieldday iPhone preview uses **one app login**. Enter your username and password once. The app opens **Choose event** after sign-in or a verified relaunch. Rowan and Mira can choose Fieldday or CitrusCon. Organizer and Studio have access to Fieldday only. Use **… → Switch event** to change events, or **Sign out** to close the entire app session.

1. Configure the two private services with the same verifier file and ticket directory as described [below](#sign-in-once-for-both-events). Run the current Fieldday server with `--partner-dir` and `--session-file`. CitrusCon only needs temporary guest access in this mode.
2. From `examples/citruscon`, run `python3 ios/attach.py ../fieldday/live/build/ios-project/JotHost --app-login` before signing. Use this flag on its own. On first launch the host retires this installation’s older per-event sign-ins. Account passwords and event data stay in place.
3. Run `python3 ../../jotkit/tests/fieldday/sessionSimulator.py --app-login` with the [Fieldday simulator environment](../fieldday/live/README.md) and both server binaries to test login, permissions, switching, retry and global sign-out.

Fieldday must be reachable for a fresh login or saved-session check. Opening CitrusCon uses a [one-use ticket](../../jotkit/wire-server/README.md#one-native-app-login). If CitrusCon is unavailable, Fieldday still works. Select CitrusCon again when its service returns. A saved sign-in stores a single app credential. The browser previews retain their existing login flows.

### Sign in once for both events

An alternative build with `--shared-sign-in` keeps separate event sessions. In this mode, choose **Rowan** or **Mira** in either event. Leave **Sign in to both events** on and enter your password once. Use the **…** menu to switch. **Keep me signed in for 30 days** applies to both events when both services support saved sessions. Turn it off for a one-time visit.

The switch appears on a fresh guest login when the other event has no active or saved sign-in. An existing sign-in stays intact. Choosing **Sign out** in one event leaves the other open. If one server is unavailable, the first sign-in still works and the app identifies the event that needs a separate sign-in.

To enable this in the private preview, run both HTTPS services on the same Mac with the same account verifier file and separate session files.

1. Create an empty directory with `mkdir -m 700 /private/path/event-tickets` outside both public directories. Only the account running the two services should have access.
2. Add `--partner-dir /private/path/event-tickets` to Fieldday’s HTTPS command. Set `"partnerDir": "/private/path/event-tickets"` in CitrusCon’s private phone configuration.
3. Pass `--shared-sign-in` to `ios/attach.py` when staging the unsigned app. The two signed event configurations must use the same HTTPS host and trust settings on distinct ports. Omitting the flag keeps sign-ins independent.

The [one-use exchange](../../jotkit/wire-server/README.md#paired-native-guest-sign-in) is limited to guest profiles. Organizer, browser and loopback demo sign-ins stay separate. Run the two-event simulator test with `python3 ../../jotkit/tests/fieldday/sessionSimulator.py --shared` using the same environment as `--switch`.

### Remember a CitrusCon guest

Add `"sessionFile": "/private/path/citruscon-sessions.json"` to the phone configuration for the optional JotWire [remembered device flow](../../jotkit/runtime/OBSERVATIONS.md#remembered-devices). Put that file in a directory with permissions `0700`. Use a different session file for each service even if they share the same password file. Omit this field to keep temporary logins.

| Entry in the Fieldday app | Phone port in the example | Who can sign in | Saved session |
| --- | --- | --- | --- |
| Fieldday (Common Ground) | 48443 | Guests and organizers | Fieldday server with `--session-file` |
| CitrusCon | 48444 | Mira or Rowan | CitrusCon server with `sessionFile` |

Both phone services must run to test both events. A working Fieldday server says nothing about CitrusCon availability. If a saved guest sees **Retry**, check that event's server and the network before changing credentials. The loopback browser preview uses its existing demo profile switcher and has no password prompt.

The iPhone app turns the Jot navigation links into five native tabs for Schedule, My plan, Tickets, Map and Expo. The book in the toolbar opens Guide. Selecting a tab starts at its root. Session details use system Back. Room, floor and booth changes stay on the same screen. The browser keeps all six navigation links.

This guest preview needs the server online. Organizer tools and offline synchronization remain in Fieldday. The model format supports a bounded set of shapes and local interactions. Web and iOS render the same designs with separate drawing code.

Reservations use the existing book and cancel operations. Resource IDs from 1 to 999 refer to seats, and 1000 plus the session ID refers to a personal plan entry. A cancellation includes the ticket serial so an old confirmation cannot release a replacement ticket. The server uses a single local writer with a locked file, atomic writes and up to 10,000 stored request receipts. Keep the catalog fixed for each data file. Search on the native host is transient and changing the day or track clears the search phrase.

## Verify

Run `python3 tests/sessions.py` with `CITRUSCON_SERVER` and `FIELDDAY_SERVER` pointing to the two executables. It provisions disposable guests and runs a temporary loopback HTTPS service. It checks resume across restarts, ticket privacy, logout, revocation and older clients. It never needs a connected phone or existing login.

For the iOS guest journey, use [Fieldday’s isolated simulator setup](../fieldday/live/README.md) and run `python3 ../../jotkit/tests/fieldday/sessionSimulator.py --citruscon`. The test selects CitrusCon inside Fieldday, verifies Rowan returns to the schedule, then checks server restart, offline retry, sign-out and the one-time login option.

```sh
python3 tests/attach.py
cargo test --locked
cargo clippy --locked --tests -- -D warnings
cargo build --locked
node tests/check.cjs
```

The last command needs Node with Playwright and headless Chromium available. Set `CHROMIUM_PATH` for a nondefault browser executable. Each suite starts a new ephemeral server and disposable database. Tests cover empty plans, schedule filters, map links, booking contention, retries, stale cancellations, persistence, keyboard and touch input, motion controls, focus, narrow viewports and the script-free fallback.

For the optional cross-client test, set `IPHONE` to the UDID of an already booted disposable simulator named `Fieldday isolated…` with the Fieldday loopback server-views build installed. Set `AXE` to the AXe executable if it is outside PATH. Run `node tests/check.cjs --ios`. With the extra event installed, this also checks the event preference after a cold launch, native tabs, Guide, score, pause, badge flip, room and floor changes, and inline and expanded booth selection at different zoom levels. The test launches and terminates the installed simulator app with a private port override. It never opens Simulator.app or operates a physical device.

On macOS, verify that the drawing and projected booths agree, and that taps select the right floor at different widths and camera angles. From this folder, run the following commands.

```sh
mkdir -p target
swiftc -swift-version 6 -parse-as-library -D JOT_BUILDING_TEST ../../jotkit/apple/JotBuilding.swift tests/building.swift -o target/check-building
target/check-building views/expo.json
```

To check a branded app on macOS, set `APP` to its built `.app` directory. This tests the actual Core Text faces and weights without installing the app.

```sh
swiftc -swift-version 6 -parse-as-library ../../jotkit/apple/JotTypefaces.swift tests/typefaces.swift -o target/check-faces
target/check-faces "$APP"
```
