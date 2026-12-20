# Jot MVP

**Try the app first.** Open [Launch Board.html](Launch%20Board.html) in a browser with JavaScript and WebAssembly enabled. It runs locally. No account is needed.

Complete **Polish the board**. The total changes from **9 / 20 pts** to **12 / 20 pts**. Open **Team** and **Activity**, reload, then choose **Undo**. On the board, drag a task by the card or use its grip to choose a destination. On a touch screen, hold the card before moving it.

## Edit your own copy

The included `jot` executable is for Apple silicon Macs. Open Terminal in the extracted folder. Use `./jot` because macOS ships another command named `jot`. This preview needs no Node, npm, Rust or Cargo installation.

```sh
./jot check board
./jot dev board --persist
```

Open the printed local address. The server listens on this Mac only. If the port is busy, add `--port 4180`. Keep the terminal open.

1. Open [board/main.jot](board/main.jot) in a text editor. The script at the top owns the tasks. The document below it renders each view.
2. Change `Tide launch` to your own heading and save. The browser reloads.
3. Inside `fn credit`, replace `task.points` with `task.points * 2`. With the initial eight tasks, the score becomes **18 / 40 pts**. Team totals change too.
4. Try `task.missing`. Jot reports the filename, line and column while keeping the last working screen. Fix the field and save again.
5. Add a task. Enter `Add haptics` to see duplicate validation. Give it a distinct title, save and move it to Done. Reload and choose Undo.

## Build and share

Press Control-C to stop the server. In the same folder, run

```sh
./jot build board --persist
```

Open `board/build/preview/index.html`. The single HTML file contains the app and can be copied by itself. It starts with the initial data in your source. A recipient does not get your browser's saved tasks.

To start from a fresh folder, use `./jot init my-board --example launch` or `./jot init counter --example counter`. Run `./jot dev my-board` or `./jot dev counter`. From inside a project, `../jot check`, `../jot dev` and `../jot build` use `main.jot`. Use `--persist` only when you want local saves.

## What is saved

- The option stores writable JotScript state, including the board's current draft and its six most recent changes. A reload recomputes derived values with your current code.
- The local server and a file opened from disk have separate browser storage. File storage depends on your browser. Use the same local address and port for repeatable development. A new project receives its own `appId` in `jotkit.jd`. Keep it stable to retain saves. Use a new ID for an independent copy.
- If you see **Saving paused**, copy any important edits before reloading or closing the tab. They live in memory. The app keeps the last saved copy intact and `jot dev` stops automatic reloads in that tab.
- If another tab changed the save, finish in one tab and reload the other after copying your edits. If storage is full or unavailable, check browser settings or try a regular browser window. If the saved fields changed, reopen the previous source version to recover the old data. Use a fresh project or another `appId` to try the new version separately.
- Do not put private data, credentials or secrets in a browser build. The file contains the program. The app has no cloud backup.

## Scope of this preview

The folder workflow runs a checked, single-file program using the bundled Rust interpreter compiled to WebAssembly. The preview limit is 32,768 source characters, 1,024 items per list and approximately 1 MiB per save. `webPreset` in the sample project reuses the responsive Launch Board layout. Remove it to see the default host layout.

For a separate ahead-of-time build from generated Rust, use `./jot build board --target web --release --persist` with Cargo, the `wasm32-unknown-unknown` Rust target and access to the locked dependencies. Its output and saves are separate. Supplying a file instead of a project folder to `jot build` defaults to this compiler. Use `--target preview` to keep the single-file path.

This is a development build for local testing. It has not been signed for distribution or notarized by Apple. No system settings need to be changed to try the HTML app.
