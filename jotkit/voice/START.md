# Jot Voice

**Open [Jot Voice.html](Jot%20Voice.html) directly in a browser.** This runs the Jot UI and a local Rust room compiled to WebAssembly. Try **Shopping list**, check **Oats**, tap **Add counter**, then press **+**. Type `Add a choice Meet up: Morning, Afternoon`. Select **Afternoon** and tap **Undo**. Press **Clear** to remove every section, then **Undo** to restore the screen. Reload to reset the room. This mode works offline, with no account, microphone or API key.

## Try a shared screen

On an Apple silicon Mac, open Terminal in this extracted folder. Run

```sh
./jot-voice
```

Open the local address it prints in two tabs. Tap **Trail map** in one tab and check the count in the other. In the second tab type `Add a note Lunch: Meet by the lake`. Both screens change. The server listens on this Mac only by default. Press Control-C to clear its temporary room and the last 12 undo steps. No Node or Rust installation is needed to use this kit. The Mac program is a local development build and is not notarized.

## Run on iPhone Simulator

Open `iOS/JotVoice.xcodeproj` in Xcode, choose an iPhone Simulator on Apple silicon and run **JotVoice**. **On this iPhone** starts a private demo with no server. To connect to the same screen as the browser, keep `./jot-voice` running on its default local address and choose **Shared demo** in the app. Each mode keeps its own screen. You can switch back without losing local taps while the app is running.

This Xcode project includes ARM64 libraries for iOS 17+ and Apple silicon Simulator. It has no Apple signing identity, private certificates, phone pairing or live credentials. The portable project has a separate example bundle ID. Only an individually provisioned phone build can use the paired servers on another machine.

## Optional Soniox browser test

The following commands are for a **separate browser room** on a Mac. They do not connect to a previously paired iPhone. Use fictional data.

1. For Keychain, run **Set-Up-Soniox.command**. Enter a US project key privately at the password prompts. It is stored in the Mac login Keychain. Leave out quotes, spaces and `Bearer`.
2. For a Keychain entry, run **Check-Soniox.command** to request the [model list](https://docs.soniox.com/omnio/models) once. Look for Omnio v1. HTTP 401 means the credential was declined. A live session also needs [Interactions write access](https://docs.soniox.com/guides/authentication/api-key-permissions).
3. If you prefer a private file, skip the Keychain steps. Create a plain-text `.env` alongside the extracted launcher with a single `SONIOX_API_KEY=` entry. Restrict it to your account with `chmod 600 .env`. Avoid sharing or repackaging this folder with the file in it. The browser launcher prefers this file when present.
4. Run **Start-Browser-Voice.command**. Open the address printed by this process and enter the **temporary pairing code** it prints. Never enter the project key in the page.
5. Type a request and confirm **Send request** to start with the microphone off. For example, “Build a dinner poll with three choices, a shopping list and a guest counter.” Or choose **Talk**, confirm **Start voice** and allow microphone access. A moving meter shows local sound. **Server receiving audio** means the bridge relayed a packet. A caption confirms recognition. Tap **Stop** to finish. End a typed conversation before switching to microphone input.

The live server sends the current Jot screen data and updates, requests, and any microphone audio you enable to Soniox in the [US region](https://docs.soniox.com/data-residency). Other participants in the same live room can change that screen. Sessions can incur charges. Soniox [stores interaction records and transcripts](https://docs.soniox.com/omnio/managing-interactions). Stopping the local server clears its room without deleting provider records. This prototype limits each live conversation to three minutes. The paired development iPhone supported live typed requests and spoken replies. Synthetic audio fixtures check the browser and iPhone voice paths without using a real microphone. The portable kit does not contain a pairing or project key.

## Where Jot fits

- [screen/main.jot](screen/main.jot) declares the UI, derives counts from the current rows and sends revision-scoped actions. [surface.jots](screen/surface.jots) defines the input shape.
- [server/src/screen.rs](server/src/screen.rs) validates the contents and controls. The model can propose checklists, single-choice groups, counters and notes. The app never evaluates model output as source code. It cannot send messages, launch links or access other apps through these tools.
- [server/src/omnio.rs](server/src/omnio.rs) handles the [Soniox WebSocket](https://docs.soniox.com/api-reference/interactions/websocket-api), [tools](https://docs.soniox.com/omnio/tools) and state updates. It reads the project credential only on the server.
- Rebuild the standalone Rust server with `cargo build --release --locked --manifest-path server/Cargo.toml`. Editing the Jot source requires the Jot 0.6 development checkout to regenerate the precompiled libraries and browser bundle. The checked screen files here are a source example.

The demo recognizes a small command vocabulary. It does not run an AI model locally. No public service or user accounts are included.
