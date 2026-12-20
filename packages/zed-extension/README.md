# JOTL for Zed

Zed support for JOTL v0.5 (`.jot`):

- **Highlighting** from the Tree-sitter grammar in [`packages/tree-sitter-jotl`](../tree-sitter-jotl): tags and variants, attributes and values, `&data` and `$variables`, `@actions`, `~ for` / `~ if`, comments, `**strong**` / `_emphasis_` / `` `code` ``, and fenced code in its own language.
- **Outline** (directives, blocks with a closer, loops), **bracket matching**, **auto-indent**, `%` line comments.
- **Diagnostics, completions and hover** from the JOTL language server, [`packages/lsp`](../lsp). These are the same checks as `jotl check`, using the nearest `jotl.config.jot`. Completions cover tags (for `>`, `!>` and `/>`), variants, attributes (including the ones a parent gives its children), values, `on.` events, `aria.` names, breakpoints, actions, `&` data paths and `$` loop variables. With a `screen.data.json` next to `screen.jot`, data paths and their sample values come from it.

## Jot 0.6 editing

The shared [language server](../lsp) supports checked Jot 0.6 screens and local JotScript. In an editor with the Jot 0.6 preview grammars installed, use `%`, `%{ … }%` and `%%` in both `.jot` and `.jots` files. Type `%%` immediately above a declaration to generate documentation slots, or use the **Document** code action. Hover over a call to see the checked signature and descriptions. After `(` or `,` the server identifies the current parameter.

Build the server with `npm run build -w jotlang-lsp` at the repository root. The self-contained `packages/lsp/dist/server.js` runs with Node and `--stdio`. A development installation may have its own pinned copy of the server. Check the extension's binary setting when testing a new build. The manifest in this folder pins the older 0.5 highlighting grammar. Keep a separate 0.6 preview installed if you need its standalone JotScript and style language modes.

## Install (dev extension)

The extension isn't in Zed's extension registry yet, so install it from this folder:

1. Install Rust with [rustup](https://rustup.rs). Zed compiles the extension to WebAssembly with it.
2. Build the language server:

   ```sh
   npm install
   npm run build -w jotlang-lsp
   ```

3. In Zed, open the command palette, run **zed: install dev extension** and pick `packages/zed-extension`.

Zed then downloads the grammar at the commit pinned in `extension.toml`, compiles it, and highlights any `.jot` file.

## Where the language server comes from

The extension starts the first one it finds:

1. `lsp.jotlang-lsp.binary.path` in Zed's settings;
2. `jotlang-lsp` on your `PATH`, for example after `npm install -g ./packages/lsp`;
3. inside the open project: `node_modules/jotlang-lsp`, or `packages/lsp` when the project is this repository. These are run with Zed's own Node.js.

So in this repository, step 2 of the install is enough. For other projects, install the server globally, or point Zed at it:

```json
{
  "lsp": {
    "jotlang-lsp": {
      "binary": { "path": "/path/to/JOTL/packages/lsp/dist/server.js", "arguments": ["--stdio"] }
    }
  }
}
```

The server is a single bundled file, `dist/server.js`. After changing the server, run `npm run build -w jotlang-lsp` and then **editor: restart language server** in Zed.

## Changing the grammar

The queries in `languages/jotl/` (`highlights.scm`, `injections.scm`) are copies of `packages/tree-sitter-jotl/queries/`. The grammar's tests check that the copies match. After changing the grammar:

1. Commit and push the change.
2. Set `rev` under `[grammars.jotl]` in `extension.toml` to that commit.
3. In Zed, run **zed: rebuild dev extension** (or reinstall the dev extension).

To try a grammar change before pushing it, temporarily set `repository = "file:///path/to/JOTL"` and `rev` to a local commit.

## v0.4 files

This extension is for v0.5. v0.4 (Solid) files aren't highlighted correctly, and they get v0.5 diagnostics.
