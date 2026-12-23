# Jot packages

**Design draft 0.2 · 18 December 2026 · For review**

A developer should be able to share a Jot button, install it in an app, read its docs in the editor and explain every dependency in the build. A team should be able to reproduce that build offline and see exactly what an upgrade will change.

New projects use **`jotkit.jd`** by default. Existing **`jotkit.json`** projects keep their format. Both describe the same settings. The [CLI](../../../jotkit/cli/README.md) already creates, checks and builds local projects with [JotData 0.1](../../JOTDATA.md), JotScript and Joss.

Package commands, workspaces, bare package imports and `jot.lock` remain proposals. Start with editable local packages. Add typed platform adapters and remote distribution later. Today the compiler accepts relative file imports inside a project and explicit `app/name` services.

| Reading path | Question |
| --- | --- |
| [First use](#first-use) | How do I add a local button to my app? |
| [Manifest formats](#manifest-formats) | How do JD and JSON describe the same project? |
| [Share a workspace](#share-a-workspace) | How can several apps and libraries share code? |
| [Local resolution and lockfile](resolution.md) | Which files can a package use, and when does the lock change? |
| [Platforms and outside packages](adapters.md) | What happens to a Rust crate or browser library on iPhone? |
| [Upgrades and distribution](distribution.md) | Who chooses versions, and what can an install run? |
| [Acceptance tests](acceptance.md) | How do we know it works? |

## First use

Keep a single-screen project as simple as it is today. Relative imports need no package name, registry account or lockfile. Suppose you start from the existing `counter` example and want to share its Add button. The first two lines create the app and enter it. The remaining commands illustrate the proposal.

```sh
jot init counter --example counter
cd counter
jot init packages/controls --lib
jot add ./packages/controls --dry-run
jot add ./packages/controls
jot check
```

`--lib` creates a private local 0.6 library named after the folder, initially at `0.1.0`. Its starter [view](examples/counter/packages/controls/Controls.jot) has a `step` input and a documented `change` event. The [library manifest](examples/counter/packages/controls/jotkit.jd) exposes that view as the root export. There is no `main.jot` requirement for a library. The library can be checked and documented on its own.

Here is what the preview should tell you.

```text
Would add controls 0.1.0 from ./packages/controls
  jotkit.jd     name this app counter 0.1.0 and add controls
  jot.lock      create a local graph with 2 packages
  main.jot      unchanged
No downloads, build scripts or new permissions.
```

Run the command without `--dry-run` to write just the [app manifest](examples/counter/jotkit.jd) and [lock](examples/counter/jot.lock). Existing app IDs, storage settings, formatting and unrelated keys survive. A [before-and-after example](examples/first-add.json) gives the exact machine-readable plan. The generated app ID is fixed in the example for repeatability.

The CLI should suggest the import. The developer decides when to change the screen. In [the edited counter](examples/counter/main.jot), import the component inside the script and replace the Add button in the document.

```jot
  import Controls from "controls"
```

```jot
    > Controls [step=&step on.change=@add($event.by)]: <
```

A metadata edit alone must preserve compatibility with an existing save. Editing the screen is a separate change. Check the [save policy](resolution.md#saves-and-package-changes) before shipping a refactor.

For an unnamed local 0.6 app, use the folder name if valid. Otherwise show how to choose one with `jot add ./packages/controls --name counter`. `--name` sets the initial app name. `--as` chooses the import alias. Never silently rename a managed app. For an unpinned source, a 0.5 project, a template or a remote document, explain the separate migration path. Adding a dependency must never change the edition or execution profile.

## Manifest formats

Use one manifest in a directory. `jot init` and `jotlang init` create `jotkit.jd`. An earlier JSON project needs no conversion. Mixing formats across different members of a workspace is fine. If the same folder contains both, fail with the names of both files before editing or building. A parse failure in one cannot fall back to the other or to a parent project.

The first add above produces the following manifest. The [equivalent JSON](examples/json/counter/jotkit.json) is an alternative for tools that generate projects. In either case the [lock](examples/counter/jot.lock) stays identical.

```jd
>> jotkit
  appId: "app-counter-example"
  edition: "0.6"
  profile: local
  strict: true

  # package [name: counter version: "0.1.0"]
  # dependencies
    # controls [path: "./packages/controls"]
```

Use `# dependencies` to map each import alias to its source. `> dependencies` would create an array and a JSON projection would lose the aliases. For a list such as `workspace.members`, use `> members` and `|` items. Quote editions and versions. The number `0.6` is different from the string `"0.6"`. See [the manifest rules](resolution.md#manifest-rules).

## Share a workspace

Suppose a team keeps a reusable button and a scoring library beside an app in one [workspace](examples/workshop/jotkit.jd). The commands below start in `apps/scoreboard` with both libraries already present. They show the proposed command line. The checked-in example shows the resulting files.

```sh
jot add --member @workshop/controls
jot add --member @workshop/scoring --as score
jot check
jot why @workshop/scoring
jot docs
```

The direct dependency uses the short name `score`. The button calls the same library `points`. Run `jot why` to see both paths.

```text
@workshop/scoring 0.3.1   packages/scoring
  scoreboard → score
  scoreboard → controls (@workshop/controls 0.2.0) → points
One package, two references.
```

For a routine add, the default output fits in a few lines. The diff and dependency paths are always available with `--dry-run` and `why`.

```text
Added @workshop/scoring 0.3.1 as score
Reused packages/scoring already used by controls
Changed apps/scoreboard/jotkit.jd and jot.lock
  import { Score, add } from "score"
```

The [app manifest](examples/workshop/apps/scoreboard/jotkit.jd) names the dependencies. Both commands update the workspace's [jot.lock](examples/workshop/jot.lock) in the same transaction as the manifest edit. Commit both. A teammate with the same files can immediately run `jot check --frozen`.

```jd
>> jotkit
  edition: "0.6"
  profile: local
  strict: true

  # package [name: scoreboard version: "0.1.0"]
  # dependencies
    # controls [workspace: "@workshop/controls"]
    # score [workspace: "@workshop/scoring"]
```

The [app](examples/workshop/apps/scoreboard/main.jot) owns the counter. The [component](examples/workshop/packages/controls/Move.jot) emits an event and the [shared module](examples/workshop/packages/scoring/score.jots) owns the type and the calculation.

```jot
>> script [type=jot]:
  import Move from "controls/move"
  import { Score, add } from "score"

  state game: Score = { moves: 0 }
  action apply(by: Int) { game = add(game, by) }
<< script

>> document:
  > text: Moves &game.moves <
  > Move [score=&game on.change=@apply($event.by)]: <
<< document
```

An author defines a **small public surface** by listing exports. For example, the controls package contains these entries.

```jd
>> jotkit
  edition: "0.6"
  profile: local
  strict: true

  # package [name: "@workshop/controls" version: "0.2.0"]
  # exports
    move: "./Move.jot"
    theme: "./theme.joss"
  # dependencies
    # points [workspace: "@workshop/scoring"]
```

The package also exposes a [Joss stylesheet](examples/workshop/packages/controls/theme.joss) as `controls/theme`. An application could opt in with `>> style [from="controls/theme"]` once package resolution lands. Today an ordinary project can use `>> style [from="./theme.joss"]`. The `.jotstyle` spelling remains readable for existing sheets.

`controls/move` resolves to `Move.jot`. Inside that component, `./step.jots` is a private helper. Even though it exports a constant to its own package, the app cannot import `controls/step`. Renaming the helper has no effect on consumers. Both aliases for the scoring library yield the same `Score` type. Component state still follows the instance key and store state still follows its declared lifetime.

## Command contract

Use the existing `jot` executable. Use `jot --help` to find package commands and `jot add --help` to see local examples without opening an account or going online. Use `add` to declare a dependency, `install` to reconcile edits and `why` to trace it. Examples assume the current package. From the workspace root, `-p scoreboard` selects a member by its declared name. A mutation without an unambiguous member fails and lists the choices. Adding the same source and alias twice is a no-op. Never repoint an occupied alias or give an existing source a second alias within one manifest by accident. Suggest `--as` for naming a different dependency. Use an explicit manifest edit for renaming a dependency already in use.

| Local command | Required behavior |
| --- | --- |
| `jot add ./packages/controls` | Read the local package name, propose its last segment as alias and update the graph. Use `--as` to rename it. |
| `jot add --member @workshop/controls` | Select an explicitly listed workspace member. A missing member is an error. |
| `jot remove controls` | Remove this direct alias. Check remaining imports before writing and keep packages used by other edges. Never delete a source folder. |
| `jot install` | Reconcile hand-edited manifests with the graph. Retain valid choices. Running it twice with the same inputs leaves files and modification times unchanged. |
| `jot check`, `jot docs` | Validate or document the current package using local files. At a virtual root, check all members or build a member index. Never fetch, install, execute build hooks or write locks. |
| `jot tree`, `jot why NAME` | Show the forward tree or every reverse path in the selected graph. Accept a direct alias or a full package name. On ambiguity list the candidates and require an explicit choice. Include aliases and stable package origins. |
| `jot metadata --json` | Print the [versioned graph](resolution.md#tools-and-diagnostics) read by the editor and build. Never infer dependencies from the machine's cache. |
| `jot build`, `jot dev` | Prepare a missing or stale local lock once, then compile the requested output. A valid checkout needs no separate install. Retain the current build flags and output semantics. |

If the default interpreter cannot load a project's imported modules, report the supported compiled command, such as `jot dev --target web`, and its prerequisites. Do not install a toolchain or silently change the requested output. A local dependency is a live edit. Saving a change to a shared function should update every affected running preview and keep compatible state. It should not rewrite `jot.lock` or recompile unrelated apps. A new package capability or incompatible state layout requires fresh validation before replacing the last working preview.

### Predictable flags

| Flag | Guarantee |
| --- | --- |
| `--dry-run` | For graph mutations, show the proposed manifest and lock diff, imports affected, added targets and executable dependencies. Do not write files, populate a cache or invoke another tool. Identify any metadata needed from a network. |
| `--locked` | Require a current lock for the requested graph. Reject a missing or stale lock before changing any project file. A later remote implementation may fetch the exact locked bytes. |
| `--offline` | Do not contact the network. A mutable operation can still reconcile available local inputs. A missing immutable object is a precise error. |
| `--frozen` | Combine `--locked` and `--offline`. Build artifacts and a verified local cache can still be written. |
| `--json` | Emit one versioned result on stdout, with a stable diagnostic code, related paths, suggested action and planned changes where applicable. Human progress goes to stderr. |

Locks cover managed projects only. `check`, `docs`, `tree` and `metadata` can compute a local graph in memory when unlocked and report a missing or stale lock. A locked invocation must fail instead. `add`, `remove` and `install --repair` cannot run with `--locked` or `--frozen`. A locked `install` may verify a current graph and prepare the permitted cache. It must fail if reconciling the graph would change the lock. A dry run never turns into an apply. Existing single-file workflows must not need empty locks.

### Errors should tell me how to fix them

```text
package-export-private  apps/scoreboard/main.jot:3
  import { increment } from "controls/step"
                             ^^^^^^^^^^^^^
  @workshop/controls 0.2.0 does not export "step".
  Available import  controls/move
  Use a public export or ask the package author to expose a supported API.
```

A typo can suggest an existing dependency or export. The editor may offer an explicit, previewable manifest edit. Merely typing a name, opening a project or accepting a symbol completion must never install a third-party package.

## Developer experience after the first release

- **Add a published library.** `jot add @studio/calendar` pins a compatible resolution and writes a readable constraint. `jot info @studio/calendar` shows the owner, docs, examples, supported targets, permissions, release history and dependencies before installation.
- **Understand upgrades.** `jot outdated` shows current, compatible and latest releases separately. `jot update calendar --dry-run` explains the changes and any newly required native code. `jot update calendar` moves only the affected graph. Major upgrades require editing the constraint or an explicit `add` with a new range.
- **Know the target.** `jot check --target ios` reports incompatible packages even without an Apple SDK. `jot why chart --target web` shows which entry selected a browser dependency. A local build for iOS should have no need to install that dependency.
- **Share safely.** `jot fetch` prepares offline builds. `jot vendor` exports verified sources and a source map. `jot pack --list` previews the file set. `jot publish --dry-run` validates that exact archive. Publication requires a separate explicit command.
- **Find help in the editor.** Package exports should offer completion, go-to-definition, signature help, deprecation notes, `%%` documentation and examples from the selected version, including during an offline session.

## Decisions proposed for the first release

1. Keep one manifest and add a human-readable lock. A workspace is optional. Keep the compiler, JotScript, JotKit, IR and package versions independent.
2. Resolve explicitly declared public exports only. A short name in source belongs to the importing package. No lookup through parent dependencies, hidden search paths or a global registry.
3. Allow a single source and version for each Jot package name in a workspace. Resolve conflicting requirements with an explanation. Keep Rust and JavaScript version rules in their own ecosystems.
4. Ship editable packages, tools and useful diagnostics first. Add typed adapters after the local contract works. Add an index or hosted registry only when independently developed packages need distribution.

The current implementation has no package resolver. A good first milestone is to use the checked-in workspace directly through the native CLI, Node host, language server and docs with no import rewriting. The [acceptance plan](acceptance.md) specifies the release gates.
