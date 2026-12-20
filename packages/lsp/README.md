# jotlang-lsp

The JOTL Language Server — implements the Language Server Protocol (LSP) to provide editor intelligence for `.jot` files in any editor that supports LSP.

## What it provides

For Jot 0.6, set `edition: "0.6"` in `jotkit.jd`. Projects using `jotkit.json` still work. Keep one manifest per folder. Open a `.jot` screen with language id `jotlang`. Hover over `document` to see the current profile, strictness and source of the profile setting. The server checks the current editor buffer with the same compiler as the CLI. It reads project settings and shared declaration files from disk. It never runs a native build or executes a screen.

- Use language ID `jotdata` for `.jd` files. Diagnostics check unsaved data and local imports, with project rules for `jotkit.jd`. Jot markup features are disabled for these files.
- Use language ID `joss` for standalone Jot Style Sheets (`.joss` and legacy `.jotstyle`). The server checks named rules, reports diagnostics on their original lines and rechecks importing screens against open stylesheet buffers.
- Complete namespaced events, inline `button.link` actions, validators, and declared input paths. Inside a form, typing `on.press=@form.` offers submit, reset and cancel.
- In the local profile, navigate to state, derived values, functions and actions. A hover shows the inferred type. The outline uses the local declaration or import site. The editor suggests writable values after `bind=&` and the corresponding fields for typed loop items, even with no sample data.
- Imported stores expose readable members after `&storeName.` and actions after `@storeName.`. Go to Definition opens the member in the owning module. An editor binding requires screen-owned state.
- A component import adds the tag, its typed inputs and its declared events to completion. Inside a listener, `$event.` suggests the event parameters. Navigate from a tag, input, listener or argument to the child declaration. Shared inputs lead to the defining record in the module. Edits in an open child recheck the parents that use it.
- Format markup using the editor's indentation settings. The quick fix for `structural-in-text` moves one complete nested child to its own line. Formatting preserves embedded script, style and literal code.
- While reviewing a 0.5 file, select a legacy event or image attribute for a 0.6 rewrite. A remote-host rewrite assumes the standard legacy dispatcher. These are explicit edits to the open buffer. Use the [migration command](../../spec/EDITION-0.6.md#migrating-from-05) to preview and check the entire project together before updating its edition.

The 0.6 tools suggest visible declarations, record fields, list and string methods, scoped callbacks and editable arguments. Signature help tracks the active parameter through nested calls. Use `%%` immediately above a declaration for a [documentation template](../../spec/EDITION-0.6.md#comments-and-generated-documentation), or request the **Document** code action. `jot/apiReference` takes `{uri}` for an open 0.6 buffer and returns Markdown or null. `jot/edition` returns the selected edition for an open document. A standalone `.jots` module and an explicit `>> script [type=jot]:` select 0.6 local hints unless pinned by a manifest. Other unpinned `.jot` files retain 0.5. In a local project the server checks standalone `.jots` modules and resolves imported definitions through the project loader. Open module buffers take precedence over disk contents. Closing a buffer restores the saved version for its importers. Markup formatting never runs on script files. Incomplete script bodies can limit inference. Lexical rename and native debugging remain outside this preview.

For JOTL v0.5 (language id `jotlang`, the default for `.jot`):

- **Diagnostics** from the v0.5 compiler, the same as `jotl check`, using the nearest `jotl.config.jot`. Each one has its code, and its hint on a second line.
- **Completions**:
  - tags for `>`, `!>` and `/>`, each list showing only the tags that form allows
  - variants after `tag.`
  - attributes, including the ones a parent gives its children (`grow`, `pin`, grid placement)
  - enum, spacing and boolean values
  - `on.` events and `aria.` names
  - breakpoints after `^`, the defaults plus the ones declared in `breakpoints { }`
  - actions after `@`: the built-in ones and those already used in the file
  - `&` data paths and `$` loop variables, one segment at a time
  - `~ for` / `~ if` snippets, the closer for the open block, and directives
- **Hover** for tags, variants, attributes, actions, control lines and directives. With a `screen.data.json` next to `screen.jot`, hovering `&path` or `$var.path` shows the sample value.

For JOTL v0.4 (language id `jotlang-v04`), the earlier features are unchanged: the v0.4 tokenizer's diagnostics, completions and hover (D46).

The server is bundled with esbuild into one file, `dist/server.js`, which includes the compiler. Build it with `npm run build -w jotlang-lsp`.

## Installation

```bash
npm install -g jotlang-lsp
```

This installs the `jotlang-lsp` binary, which communicates over stdio (the default transport for LSP).

## Editor setup

### VS Code / Cursor

Install the [JOTLANG Language Support extension](../vscode-extension). It bundles this server internally, so there is nothing else to install. For v0.4 files, choose the **JOTL v0.4** language mode.

### Neovim (nvim-lspconfig)

```lua
local lspconfig = require('lspconfig')
local configs = require('lspconfig.configs')

if not configs.jotl then
  configs.jotl = {
    default_config = {
      cmd = { 'jotlang-lsp', '--stdio' },
      filetypes = { 'jotl' },
      root_dir = lspconfig.util.root_pattern('package.json', '.git'),
      settings = {},
    },
  }
end

lspconfig.jotl.setup({})
```

### Zed

Use the extension in [`packages/zed-extension`](../zed-extension). It adds the Tree-sitter grammar and starts this server.

### Helix

In your `languages.toml`:

```toml
[[language]]
name = "jotlang"
scope = "source.jotlang"
file-types = ["jot"]
language-servers = ["jotlang-lsp"]

[language-server.jotlang-lsp]
command = "jotlang-lsp"
args = ["--stdio"]
```

## Architecture

The server has three layers:

1. **Data** (`src/data/`) — static registries of sigils, tags, and attributes. The canonical source of truth for what JOTL knows about itself.
2. **Parser** (`src/parser/`) — a lightweight token-stream tokenizer with position indexing. This is separate from the compiler's Peggy grammar because LSP needs per-character classification for hover and cursor queries, not full AST construction.
3. **Features** (`src/features/`) — diagnostics, completions, and hover providers. Each consumes the token stream and data registries to produce LSP responses.

The `server.ts` entry wires the features to the LSP connection and manages per-document analysis caching.

## Development

```bash
# Build
npm run build

# Type check
npm run typecheck

# Run the smoke test
npm run test
```

## License

MIT
