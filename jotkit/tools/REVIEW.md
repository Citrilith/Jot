# Review a change to a Jot screen

The experimental reviewer compares the event bindings of two saved Jot 0.6 screens. It can catch a button that still says **Undo** but now asks to clear the mix. Both actions can be valid and take the same arguments. The reviewer shows where to look. An interaction test can then check the result.

## Compare two generated projects

```sh
jot init original --example pairs
jot init edited --example pairs
jot review original edited --require-complete
```

Find the **Undo** button in `edited/main.jot` and change just its action from `@undo` to `@restart`. Keep `part="undo"` in place. Repeat the comparison and then run `jot test edited` with Cargo installed. The reviewer can identify the change even though both actions take zero arguments. The [test](../cli/TESTING.md#test-repeated-actions) demonstrates why it matters.

The generated entry screens give controls stable names and row keys. A complete match covers the declared event sites in that screen. Keep tests for derived totals, external services and nested behavior that a binding comparison does not prove.

## Try it

Use the [standalone Jot command](../../README.md#build-the-jot-command). The review commands work without Node or Cargo and never start the application.

Create a scratch folder outside the repository with the following `jotkit.jd`.

```text
>> jotkit
  edition: "0.6"
  profile: local
  strict: true
```

Save this as `before.jot` next to the manifest.

```jot
>> script:
  state volume = 1
  state previous = 2
  state prompt = false
  action undo() { volume = previous }
  action confirm() { prompt = true }
<< script
>> document:
  > button [part="undo" on.press=@undo]: Undo <
<< document
```

Copy it to `after.jot`, changing only `on.press=@undo` to `on.press=@confirm`. From the repository root, substitute the paths to your files.

```sh
jot review ../mixer/before.jot ../mixer/after.jot
jot review ../mixer/before.jot ../mixer/after.jot --json
```

Expect **Action changed** for one matched site. The first action may write `volume`. The new action may write `prompt`. Try moving the button or changing only the wording. A moved line produces no change, and a wording edit produces **Label changed**.

For an existing project, use two complete checkouts. Each file uses its own project settings, imports and nearest `jotkit.jd` or `jotkit.json`. Use the `local` or `template` profile. The tool reads saved source and never launches either app.

## Inspect one screen

```sh
jot inspect ../mixer/before.jot
jot inspect conformance/v06/scoreboard.jot --data conformance/v06/scoreboard.json --json
```

Inspection lists the types behind each value and the signatures behind event handlers. It reports whether the type came from a declaration, import, host contract or local inference. Unknown signatures and untyped reads remain visible. Usage locations refer to the screen markup. The tool does not infer an interface from an example payload.

Only a template accepts `--data`. A single JD or JSON sample can also be used for both sides of a comparison. No data file is loaded implicitly. A successful render validates declared inputs, including those declared through imports. It cannot verify every branch, untyped value or host effect. Rejected data blocks the comparison. A local screen reports its external inputs as deferred, even when their types are known.

## Follow a change into JotScript

Try `jot inspect jotkit/tests/resources/edit.jot` from the repository root. The profile form reads `account.user` for its key. Its `save` handler calls `account.rename`, which uses `app/api.updateUser`. The inspector lists linked service operations with their declared read or write effect, resource and lifetime. These are possible operations. No request is sent.

`jot review before/ after/` follows checked calls and reads from the same event, including imported helpers, private helpers, store members and display expressions. If two buttons rely on a helper that changes, both can show **Dependency changed** with the new declaration site. A method's direct assignments are listed separately. The JSON report puts the changed declarations in `changes[].dependencies`. A control's own `dependencies` lists its reachable definitions.

The reviewer compares checked declaration bodies, ignoring comments and source movement. A new implementation may be equivalent. Verify the effect with a test. Root-level events and direct markup reads are covered. Inspect child components separately. Presentation-only output, arbitrary host code, the actual request sequence and runtime data are outside this analysis.

## Compare rendered controls

Try the same sample with two templates, or compare two samples even if the template is unchanged.

```sh
jot review before/main.jot after/main.jot --data rows.jd
jot review before/main.jot after/main.jot --before-data old.jd --after-data new.jd --json
```

The `rendered` section matches events by the typed key path, named ancestors and the control's own identity. In a keyed row a unique element and event can stand alone. Give two buttons in the same row distinct parts. Name the roots of repeated components so that identical keys in different components stay separate. Missing or ambiguous ownership limits what can be compared.

The row numbers are one-based positions among keyed siblings for locating a change. They never decide identity. Moving an item with its key leaves its bindings intact. Two changed controls in one row count as two changes and one `retargetedRows` entry. This count covers changed actions and arguments, including disabled controls. The comparison also distinguishes labels, explicit accessible names, disabled state, additions and removals. It checks simple label references in the same scope. Test platform accessibility separately.

The text report shows up to 12 rendered changes. JSON includes every site, its key types and any source locations. Neither report prints rendered keys, labels, payload values or handles. A sample only exercises the paths it renders. For an app-specific rule such as “each Play button opens its own album”, compare against the expected album IDs in an independent test.

## Compare JotData

`jot review before.jd after.jd` compares two JD 0.1 data documents and their imports before conversion to JSON. Each side has a separate import root. Use `jot check jotkit.jd` for manifest validation. A template with `--data` needs a tree. A direct data review can also handle shared targets and cyclic objects.

```jd
>> playlist
  > tracks
    # Rain [duration: 45]
    # Sea [duration: 45]
  featured: &tracks.Rain
  first: &tracks[0]
  replay: &first
```

Swap the two track declarations. The reviewer reports the array reorder. The named selection still resolves to Rain. Both `first` and `replay` now point to Sea, even though all three tracks in a JSON projection of the selections would look alike.

- **Reference retargeted** means a reference reached a different source slot.
- **Reference path changed** means the selector changed but currently resolves to the same slot.
- **Referenced data changed** indicates an edit to a dependency, including a changed value inside a shared object.
- The report lists field moves as separate removals and additions. It follows explicit labels within each array. Anonymous items have positional identity only, including objects with an `id` field.

The report uses file names, one-based lines and slot numbers. It omits keys, labels and values. Use `--json` to see all changes. A reference-only loop, missing target or other error blocks the comparison.

## Read the report

- **Location** points to the event value. Lines and columns start at one. A control with two handlers contributes two sites.
- **Matching** uses the element, event and scoped identity. Give each control a stable `id`, `data.testid` or `part`. Keys preserve their source type. A loop represents a source pattern, so two buttons with the same role in that loop need distinct identities. A new identity can produce a removal and an addition. Labels, targets, line numbers and generated runtime handles never break a tie.
- **Changes** distinguish actions, argument sources and types, labels, bindings, direct action implementations, dependencies, additions and removals. Bindings include conditions, disabled state, explicit accessible names and controlled inputs. `$event` marks an implicit typed payload. Declared parameter types describe what the handler expects.
- **Effects** list direct assignments in the selected local action, including conditional ones. Host effects are unknown. Check actual I/O, imported components and live values separately. A matching result alone cannot establish that the interaction is correct.
- **Privacy** matters even for a local report. It includes authored labels, identifiers, file names, numeric and Boolean constants, and symbolic references. String arguments, expression bodies and method bodies stay out of the report. No live data is supplied. Check the contents before sharing.

The command exits `0` for valid comparisons, including edits and unmatched sites. It exits `1` for a failed check or unreadable project and `2` for invalid usage. A failed source check reports diagnostic codes and locations. Use the regular project checker for full messages. Setup and file errors go to standard error.

## Choose a policy for a build check

A review is informational by default. Both of these switches are opt-in.

```sh
jot review before/ after/ --require-complete
jot review baseline.jd candidate.jd --fail-on-change
jot review before/ after/ --require-complete --fail-on-change --json
```

- `--require-complete` returns status 1 when screen events cannot be paired reliably, including in supplied samples. Give ambiguous controls stable, distinct parts or IDs. Skip this switch for JD.
- `--fail-on-change` returns status 1 for any reported change. This includes copy, order and additions. Use this for a deliberately frozen baseline. Inspect the comparison to judge whether a change is intended.

Flags affect the exit status. The JSON report still distinguishes invalid input, an incomplete screen comparison and valid changes. An unchanged review is not a substitute for an interaction test.

## Use from Node

Maintainers can still run `node jotkit/tools/review.mjs before.jot after.jot` or `node jotkit/tools/review.mjs --inspect main.jot` after building the `jotlang` workspace. Both front ends use the same comparison and formatting functions.

```js
import { compareBehavior, reviewProjectFile } from 'jotlang/project'

const before = reviewProjectFile('../mixer/before.jot')
const after = reviewProjectFile('../mixer/after.jot')
const report = compareBehavior(before, after)
console.log(report.status, report.matched, report.changes, report.unmatched)
```

For templates, pass `{ dataFile, props, actions }` as the optional second argument of `reviewProjectFile`. Each entry is optional. Host schemas use the same types as `compileTemplate`. For example, `{ props: { id: 'Int' }, actions: { open: ['Int'] } }` supplies a type for `&id` and a signature for `@open`. The resulting `coverage` entry separates the source of a type from whether a sample was checked. It is absent when the source fails checking.

For a local app, compare the `view` fields of two checked model responses at the same interaction step. This API uses the supplied document trees directly. It does not run a model or validate untrusted IR.

```js
import { compareRendered } from 'jotlang/project'

const result = compareRendered(previous.view, current.view)
console.log(result.retargetedRows, result.changes, result.unmatched)
```

Version 1 of the developer report uses `invalid` when diagnostics block comparison, `partial` when sites lack an identity or have ambiguous matches, and `compared` otherwise. Inspect `changes` and `unmatched` separately. JSON is for reading the result. Compare the original in-memory snapshots because serialized reports omit private comparison data.

Run `npm test --workspace jotlang` and `node --test jotkit/tests/review.mjs` to check the implementation. To run the same suite with an empty executable search path, set `JOT_NATIVE_REVIEW` to the native Jot executable. The developer report leaves language acceptance and document IR unchanged.
