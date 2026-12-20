# Jot Voice

This example uses one checked [Jot view](screen/main.jot) and a Rust room. The same requests work in an isolated browser file, an on-device demo and a shared Mac server. A live server can ask [Soniox Omnio](https://docs.soniox.com/omnio) to change the screen. No model-generated script or URL runs in the browser or on the phone.

Start with [the walkthrough](START.md) for the packaged example. The instructions here are for maintainers working in the repository.

## Boundaries

| Layer | Responsibility |
| --- | --- |
| [Jot and JotScript](screen/main.jot) | Render the typed [surface](screen/surface.jots), derive completion counts, expose enabled buttons and emit revision-scoped tap, Clear and Undo requests. |
| [Room](server/src/screen.rs) | Validate titles, sections, labels, counts and UTF-8 size before committing. Assign event IDs, retain 12 prior screens and reject old room IDs or revisions. |
| [Local commands](server/src/demo.rs) | Recognize a small vocabulary such as `Make a checklist Groceries: milk, bread` and `Add a counter for guests`. There is no local AI model. |
| [Offline adapter](offline/src/lib.rs) | Expose the same room over the JotKit ABI. Web loads a second Wasm module. iOS links the generated screen and the room into one static library. |
| [Server](server/src/main.rs) | Accept paired WebSockets, keep one temporary shared room, broadcast snapshots and allow at most one active provider conversation per process. |
| [Soniox adapter](server/src/omnio.rs) | Start an authenticated WebSocket on explicit request, handle state, tools, typed turns and audio, and filter replies. |
| [iPhone](app/VoiceLink.swift) and [browser](web/client.mjs) | Manage transport, mode changes, audio permissions, playback, captions, stopping and reconnection. Neither client receives the permanent API key. |

Clear removes the controls in one reversible step. It keeps the conversation and up to 12 prior screens in memory. It does not erase any external records. A typed `clear` request can go straight to the room. A spoken clear goes through the separate revision-checked `clear_screen` tool.

The tool [schema](server/src/schema.json) allows checklists, single-choice groups, counters and notes. A screen may have up to six sections and thirty rows. The [state channel](https://docs.soniox.com/omnio/state) holds one serialized screen of up to 4,000 UTF-8 bytes including its revision. Validate the largest future encoding before accepting a plan. Reserve space for unchecked rows, larger counters and a growing revision. A repeated tool call receives its previous result. A delayed reply cannot undo another client's edit.

This is a **single shared room for development**. Each server process starts fresh. There are no accounts, persisted history, public tenant isolation or background notifications. Connected participants can change the same screen. A participant's edits can reach the active conversation. Use sample data.

## Build

Use the [Rust CLI instructions](../cli/README.md#building-the-compiler-from-source) to build `jot` from the development checkout. The macOS command at `/usr/bin/jot` is unrelated. Build the browser compiler host from the root with `npm run build --workspace jotlang` after installing the repository dependencies. The packaged server runs without Node.

From `jotkit/voice`, with the CLI at `../cli/target/release/jot` or an absolute path in `JOT`, run

```sh
./build.sh server
./build.sh web
./build/jot-voice
```

The server prints its local address. Open two tabs to exercise updates. The server-only build needs just Rust. The browser build also needs the Rust `wasm32-unknown-unknown` target, Node for assembly and the built Jot compiler. Open `build/Jot Voice.html` directly for the offline room. There is no server or microphone request in file mode.

On an Apple silicon Mac with Xcode and XcodeGen, add the Rust `aarch64-apple-ios` and `aarch64-apple-ios-sim` targets. Then run

```sh
./build.sh ios
open build/ios/JotVoice.xcodeproj
```

Run **JotVoice** in an iPhone Simulator. The unpaired app starts on-device. Select **Shared demo** to reach the Mac server over loopback. A separate paired debug build can include a development `Pairing.json` for a trusted LAN demo or a `Live.json` plus the pinned public leaf `VoiceServer.cer` for a private live server. Each configuration contains a WebSocket `url` ending in `/session` and a per-server `token`. Avoid including either pairing file in shared builds. Never include the server private key, an Apple provisioning profile or the Soniox key. The checked-in sources have no device-specific settings.

## Live sessions

The [browser launcher](Start-Browser-Voice.command) is designed for the extracted kit. It reads a private adjacent `.env` as data if present. Otherwise it reads the named login Keychain item privately into `--key-stdin`. For file-based setup, save a single `SONIOX_API_KEY=` entry, restrict access with `chmod 600 .env` and run `./build/jot-voice --live --env-file .env`. Do not source this file or commit it. For development, supply `SONIOX_API_KEY` through the server process's secret manager, or pipe a key directly to standard input. Run `./build/jot-voice --live` only when ready. The server binds loopback by default and prints a temporary pairing code. Enter the pairing code in the local browser. Keep the API key out of browser forms, source, URLs and shell history.

For a paired LAN build the server requires a specific private IPv4 address and, for live use, `--tls` pointing at a private folder with `server.pem` and `server.key`. Supply the same random pairing value to the server via `JOT_VOICE_PAIR` and to the device's local pairing configuration. Use independent tokens and ports for demo and live. LAN demo traffic is unencrypted. The phone checks the exact certificate and host for live connections. No public exposure, forwarding or system certificate installation is needed.

Sending text begins a microphone-off session. Starting voice requires confirmation and microphone access. Live requests, room content, room edits and enabled audio can reach Soniox. [Stored interactions](https://docs.soniox.com/omnio/managing-interactions) and billing apply. The current [US endpoint](https://docs.soniox.com/data-residency) requires [Interactions write permission](https://docs.soniox.com/guides/authentication/api-key-permissions) for live sessions. Only a real authorized session can verify the project, selected voice, speech recognition and live tool behavior.

The adapter uses mono 16 kHz signed 16-bit PCM input and 24 kHz output, reports [playback and interruptions](https://docs.soniox.com/omnio/playback-and-interruptions), and limits a conversation to three minutes. The [WebSocket API](https://docs.soniox.com/api-reference/interactions/websocket-api) negotiates the format. The project key is attached to the server's upgrade request. This design can later run behind an authenticated service. A direct media connection could instead use [single-use interaction credentials](https://docs.soniox.com/api-reference/interactions/create_interaction). A hosted release still needs per-user room authorization, credential rotation, abuse controls and an explicit retention policy.

### Audio troubleshooting

The [iPhone audio adapter](app/VoiceAudio.swift) captures [40 ms PCM packets](https://docs.soniox.com/omnio/audio-formats) using a [Core Audio input queue](https://developer.apple.com/library/archive/documentation/MusicAudio/Conceptual/AudioQueueProgrammingGuide/AQRecord/RecordingAudio.html). A separate player can play replies before, during or after input. If the queue fails, the app tries a native-rate tap and converts it to the same packet size. A silent or stalled input and an unresponsive relay have separate errors. Stopping discards partial samples and cancels monitoring.

The meter uses local samples. A bridge receipt is posted only after the upstream WebSocket write returns. It confirms transport to the provider connection. A nonempty `user_hearing` or spoken `user_input` confirms recognition. Logs identify stages without printing audio, captions, keys or screen data. Typed starts send no microphone bytes. Testing a microphone requires ending any typed conversation first.

## Test without a real key

```sh
cargo test --manifest-path server/Cargo.toml --release --locked
cargo clippy --manifest-path server/Cargo.toml --release --all-targets --locked -- -D warnings
cargo clippy --manifest-path offline/Cargo.toml --release --all-targets --locked -- -D warnings
node tests/browser.mjs
node tests/browser-voice.mjs
```

The browser checks require Playwright, a Chromium installation and `ws`. Set `PLAYWRIGHT_EXECUTABLE_PATH` to use an existing Chromium binary. Both tests can also take an extracted kit folder as their argument. The microphone fixture substitutes a local Web Audio track before the page loads. The server tests route a test-only provider to loopback.

To exercise all three iPhone modes, run `./build.sh test-ios`. In a second Terminal in the same directory, run

```sh
JOT_VOICE_TEST_TLS="$PWD/build/uitest/tls" cargo test --release --locked \
    --manifest-path server/Cargo.toml tests::ios_voice_fixture -- --exact --ignored --nocapture
```

Wait for the two loopback listeners, then choose **Product → Test** on the **JotVoice** scheme in `build/uitest/JotVoice.xcodeproj` in an iPhone Simulator. Stop the fixture with Control-C after testing. Restart it for a fresh room on each run. The test-only certificate expires after two days. Generate a fresh test directory with `tests/localhost.sh` if needed.

The test app uses a simulator-only flag, an exact loopback URL and synthetic PCM. It never requests microphone access. The real TLS router forwards audio to an in-process provider that checks eight exact packets before returning a caption and calling `render_screen`. The app checks the new counter. Other cases cover Clear, Undo, cancellation before readiness, typed input, playback, recovering from a stalled route and ending a failed recording. The production server has no upstream override.

## Package

After the web and iOS builds, run `python3 package.py`. It stages allowlisted files for Apple silicon, changes the example bundle identifier, collects licenses from local Cargo metadata and rejects common signing artifacts and local paths. Verify the extracted kit before sharing it. The resulting Xcode project contains prebuilt ARM64 libraries. This is a developer preview, with no notarization or store distribution.
