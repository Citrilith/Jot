# jotlang

Jot is a markup language for application screens, server templates and HTML documents. The package provides the `jotlang` command. In a checkout, run `npm run build --workspace jotlang` from the repository root and use `node packages/compiler/dist/jotl.mjs`.

## Jot 0.6 preview

New projects use `jotkit.jd`. An existing `jotkit.json` remains valid. Use only one in the same directory. Alongside `.jot` screens, check JotScript modules (`.jots`), Joss stylesheets (`.joss`) and JotData (`.jd`) with `jotlang check`. The programmatic JD reader is available as `parseJotData` and `parseJotManifest` from `jotlang/jotdata`. The reader only resolves imports through files supplied by the host.

Use `jotlang init counter --example counter` to create a local JotKit screen. Run `jotlang check counter/main.jot` to check types and markup. A native or WebAssembly build needs a Rust toolchain. `jotlang doctor` reports installed Rust targets. Run `jotlang build counter/main.jot --target web --release` and open `build/main/index.html`. The CLI includes JotKit runtime sources and browser adapters. Existing unversioned screens retain their original compiler behavior.

`jotlang check main.jot --data input.jd --json` checks a template with a sample and prints a diagnostics array. Without `--data`, a template check only verifies the source and declared interfaces. The Node API `checkProjectFile(path, { dataFile })` from `jotlang/project` uses the same project and import rules. See [check results](../../jotkit/cli/README.md#check-results-in-other-tools) for locations and exit codes.

## Legacy HTML quick start

Save a standalone file as `hello.jot` outside a JotKit project.

```jotl
>> meta [
  title="Hello"
]

>> document:
  > heading.1: Hello, world <
  > text:
    A page that looks intentional with **zero CSS**.
  <
<< document
```

Compile or serve the page with live reload.

```bash
jotlang compile hello.jot -o hello.html
jotlang serve hello.jot --port 4321
```

`jotlang serve` runs as plain HTML (no iframe, no framework) with linked
`/__jotl/runtime.js`, `/__jotl/styles.css`, and a 12-line live-reload script.

## Default styles

Every JOTL document is rendered with a small **preset stylesheet** baked in
(~9&nbsp;KB inlined, no external requests). The foundation is
[new.css](https://newcss.net/) by Xz (MIT, vendored), which classlessly
styles raw HTML elements with a centered 750&nbsp;px content rail. On top
we layer a thin JOTL primitives layer for the structural classes the
compiler emits — `.jotl-grid`, `.jotl-stack`, `.jotl-group`, `.jotl-card`.
Light and dark mode come for free via `prefers-color-scheme`.

Re-skin the document by overriding any `--jotl-*` token:

```jotl
>> style: {
  :root {
    --jotl-lk-1: #ff6f3c;        /* primary buttons & links */
    --jotl-bg-1: #fafafa;        /* page background */
    --jotl-radius: 12px;         /* friendlier corners */
  }
}
```

To opt out of the preset entirely (for example, to bring your own design
system), add `>> style [preset=none]` to the document. The preset CSS file
ships in this package at `styles/jotl.css` — fork it and link your fork.

See [`styles/README.md`](./styles/README.md) for the full token reference
and credits.

## Language reference

- [Jot 0.6 preview](../../spec/EDITION-0.6.md)
- [JotData settings and parser API](../../spec/JOTDATA.md)
- [0.5 rulebook](../../spec/RULEBOOK.md)
- [Legacy HTML mapping](../../spec/ELEMENT_MAPPING_HTML.md)

## Editor support

Build the [VS Code and Cursor extension](../vscode-extension/README.md#installation) from this checkout for the preview grammar, diagnostics and completion.
