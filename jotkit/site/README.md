# The Jot website

[The page](index.jot) is a Jot 0.6 screen. Its JotScript actions own the selected example, lesson steps, hint visibility, preview width, navigation menu, source disclosure, theme and full-screen state. The Rust command builds the page into a WebAssembly model. The browser host supplies the editor, worker, local files, keyboard focus and device frames. The three keys are ordinary Jot buttons. Each sends a typed command to select the corresponding source in the editor.

The five examples use [Citrilith Luma](../citrilith/README.md). Each valid edit creates a fresh local model. The second phone shares the active example model, so a tap on either phone updates both. A syntax error preserves the previous working view. Switching lessons keeps the last working model and the source for each example in this tab. Reloading clears changes and challenge results. Use the download button to keep a Jot source file or **Download web app** for a portable HTML app with fresh state. The HTML contains the source, so keep secrets out.

## Explore the components

Open **Components** on the website or open `jotkit/build/components/index.html` on its own. [The gallery](components.jot) is a second compiled Jot screen. It includes twelve [editable examples](../examples/ui) and a reversible edit for each. Selection, filtering and the suggested edits live in JotScript. The host checks source in a worker, keeps drafts in the tab, switches page focus and saves standalone apps. Return to **Lessons** to resume the lesson draft.

See [Jot controls](../../spec/CONTROLS.md) for slots, parts, typed transfers, paging and the distinction between host and app state. The artwork in [walks](walks) is embedded at build time.

## Follow the lessons

Select **Learn** to try the app. Use **Trace** and **Find code** to follow an interaction into JotScript. In **Try it**, edit the program and choose **Check change**. The hint is optional. A passing check opens **Next lesson**, or **Save app** on the last one.

| Lesson | What to try | What to change |
| --- | --- | --- |
| [Water tracker](water.jot) | Follow a button into a state change. | Set a goal of 10 without changing the initial count or bypassing Undo. |
| [Basket](../examples/market.jot) | Follow an id through `map`, then `filter` and `reduce`. | Use a $10 delivery threshold. One extra bag of apples should reduce the total by $1. |
| [Sign up](../examples/registration.jot) | Go back to a saved first step. Trigger a custom validation error. | Reject slashes and keep the existing rule for spaces. |
| [Make ten](../examples/pairs.jot) | Match 6 and 4, then undo the match. | Disable Restart until the first match. |
| [Launch board](../examples/launch.jot) | Complete a task. Compare the board, the team and the activity log. | Double the points for high-priority work. Check the shared rule again after Undo. |

[The checks](lessons.mjs) start fresh WebAssembly instances and exercise rendered controls, state transitions and output values. An equivalent solution can pass. Source patterns locate an example line for navigation only. The checks depend on the starter's action and part names. Passing a lesson exercises a specific scenario, without certifying arbitrary code. Keep a copy of your edited source before reloading.

The earlier `#players` and `#profile` links select Basket and Sign up. The older examples remain available through the CLI.

## Open an existing build

Open `jotkit/build/site/index.html` directly in a current browser with JavaScript and WebAssembly enabled, or serve it on a local port.

```sh
jot serve jotkit/build/site/index.html
```

Use `./jot` from the extracted Mac kit. Its `website/browser.html` contains a prebuilt host that accepts the Jot file and embeds its source. The CLI needs Cargo and the Rust target `wasm32-unknown-unknown` for this step.

```sh
./jot build website/index.jot --shell website/browser.html --release --offline
./jot dev website/index.jot --shell website/browser.html --release --offline
```

## Build the website from the repository

Run these commands from the repository root with stable Rust, the Wasm target and Bun. The tools use Bun to package the TypeScript compiler and browser assets. The finished site needs only a browser.

```sh
cargo build --locked --release --manifest-path jotkit/play/Cargo.toml --target wasm32-unknown-unknown
cargo build --locked --release --manifest-path jotkit/cli/Cargo.toml
JOT="$PWD/jotkit/cli/target/release/jot" bun jotkit/site/build.ts
bun test jotkit/tests/site.test.ts jotkit/tests/lessons.test.ts
JOT="$PWD/jotkit/cli/target/release/jot" bun test jotkit/tests/play.test.ts
```

Set `JOT_PLAY_WASM` if using a non-default Wasm output path. The host builder reads [water.jot](water.jot) and [four other screens](../examples) into the payload. Repeat the site build after changing the sample files, stylesheet, icons, worker or browser host. Set `JOT_DOWNLOAD` to a trusted Apple silicon kit archive to embed the Mac download. An ordinary build offers a starter Jot file instead. Build the lean host first, stage the Mac kit from that host, then make the final page with the archive. Keep the kit out of its own browser shell.

## Run the compiled project

The build also produces `jotkit/build/launch-app/index.html`. It links the same [launch.jot](../examples/launch.jot) directly to Rust and Wasm. Open the file offline. The source button downloads the exact entry file.

**Save locally** is off at first. Switching it on saves the current model, including in-progress tasks, drafts and up to six undo records. Reopen the same file in the same browser. Storage availability depends on the browser and origin. Moving or renaming the HTML can change the storage key. The host does not sync across devices. If storage fails, another tab has changed the saved state or the current model cannot read the existing snapshot, the host pauses saving and keeps the app usable.

The Mac preview includes a rebuildable host at `website/launch.html`. To rebuild without a JavaScript package manager, use the following command.

```sh
./jot build examples/launch.jot --shell website/launch.html --release --offline
```

## Verify real interactions

1. Open the HTML offline. Press the coral key, mint key and yellow key to select the document, script and a styling hook in Water tracker. Use Tab and Enter as well.
2. Change `goal = 8` to `goal = 10`. Add a glass. Change the preview width, then scroll to **Mobile**. Both views should show `6 / 10`.
3. Change `@drink` to `@missing`. Select the diagnostic to go to the error. Repair it. Choose **Download web app**, open that HTML separately and try a tap with the network offline.
4. Try each lesson unchanged and then with a working solution. Check that switching lessons preserves your edits and live state. Create, edit, filter and delete a task. Undo the deletion. Try to add a duplicate. Check that the downloaded app and embedded example share the same buttons, fields and Inter typography.
5. At phone width switch to **Code**, edit, run, expand the preview and return. Check light, dark, touch and keyboard operation. Try 320, 390, 780, 781, 1024 and 1440 pixel widths.

## Boundaries

The browser editor accepts the bounded standalone subset in [the preview runtime](../play/README.md). It never executes editor text as JavaScript. Imports and privileged operations need a trusted local build. The phone, tablet and desktop controls resize a browser view. A native build and a test on an actual mobile device are separate work. The page is self-contained and local. There is no public deployment or external telemetry.
