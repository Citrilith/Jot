# Acceptance plan

[Package proposal](README.md) · **Draft 0.2**

## What is executable today

Use the [first add plan](examples/first-add.json), [counter](examples/counter/main.jot), [example workspace](examples/workshop/jotkit.jd), [expected lock](examples/workshop/jot.lock), [platform plans](examples/targets.json) and [version decisions](examples/versions.json) to review the design. Build the compiler in the repository root with `npm run build:lib --workspace jotlang` first. The offline review archive includes the built JD reader. From the draft directory, run the following headless checks.

```sh
node --test checks/contract.test.mjs
```

The [tests](checks/contract.test.mjs) use Node's built-in test runner. They parse each of the six JD manifests, compare it with its JSON equivalent and check the sample graph, public names, determinism and narrowly scoped [example calculations](checks/examples.mjs). They do not load outside packages, ship an installer, execute arbitrary manifests or test the real compiler's package lookup. The [JSON Schemas](schema/manifest.schema.json) use Draft 2020-12. They can also be checked with `python3 checks/schema.py` with Python 3 and `jsonschema` 4 installed. Neither command is an end-user dependency.

New starters use `jotkit.jd` and `.joss`. The current CLI still rejects bare package imports. Historical CLI `5619f9a` was used for the source mapping experiment below. The following source files identify the implementation boundaries.

| Area | Existing behavior and next change |
| --- | --- |
| [Node project host](../../../packages/compiler/src/project.ts) and [native CLI](../../../jotkit/cli/src/project.rs) | Keep current file ownership checks. Add a package-aware lookup that returns the exporting owner's identity before reading any file. |
| [JotScript modules](../../../packages/compiler/src/jotscript/modules.ts) and [components](../../../packages/compiler/src/jotscript/components.ts) | Preserve cycle detection, limits, type identity and event verification. Dispatch bare specifiers to the shared resolver before applying relative-path validation. |
| [Services](../../../packages/compiler/src/jotscript/services.ts), [declarations](../../../packages/compiler/src/v06/declarations.ts) and [styles](../../../packages/compiler/src/v06/styles.ts) | Preserve `app/name`, declaration-only imports and inert styles. Validate the export kind and importing owner at every call site. |
| [CLI compilation](../../../jotkit/cli/compiler.ts) and [docs](../../../jotkit/cli/src/reference.rs) | Use logical source IDs across packages. Keep diagnostic locations and unsaved text accurate. Eliminate assumptions that every file has the app's root prefix. |
| [Rust build path](../../../jotkit/cli/src/build.rs) | Keep the generated runtime's Cargo inputs separate from the Jot lock. Later introduce reviewed bindings and target receipts without letting a dependency override tool configuration. |

A development check mapped the example's three bare specifiers to explicit relative paths in an isolated copy. The current toolchain then compiled it for native Rust and Wasm. The model displayed zero, incremented once, rejected replay of the old event, and saved one move. The proposed resolver must reproduce the result **without changing any source file**. The temporary mapping only demonstrates compatibility of the underlying language and runtime.

### Counter save check

At the same revision, a native build of the existing `jot new counter --example counter` saved a count of 2. A build with identical source and the proposed manifest and lock restored the value. The preview compiler ignores the new package fields. A third build extracted the Add button as in the [counter example](examples/counter/main.jot), using the current relative import in place of `"controls"`. Its runtime returned `incompatible-save` for that same snapshot. The [schema calculation](../../../jotkit/cli/compiler.ts) includes source text. This result motivates a [save compatibility gate](resolution.md#saves-and-package-changes). It does not establish that a package resolver, saved-data migration or automatic recovery exists.

## Release 1 · Editable packages

Start with read-only resolution, then add lock writing and commands. Do not introduce network sources in this release.

| ID | Given and action | Required outcome |
| --- | --- | --- |
| L01 | Check, document and build an existing unmanaged app, a 0.5 example and a template | Existing behavior and IR remain unchanged. No workspace, lock, network or new package metadata. |
| L02 | Add a nested library with a root export to a plain local 0.6 app | Preview the exact change, then write the manifest and lock. The app ID and persisted state survive. The package checks without an app entry. |
| L03 | Install the workshop from two different paths, reversing member and key order | Byte-identical canonical lock, metadata and logical IDs. A second install preserves modification times. |
| L04 | Open the workshop app in the editor, check it through both project hosts and generate docs | One `Score` identity. Both declared names resolve. The library's private helpers remain private. Imported signatures, `%%` comments, diagnostics and definitions point to the right source. |
| L05 | Compile the unchanged workshop and trigger the component event in native and Wasm | Equal responses. One increment, both labels update, a stale replay is rejected and the saved model contains one move. |
| L06 | Try an undeclared transitive alias, unexported helper, wrong export kind, service collision, unsupported profile and library request for an app service | Fail with an owner-specific diagnostic and no unauthorized reads, fallbacks or grants. |
| L07 | Try `..`, encoded traversal, case mismatch, symlink swaps, device names, a nested unlisted app and duplicate JSON keys | Reject invalid ownership and ambiguous input before reading outside the package. Preserve valid sibling and internal relative imports. |
| L08 | Remove a member, create a cycle or give two folders the same identity | Show every conflicting origin or the complete cycle. Leave the previous lock intact. Never search a registry. |
| L09 | Edit a helper and an exposed signature separately during development | Rebuild affected consumers only. Keep compatible state. Show incompatible imports without replacing the last valid preview. Neither body edit nor signature alone changes resolution. |
| L10 | Move an export, change a version or remove an edge, then check with `--frozen` | Report the first stale input with a repair command. No writes. An approved install changes only affected lock entries. |
| L11 | Force disk-full, termination between renames, competing writers and an independent manifest edit | Readers see one complete generation or a recovery diagnostic. No lost user edit or half-committed graph. |
| L12 | Test read-only checkout, missing lock, malformed lock, unsupported format, including paths with spaces | Consistent diagnostics and exit codes. Dry run is side-effect free. Read-only checks of a complete lock succeed. |
| L13 | Import a shared style, props declaration and action declaration from another package | Check file kind, token policy, declared symbols and public parts. Reject executable code in declaration-only positions. |
| L14 | Use `jot remove` on a referenced alias and then on an unused alias | The first attempt identifies the imports. The second drops only unreachable graph nodes. Neither deletes package source. |
| L15 | Save a nonzero count, add the library without editing the screen, then extract the button and try both old and incompatible saves | The metadata-only change restores the count. Report changed or unknown compatibility after editing source. On rejection, keep the original bytes intact and pause writes. Never relabel the save. |
| L16 | Run `jot add ./packages/controls --dry-run --json` from the starter counter, then apply and repeat | Match the [expected fields](examples/first-add.json), leave the screen untouched, produce the checked-in lock and return an empty change list on repetition. Revalidate a preview after concurrent edits. |
| L17 | Read each JD and JSON pair, then mix member formats in the same workspace | Produce identical values, graph and lock. Report a conflict if both names occur in a directory. Reject invalid indentation, repeated aliases, array-valued dependency maps, numeric editions and linked manifest values. |
| L18 | Edit JD and JSON manifests with a dependency change | Preserve each format, app identity and untouched syntax. Leave an uneditable source intact. Emit `.joss` for new Joss files. Resolve existing `.jotstyle` paths without rewriting them. |

Measure cold check, warm check, one private body edit and a public change with multiple apps. Record wall time, file reads, cache hits, lock writes, process launches and network attempts. A no-change check must have zero installs, downloads and lock writes. An unrelated app must receive zero rebuilds after a private edit. Establish measured baselines on representative machines before promising latency.

## Release 2 · Typed adapters

- Use one real domain crate in both a native app and Wasm. Compare value, error, cancellation and restoration behavior. Confirm no JS runtime is required for a native-only build. Check a browser-only dependency fails before native SDK or package tool invocation.
- Use a real custom view with an accessible alternative. Exercise missing registration, incompatible contracts, failed startup, explicit platform absence, stale events, disposal and state-preserving refresh. A trust or integrity failure must never choose another implementation.
- Test npm and Bun independently against the same locked package. Verify a Deno and JSR workflow separately before claiming support. Capture target-specific locks, runtime compatibility, code execution policy, license inventory and additional bytes shipped.
- Verify selected-tool failure, stale adapter locks, conflicting implementations and unavailable SDKs. An unrelated web tool must never be required to validate an iPhone-only graph.

## Release 3 · Distribution

- Test stable and prerelease boundaries, compatible upgrades, conservative backtracking, incompatible ranges, source conflicts, yanks, revocations and stale advisory metadata with simulated registries and a repeatable catalog snapshot.
- Verify search reaches only the selected registry. Check that offline documentation and the editor follow the locked version through an upgrade and rollback. Test private namespace isolation, archive integrity, cache corruption, interruption, poisoned mirrors, missing vendor files and a clean offline restore. Never use a real publication or live credentials for a conformance test.
- Pack two independently authored libraries and build fresh consumers from their packed bytes. Verify the file list, documentation, target checks, declared permissions, reproducibility, safe credential handling and rollback. Demonstrate a recovery procedure before opening a public registry.

Keep tests headless whenever possible. If a test would open or foreground a window, take focus, control the screen or interrupt the user, explain the interruption and wait for explicit permission. Include that instruction in test handoffs.
