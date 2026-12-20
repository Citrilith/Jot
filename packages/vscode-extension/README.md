# JOTLANG Language Support for VS Code

Syntax highlighting, diagnostics, completions, and hover documentation for [JOTL](https://github.com/Citrilith/Jot) — a structured markup language with whitespace-sigil syntax.

Works in VS Code and Cursor.

## Jot 0.6 preview

Set `edition: "0.6"` in `jotkit.jd`. Existing `jotkit.json` projects keep their JSON settings. Use one manifest per folder. The extension reads the same profile as the CLI, including directory overrides in `jot.config.json`. Hover over `document` to see the effective setting. Use **Go to Definition** on local `&state` and `@action` references, **Format Document** for markup and **Quick Fix** to split an unambiguous nested block. The extension highlights embedded JotScript, typed props and actions, and standalone `.jots` declarations. In local 0.6 projects, named imports resolve to their definitions in other files. The language server checks standalone modules and components, including unsaved edits in other open files. In a component tag, type `on.` to list events and `$event.` inside a listener to see its parameters. Use **Go to Definition** on an input to open the child or its shared record. Standalone template interface files receive syntax coloring and are checked through their importing screen. The [server guide](../lsp/README.md) describes typed completions and limitations.

## JotData

Standalone `.jd` files have their own highlighting and diagnostics. Check unsaved data, including local imports, without enabling a Jot edition. A `jotkit.jd` file also receives project setting checks. Save the manifest to update the project settings used by other files. Jot markup formatting does not run on data.

## Joss stylesheets

The extension highlights standalone `.joss` files and inline `>> style:` blocks. Use `>> style [from="./guide.joss"]` to share rules with another screen or component. The compiler checks unsaved rules, reports duplicate names and enforces the project’s token policies. Existing `.jotstyle` imports keep working.

## Learn while editing

Set `edition: "0.6"` and `profile: local` in `jotkit.jd` for a local app. Open `main.jot` in the Pairs starter. Use **Trigger Suggest** anywhere suggestions are available.

| Type | What the editor offers |
| --- | --- |
| `>>` or `~>` | Directive blocks and control flow with matching closers |
| `> button.` or `> button [` | Variants or applicable attributes |
| `on.` and `on.press=` | Events and actions, including namespaced actions |
| `bind=` | Writable state with the `&` marker |
| `tiles.` or `tiles.filter(t => t.` | List methods or the fields on each tile |
| `@choose(` or a comma | The current parameter and its description |
| `%%` above a declaration | A documentation template with editable descriptions |
| `%% @` | Tags matched to the declaration's fields or parameters |

Try accepting `choose` inside a loop over `Tile` records. The completion uses matching field names and types to suggest `@choose($tile.id, $tile.points)`. Use Tab to review each argument. Existing arguments are preserved.

Use the same comments in `.jot`, embedded JotScript and `.jots`.

```jot
% One line
%{ A longer note
   about the board. }%
%% Add two scores.
%% @param left Score so far.
%% @param right Points for this move.
%% @returns Updated score.
%% @example total(20, 10)
fn total(left: Int, right: Int) -> Int { left + right }
```

Hover over `total` where you call it. **Go to Definition** follows local imports, including open files with unsaved changes. Use the **Document** code action on an undocumented declaration to insert blank lines for the summary and known tags. **Jot: Show API Reference** opens Markdown for the current buffer, including visible imports. Run `jot docs` for a checked offline reference covering a saved project.

A standalone `.jots` module or explicit `>> script [type=jot]:` can use local 0.6 hints without a project file. Other loose `.jot` files keep the 0.5 default. An explicit project takes precedence. Use the original `%}` closer for 0.5. Type inference may be partial in unfinished expressions.

## Features

### Syntax highlighting
Distinct colors for every structural element: directives (`>>` / `<<`), blocks (`>` / `<`), inline (`/>` / `</`), void (`!>`), variants (`.1`, `.primary`), references (`&`, `@`, `$`), responsive overrides (`^(500px)=`), and Markdown-style text formatting.

### Diagnostics (via bundled language server)
Real errors for real problems as you type:
- Unknown tags with a hint when lowercase (likely a user component missing an import)
- Invalid variants — `heading.7` → "Valid variants: 1, 2, 3, 4, 5, 6"
- Unclosed blocks, directives, and inline elements
- Mismatched closers (using `<` where `<<` is needed)
- Responsive overrides on style attributes (rulebook §8.7)
- Unterminated strings and block comments

### Completions
Context-aware suggestions:
- After `>`, `/>`, `!>`, `>>`: tag names filtered by element flavor
- After `tagname.`: valid variants for that tag
- Inside `[...]`: attribute names valid for the enclosing tag
- After `attr=`: enum values (e.g., `type=` suggests `text`, `email`, `password`, etc.)
- At start of file: directive snippets (`>> meta`, `>> document`, `>> script`, etc.)

### Hover
Hover any token for rich markdown documentation:
- Sigils link to the relevant rulebook section
- Tags show HTML mapping, valid variants, and recognized attributes
- Attributes show accepted value types and whether they support responsive overrides
- References show their role (value, handler, or iterator)

## Installation

From the root of a [Jot checkout](https://github.com/Citrilith/Jot), build the extension with Node.js 24 and npm.

```sh
npm ci --ignore-scripts
npm run build --workspace jotlang
npm run package --workspace jotlang-language
```

In VS Code or Cursor, choose **Extensions → Install from VSIX** and select the new `.vsix` in `packages/vscode-extension/`. This builds the local preview.

## Architecture

This extension is a thin client for the [jotlang-lsp](../lsp) language server. The grammar handles syntax highlighting (TextMate regex-based), while the language server handles everything semantic (parse tree analysis, diagnostics, completions, hover). Both bundles ship together in the `.vsix`.

When you open a `.jot` or `.jots` file, the extension starts the bundled language server over Node IPC. The language server owns type analysis, completion and the documentation model.

## Configuration

| Setting | Values | Description |
|---------|--------|-------------|
| `jotlang.trace.server` | `off`, `messages`, `verbose` | Trace LSP traffic for debugging |

## License

MIT
