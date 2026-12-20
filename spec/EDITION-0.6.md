# Jot 0.6 preview

Jot 0.6 is opt-in. Existing applications continue to use `jotlang/v05`, the [0.5 rulebook](RULEBOOK.md) and [IR 0.5](IR.md). HTML and Solid retain their original dialect. The application chooses the source edition. A file cannot grant itself access to local code.

## A score of zero

[scoreboard.jot](../conformance/v06/scoreboard.jot) demonstrates the source and output contracts. Build the compiler with `npm run build --workspace jotlang`, then call the platform-neutral entry point from an ES module.

```js
import { readFileSync } from 'node:fs'
import { compileTemplate } from 'jotlang/v06'

const source = readFileSync('conformance/v06/scoreboard.jot', 'utf8')
const page = compileTemplate(source)
const current = page.render({ score: null })
const compatible = page.render({ score: 0 }, { targetIR: '0.5' })
```

The current result displays 10. The compatible result displays 0 and uses the legacy remote `back` operation. The [expected 0.5 document](../conformance/v06/scoreboard.ir05.json) is tested verbatim. A bare `@back` means an application action in 0.6. Retargeting that action to the old remote protocol fails with `incompatible-target` because the old client would navigate.

## Comments and generated documentation

Jot 0.6 markup and JotScript share the following three forms. A marker in a quoted script string, a literal code block or escaped markup keeps its text.

| Form | Use |
| --- | --- |
| `%` | Comment to the end of the line in a comment position |
| `%{ … }%` | Opaque block through the first closer, without nesting |
| `%%` | A whole line of documentation immediately above a declaration |

`%%` is an ordinary comment to the compiler. Tools join consecutive documentation lines. A blank source line breaks the association. Write a bare `%%` for a blank paragraph within the comment. A store may put its lifetime annotation between its comment and `export store`.

```jot
%% A square the player can select.
%% @field points Number printed on this square.
type Tile = { id: Int, points: Int }

%% Add a matched pair to the score.
%% @param previous Score before the move.
%% @param pair Points awarded for this pair.
%% @returns Updated score.
%% @example total(20, 10)
fn total(previous: Int, pair: Int) -> Int { previous + pair }
```

Write `@param name` for action, event and function arguments, `@field name` for record fields and `@prop name` above a `>> props:` block. A field or input can also carry its own adjacent `%%` description. Use `@returns` for a result, `@example` for a code sample and `@deprecated` to describe a replacement. Each tag starts a documentation line. An example may continue onto additional `%%` lines and may repeat. Put the summary first. The first documented screen directive describes the file.

The checker supplies signatures and inferred types. Comments do not override types or introduce runtime values. Generated references use plain text and inert code examples. They do not execute or verify examples. A legacy `//` line comment remains valid in JotScript. The 0.6 preview also accepts the earlier `%}` closer. Use `%{ … %}` when targeting 0.5.

Use [Jot's editor support](../packages/vscode-extension/README.md) for templates and hover help, or run [`jot docs`](../jotkit/cli/README.md#generate-an-api-reference) on a saved project.

## Project and CLI

The [package manager draft](drafts/packages/README.md) proposes public exports, workspaces and a shared lockfile. These features are separate from the current project format and commands.

New projects use [JotData](JOTDATA.md) in `jotkit.jd`. Existing `jotkit.json` files are supported with the same settings. Use one manifest in each project directory. The preview requires an explicit string edition. The only directory override is a `jot.config.json` file with a `profile` property. The nearest such file in this project wins. Standalone files default to the document profile. The CLI and editor can use the Node export `jotlang/project`. Shared declaration files use relative paths inside the project. The host checks the real path before reading a file. Breakpoints remain in `jotl.config.jot`.

```jd
>> jotkit
  edition: "0.6"
  profile: template
  strict: true
```

Run these from the repository root after building. The fixtures directory has its own project manifest.

```sh
node packages/compiler/dist/jotl.mjs info conformance/v06/scoreboard.jot
node packages/compiler/dist/jotl.mjs check conformance/v06/scoreboard.jot --strict --json
node packages/compiler/dist/jotl.mjs compile conformance/v06/scoreboard.jot --data conformance/v06/scoreboard.json --ir-version 0.5
node packages/compiler/dist/jotl.mjs compile conformance/v06/guests.jot --data conformance/v06/guests.json
```

Use `--edition 0.6` to preview a standalone file. `--profile template` permits controlled computation. The document profile keeps host references passive. A local build must link its script separately. `--target flutter-dart` requires the 0.5 projection. The legacy HTML compiler remains the default for unversioned compile commands.

## Migrating from 0.5

Start with a preview. For a project using the standard Flutter remote dispatcher, add `--remote` to confirm its five built-in operations. A custom host might give `@back` a different meaning. The tool leaves uncertain dispatch sites for review. A profile and a remote protocol are independent.

```sh
node packages/compiler/dist/jotl.mjs migrate ./screens --from 0.5 --to 0.6 --profile template --remote
node packages/compiler/dist/jotl.mjs migrate ./screens --from 0.5 --to 0.6 --profile template --remote --write
```

The first command prints a diff. A single screen can also be previewed. `--json` reports edits and diagnostics in original coordinates, with separate `targetDiagnostics` for the proposed source. The pass parses and checks each original screen, applies only token-level edits in memory and checks the resulting 0.6 source. It leaves displayed inline action names, strings, comments and fenced code alone. Unambiguous changes cover legacy remote event names, image `url` and a plain submit button with an enclosing submission handler. A reset, a button that both submits and fires another handler, an ambiguous Boolean default or a possible change in string measurement requires review.

`--write` operates at the project root. A review item or compiler error anywhere prevents all writes. Nested projects have their own edition and are skipped. The tool updates the manifest last and leaves a 0.6 project alone on subsequent runs. An existing manifest keeps its format. An unpinned directory receives a new `jotkit.jd`, using the document profile unless specified. Files are replaced individually, with rollback for ordinary I/O failures. Use a version-controlled working copy to recover from an interrupted process. Review the diff and test with representative data and the intended host. Static checking alone cannot establish field behavior or dispatch on a custom host.

The platform-neutral `migrateJot` API is available from `jotlang/tooling`. Pass the original edition, profile and host knowledge explicitly. A false `ready` means the safe edits are only a partial preview.

## Presentation

See [Joss (Jot Style Sheet)](JOTSTYLE.md) and the `.joss` extension for typed properties, named rules, explicit imports, project policies, scoped component parts and responsive overrides. The 0.6 compiler lowers those declarations before emitting the view. The 0.5 edition continues to handle its original CSS directives.

## Markup formatting

Run `node packages/compiler/dist/jotl.mjs fmt jotkit/examples/registration.jot` for a preview on stdout. Add `--check` for CI or `--write` to replace a single file. A standalone source needs `--edition 0.6`. Formatting uses two spaces for markup, removes horizontal padding around assignment operators and preserves quoted values, literal code, comments, scripts and styles. An anonymous block closer gains its tag name when the block exceeds ten lines or contains a multiline block. A generated name omits the variant. Authored names remain in place.

The editor and CLI share `formatJot` from `jotlang/tooling`. It returns the resulting source, individual edits and parse diagnostics. Positions use the compiler's one-based, end-exclusive UTF-16 ranges. An invalid structure stays unchanged. The editor can offer `splitNestedBlock` for one unambiguous child on its parent's opening line.

## Compiler decisions

1. **Source and delivery.** Edition 0.6 shares source locations, the markup grammar, expansion, layout and IR construction with 0.5. The vocabulary, expression rules and added validation are chosen per compilation. Version `0.6` on a document identifies the experimental wire contract. A 0.5 consumer must receive a compatible 0.5 projection. Errors return `ir: null`. The new format remains under development.
2. **Expressions.** A condition and both logical operands must have type `Bool`. The following operators are ordered from tightest to loosest binding. Unary `!` and negation, multiplication/division/remainder, addition/subtraction, a single comparison, `&&`, `||`, `??` and finally the conditional `? :`. Arithmetic accepts finite numbers, including fractional results from division. Division and remainder by zero fail. Only null selects the right side of `??`. A missing field produces a diagnostic. Selected branches evaluate lazily. Template expressions cannot call functions.
3. **Text.** `.length` counts grapheme clusters using the host's `Intl.Segmenter`. `.codePoints` counts Unicode code points, `.utf16Length` counts UTF-16 units and `.byteLength` counts UTF-8 bytes. Lists expose `.length` and indexed access. Wire conformance across different Unicode table versions still needs cross-platform verification.
4. **Declarations.** `>> props:` accepts named inputs such as `score: Int?`. A nullable field must exist, and its value may be null. `>> actions:` accepts signatures such as `open(id: Int)`. Supported boundary types include `Int` (safe JSON integer), `Float`, `String`, `Bool`, nullable types, lists (`T[]` or `List<T>`), records and tuples. A tuple travels as a fixed-length array. Host actions must additionally enforce their native numeric range. Supplied `props` and `actions` schemas avoid duplicate declarations. Static checking visits every branch and loop. A render checks data-dependent requirements. Unknown external actions produce warnings. Strict mode requires input types and known actions.
5. **Imports.** `>> props [from="./types.jots" type="Cart"]` selects an exported record. `>> actions [from="./api.jots"]` reads exported `declare action` signatures. Resolve modules using the host's `modules` map or `readModule` callback. These modules may declare type aliases in dependency order and external actions. Executable statements are rejected. No imports run code.
6. **Actions.** Namespaced operations include `@nav.push`, `@nav.back`, `@screen.refresh`, `@server.post`, `@system.open` and `@form.submit`, `@form.reset`, `@form.cancel`. Reserved namespaces are checked. An unrelated bare name belongs to the application. Data enters as plain JSON records, dense arrays and primitive values. Argument snapshots are immutable. Text and labels never become markup.
7. **Identity.** A repeated row uses an explicit `key` first, then an own `id` on the item. A key is a nonempty string or safe integer, including zero. Siblings must have unique keys of one type. An explicit null fails. A multi-root iteration requires explicit keys on each root or a grouping element. Element ids are scoped to a document or keyed row. Constraints are checked before output.
8. **Markup.** Horizontal whitespace around `=` is optional. A link needs `url`. Neither links nor spans accept press actions. An inline action uses `button.link`. Buttons, links and pressable containers need a nonempty `aria.label` or text outside independent controls. Images require `src` and either nonblank `alt` or `decorative`. Specifying both is an error.
9. **Fields.** Use a Bool for checkboxes and a number for numeric fields. Select and radio options accept a pipe-separated string, records with `value` and `label`, or records mapped through `option.value=code option.label=name`. Only presentational attributes such as `label`, `placeholder` and `rows` vary by breakpoint. Values, field identity and constraints cannot vary.

## Progress

A determinate progress indicator is a void element with a label and two numbers. Use `!> progress [aria.label="Launch tasks" value=&finished max=&total]`. The maximum is positive and the completed amount is between zero and the maximum, inclusive. Neither amount varies by breakpoint. Provide an empty state when there is no total. The compiler checks literal values and declared types. Template rendering checks the resolved values. The local runtime refuses to commit an update outside the range. A progress indicator cannot own a press action. Web, SwiftUI and local Flutter hosts use platform progress controls.

## Form wire contract

Validate every enabled field in the form before dispatching its submit action. An unnamed control may be bound to local state. If it fails, report its field index and a null name. Only named controls add keys to the submitted record. Disabled controls take part in neither validation nor submission.

Field names are unique inside a form, except for explicit collections such as `guests[]`. Conflicts are checked across ordinary containers without merging mutually exclusive branches into one live form. The renderer receives the collection's base name in `form.attrs.collections` even when a reached loop emits zero fields. [The guest editor](../conformance/v06/guests.jot) emits `["guests"]` with an active empty editor and omits the marker with `editing: false`. A disabled form excludes all collection markers. Eligibility is evaluated again by the client before submission. If a name is computed from the row itself, there is no name to infer for an empty list. Use a stable name on the field and put conditions controlling the whole editor outside the loop.

## Compatibility boundary

Compile templates once and call `render` with different data or targets. Output contains expanded values. Rendering failures leave the compiled template reusable. IR 0.5 projection is conservative. It rejects integer keys, progress indicators, the new form contract, exposed style parts, inline buttons, decorative image semantics, pressable containers and reserved action collisions. The older Flutter application continues to consume IR 0.5. Compiler acceptance alone cannot verify input, focus, assistive behavior or persistence in a renderer.

The executable checks live under [compiler tests](../packages/compiler/tests/v06/) and [preview fixtures](../conformance/v06/). The 0.5 conformance cases are unchanged.
