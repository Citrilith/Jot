# Local resolution and lockfile

[Package proposal](README.md) · **First implementation contract** · Draft 0.2

In this proposal, “must” describes a release requirement. This contract neither changes Jot 0.5 nor grants executable features to remote documents. The [managed manifest schema](schema/manifest.schema.json) and [lock schema](schema/lock.schema.json) cover JSON structure. File ownership, identity and graph checks below are also required.

## 1. Project boundaries

### Manifest rules

`jotkit.jd` is the default. `jotkit.json` remains a supported alternative. Directory discovery, validation, dependency identity and locking use the same normalized object. A single directory can supply at most one of the two. Report `package-manifest-conflict` with both paths even when the contents match. Never merge, choose by timestamp or silently convert the file. Treat either name as a project boundary, including if it is invalid.

- **JD.** Use the [JotData 0.1 reader](../../JOTDATA.md) with an object root. Use `#` for package, export and alias objects, `>` for arrays, and `|` to append array values. The display name `jotkit` adds no wrapper. Keep manifest data self-contained. Reject JD import directives, references and labels on array elements to avoid ambiguous edits and loss of identity. Standalone data files retain full JD syntax. JD 0.1 has no comments.
- **JSON.** Parse a JSON object and preserve unknown host settings. Reject duplicate decoded keys including escaped spellings. Existing apps keep their manifest filename on every edit.
- **Both.** Validate the resulting object with the same rules. Never coerce edition, version, boolean, path or identifier types. Preserve the original source and property locations separately for diagnostic and editing tools. The machine-generated `jot.lock` remains canonical JSON. Converting an equivalent manifest alone cannot change a resolution, app ID or lock.

Managed package behavior is opt-in through `package` or `workspace`. A `dependencies` or `exports` field without a package produces `package-manifest`. Read UTF-8 documents, reject duplicate keys at any depth, and report the source range of the second occurrence. Preserve unrelated host settings on edits. Reject unknown keys inside the new package, workspace, dependency and lock records. A tool that cannot interpret a package must never manufacture a new lock for it. Existing preview binaries may ignore new manifest fields. Require a package-aware toolchain in CI and reject unsupported package manifests before attempting imports.

A **package** is one project directory with an explicit name and version. An app supplies `main.jot` or an explicit screen. A library supplies explicit exports. A package may contain both. In the first release a participating source project declares `edition: "0.6"` and `profile: "local"`. Existing `strict`, `style`, `services`, `appId` and presentation settings retain their existing validators. Directory overrides still set only the profile. A file under another profile cannot use executable package imports.

A **workspace** is a directory with a [virtual root manifest](examples/workshop/jotkit.jd) and an explicit, nonempty list of member directories. The virtual root owns the lock. It has no app, defaults, scripts or exported modules. Each member owns its edition, profile, strictness, style and service declarations. Creating a workspace must never silently adopt a nested app or alter its settings.

### Names and paths

| Field | Meaning |
| --- | --- |
| `package.name` | An unscoped name or `@scope/name`, at most 100 ASCII characters total. Each segment starts with a lowercase letter, followed by lowercase letters or digits and optional hyphen-separated groups of letters or digits. |
| `package.version` | A [SemVer](https://semver.org/spec/v2.0.0.html) release or prerelease with all three components. This draft excludes build metadata to avoid ambiguous release identities. The language edition is independent. |
| `dependencies` | A map from local alias to a source. The alias is one unscoped segment up to 64 characters. Reserve `app` for services. An absent map is empty. |
| `exports` | A map from `.` for the public root, or a slash-separated subpath of lowercase name segments, to one explicit relative file. A key is at most 160 characters. No default file is inferred. |
| `workspace.members` | Portable paths relative to the virtual root, such as `apps/game`. The order has no meaning. No globs or implicit discovery. |

A source descriptor has **exactly one** branch. `{"workspace":"@workshop/controls"}` selects a declared member by its complete name. `{"path":"./packages/controls"}` selects a descendant package by directory. Both read the actual version from the selected manifest. A workspace member must be referenced through its name. A path may select a nested library with its own manifest. It cannot cross another package, select a member, enter another workspace or escape its owner. An app and library in sibling directories can share an explicitly declared workspace. There is no implicit search in user directories.

Member and package paths use forward slashes. Segments use ASCII letters, digits, underscores and hyphens and cannot start with a hyphen. Export paths begin with `./` and end in `.jot`, `.jots` or `.joss`. Accept `.jotstyle` on existing exports for compatibility. The same segment rule applies to the filename stem. Reject platform device names, ambiguous case, non-exact spelling, links, junctions, absolute names, URI escapes, query strings, control characters, network paths, repeated separators and traversal. Reject portable case collisions even on a case-sensitive disk. Reject any path whose real location changes owners. Validate the file actually opened, including during packing and writes. These rules apply to new package paths. Existing relative imports can use `../` within their own root.

## 2. Resolve the graph

1. Start from the selected source or directory. Find the nearest directory with `jotkit.jd` or `jotkit.json`. Respect its nested project boundary. For an explicit member, use the nearest enclosing virtual root listing that exact directory. For a standalone app, use its own directory. A containing virtual root cannot capture an unlisted app. A nested workspace has its own lock. Reject duplicate, overlapping or link-aliased member roots.
2. Use the workspace members, or the single standalone project, as graph roots. Read every reachable local dependency. Resolve a workspace edge only against that root's member table. Resolve a path edge only below the declaring project's root. An unlisted nested library can be a path dependency. When entered independently it must not acquire an ancestor's undeclared dependencies. A path library must be independently resolvable and may have its own child path dependencies. It cannot use workspace edges. Its own lock has no authority over the consuming graph.
3. Validate names, sources, versions, exports and effective profiles before compiling. Reject a dependency cycle even when the problematic export is currently unused. Print the full cycle. Reject two distinct origins with the same package name, even at identical versions. A local dependency on an omitted member never falls back to a registry or cache.
4. Resolve an import against the manifest of the **file that contains it**. Check direct edges only. Follow the exact export key and enforce the required file kind. Resolve further imports from the exporting package. Within a file, apply the ordinary JotScript visibility, type, event and cycle rules.
5. Compute public module identity from the selected package, its canonical package-relative file and the declaration. Use the same identity for every alias. Two aliases for the same dependency in one manifest are an error. Different consumers may choose different aliases. A type, exported store declaration or compiled module reached through two edges has one identity per graph. Component instances and store lifetimes remain separate runtime concerns. Do not use absolute machine paths in exported identifiers or persisted schemas.
6. Limit compilation to modules reachable from the requested entries. `check` on a library must also validate each declared export. The workspace lock records declared edges, including unused ones, so a preview can add an import without changing the resolution. A compiler may omit unused code from a target. `tree` describes declared edges and target reports distinguish unused code from omitted targets.

### Import lookup

| Request | Resolution |
| --- | --- |
| `import Move from "controls/move"` | Look up `controls` in the importing package, then its `move` export. Require a `.jot` view. |
| `import { Score } from "score"` | Look up the `.` export of `score`. Require a `.jots` module with an exported `Score`. |
| `import { increment } from "./step.jots"` | Use the existing relative loader inside the owner. Keep the extension. |
| `import { api } from "app/api"` | Use the current project's service contract. Never interpret the service as a package. An imported library cannot inherit an app's privileged service bindings. |
| `>> props [from="types/cart" type="Cart"]` | Require a declaration-compatible `.jots` export. Keep existing type checks. `actions` uses the same lookup with the action declaration subset. |
| `>> style [from="controls/theme"]` | Require a Joss (`.joss`) export. Keep style files inert, validate tokens and forwarded parts, and reject duplicate rule names. |

Bare specifiers use `alias` or `alias/subpath` exactly. There are no extension guesses, directory indexes, wildcards, dollar substitutions, URL imports or implicit access to transitive dependencies. A public file does not expose its folder. Exporting a `.jots` file still requires `export` on individual declarations. A component exposes only its declared inputs, events and public parts. A consumer cannot import its private actions or state. The local release does not inject library services into an application. Require an explicit supported host binding in a later adapter release, or report `package-service-unbound`. Source visibility controls imports. It cannot make secrets safe to distribute.

## 3. Format 1 of jot.lock

Keep a single `jot.lock` beside the root manifest, regardless of its format. Commit it for managed apps, libraries and workspaces. Ignore the lock of a dependency when resolving a consumer. The [complete example](examples/workshop/jot.lock) contains three packages and two references to one scoring module.

- Write UTF-8 JSON with two spaces of indentation, LF line endings, no BOM and a final newline. Top-level keys in order are `format`, `members` and `packages`. Only numeric format `1` is defined here.
- `members` lists the roots. The path `.` means a standalone project and cannot appear alongside other members. `packages` contains one record per reachable directory. Paths use forward slashes relative to the lock root, with no `./` prefix.
- Each record has `path`, `name`, `version`, `exports` and `dependencies` in that order. Preserve export paths including their `./`. Each alias maps directly to the selected record's path. Write absent maps as `{}`. Sort members, records by path and keys inside maps by ascending ASCII byte order.
- Reject unknown formats without rewriting them. Reject duplicate records, dangling aliases, missing roots, cycles and unreachable extras. Compare a well-formed lock to the recomputed canonical graph. Whitespace and object order are insignificant when reading. Automatic writes use the canonical form. An equivalent, valid lock requires no write.
- Keep mutable source text, timestamps, machine paths, tokens, build outputs, `appId` and user settings out of the lock. A code edit changes build inputs. An export, name, version or dependency edit changes resolution. The checkout supplies local bytes, so a local lock alone does not reproduce uncommitted work. Record the source revision or content hashes separately for release builds.
- Format 1 contains only local packages. Immutable downloads, target selectors and foreign lock references require a new explicit format. An unsupported reader fails before fetching or compiling. It must never discard those records to get an older tool working.

### Reconciliation and recovery

`install` computes the graph from the current manifests. A missing or stale readable lock can be regenerated. Report a malformed lock and preserve its bytes. For a damaged format 1 file, `jot install --repair` first saves a non-overwriting backup, then reconstructs the lock from local manifests. Never repair an unsupported newer format. Changing only one member may change the shared lock. A read-only or locked command must never repair it. In the first release all roots share one local graph, so a stale graph anywhere fails a locked workspace check.

Mutations must follow these observable steps.

1. Obtain an exclusive writer lock for the root. Readers see the last complete generation or wait. Record the manifests and lock versions used to plan the change.
2. Validate the proposed graph and affected imports. Stage changed files on the same volume and preserve unrelated keys, user edits and permissions. Never initiate a compiler, lifecycle script or network call just to remove an edge.
3. Before committing, detect independent edits. Abort with `package-edit-conflict` if the inputs have changed. Flush a recovery record and publish the new files, with `jot.lock` last. Release the writer only when readers can obtain a consistent generation.
4. On failure restore the prior manifest and lock together. After a crash the next writer completes or rolls back a known generation before proceeding. When a user's later edit prevents safe recovery, preserve all copies and explain the conflict. Do not claim multiple filesystem renames are one atomic operation. Do not delete source, untracked files or the last usable build.

### Cache and live editing

Resolve using real inputs. Cache entries may accelerate that process but cannot supply undeclared packages. An artifact key includes the selected graph, relevant source and asset bytes, imported interfaces, edition, effective settings, compiler and runtime versions, ABI, target, profile, feature choices and applicable outside lock digests. A path move across machines or an alias edit must not leak an absolute filename into type identity.

Watch reachable manifests, source files, exports, service and style files, links and failed lookups. Invalidate the affected reverse dependencies. Keep unmodified views mounted when keys, interfaces and state schemas remain compatible. Recheck changed behavior even when the public signature is unchanged. A successful swap cancels obsolete work. A failed build retains the previous preview and reports the originating package path. Package replacement must not silently switch app identity, discard persisted data or migrate an incompatible save.

### Saves and package changes

Keep the application storage key, the model's save identifier and the package graph distinct. A package command must never read, delete, translate or replace a user's saved data. An add, remove or lock update that leaves the compiled inputs unchanged must keep existing saves readable. Changes to a manifest, a local version string, a lock digest or a checkout path alone cannot justify changing the save identifier. Continue to honor existing app identity rules, including the path-based fallback for projects without an app ID.

Changing a reachable implementation or importing a component can change save compatibility. The [current CLI](../../../jotkit/cli/compiler.ts) includes the exact screen and imported source texts in its persistent identifier. Its development transfer check for eligible plain screens has a different purpose. Equality of field names or type names alone is insufficient evidence that an old save is safe to load.

When prior build metadata is available, the build should report a changed persistent identifier and the relevant inputs. Without that baseline, report compatibility as unknown. A running host must retain the original bytes on refusal, show the recovery path and pause automatic writes to that slot. Do not bypass validation, relabel a snapshot, silently reset progress or claim migration support. A separate migration design can address verified upgrades. Test both an unchanged screen and an actual refactor.

## Tools and diagnostics

The CLI, compiler, language server, formatter, docs generator, development server and preview tools share one versioned resolution contract. A formatter preserves the chosen specifier and never rewrites an alias to a filesystem location. A resolver supplies canonical package and file identities, typed import kind, source and diagnostic location. Use unsaved editor text on top of the last complete local graph. Show private modules only to their owner. A consumer's API index exposes exported declarations, component props, events, parts, docs and deprecations. Completion must offer declared aliases and valid subpaths only.

`jot metadata --json` returns a single object with `version: 1`, `ok`, `root` (logical `.`), `selected` (package paths), `lockStatus` (`current`, `missing` or `stale`), `graph` (the format 1 graph) and `diagnostics`. Use `null` for unavailable fields on failure. Other package commands use the same `version`, `ok` and `diagnostics` envelope plus command-specific output. Include a structured `changes` list for edits and dry runs. Report paths relative to the root. Never emit registry tokens, absolute private paths or environment values. Stable codes are independent of human wording.

```json
{
  "version": 1,
  "ok": false,
  "diagnostics": [
    {
      "code": "package-export-private",
      "severity": "error",
      "message": "The controls package does not export step.",
      "file": "apps/scoreboard/main.jot",
      "line": 3,
      "column": 29,
      "endLine": 3,
      "endColumn": 44,
      "related": ["packages/controls/jotkit.jd"],
      "hint": "Use controls/move or expose a supported export."
    }
  ]
}
```

### Previewable edits

An edit preview must be useful to an editor without giving it permission to apply changes. See the [first add plan](examples/first-add.json). The file surrounds the expected response with the command, directory and input manifest. Only the value of `expected` goes to stdout.

- The plan identifies the actual filename, `jotkit.jd` or `jotkit.json`. Its keys describe the parsed object. Apply the smallest change to the original source, respecting indentation, line endings and inline groups. Reparse and check that only the approved fields changed. If a safe edit is unavailable, show a manual edit and leave the file intact.
- Return `dryRun` and an ordered `changes` list. Each entry names a root-relative `file`, an operation `op` and an array of literal object keys `key`. A `set` includes a JSON `value`. A `remove` omits it. The empty key array is reserved for setting a complete generated lockfile. Never use that form to rewrite an existing manifest. Keys refer to parsed properties, never executable paths.
- Emit only package-owned manifest edits. Set a missing map before editing its children or set the new map in one operation. Preserve the original contents of unrelated fields. Order by manifest path and then key sequence, with shorter prefixes first. Emit the lock last. Equivalent input produces `changes: []`. A failure has no applicable changes and must include diagnostics.
- Report `affectedImports`, `addedTargets` and `addedExecutables` as empty lists when there are none. Local format 1 introduces no executable installer or new target. Imports that would break a removal go in diagnostics with their use sites.
- On apply, resolve again against current files under the writer lock. Editor integrations must compare the fresh plan with what the user approved. Stop for review if it differs. An external JSON response has no authority to write arbitrary paths. Render package names and documentation as untrusted text.

### Diagnostic conventions

Source diagnostics follow the [compiler span convention](../../../packages/compiler/src/v05/diagnostics.ts). Lines and columns start at one, columns count UTF-16 code units after newline normalization, and end positions are exclusive. Convert offsets to the editor's negotiated encoding at the protocol boundary. Return exit 0 for success, 1 for a failed operation and 2 for invalid invocation. Preserve existing compiler diagnostics inside package source.

| Code | Report and recovery |
| --- | --- |
| `package-manifest-conflict` | List the conflicting manifest paths. Keep one file in this directory. |
| `package-manifest` | Identify the invalid field or repeated key, expected form and owner. |
| `package-member-missing` | Name the member, root searched and declaring edge. Show how to declare it. |
| `package-source-conflict` | Show both origins or duplicate aliases and their paths. Select one origin and one alias within the owner. |
| `package-path` | Report the first invalid segment or owner boundary. Declare a dependency on the exporting owner. |
| `package-cycle` | Show the complete closed dependency path. Extract shared declarations to break it. |
| `package-undeclared` | Identify the importer and missing alias. Suggest a direct dependency only when a matching local origin is known. |
| `package-export-private`, `package-export-kind` | Show the requested key and available public keys of the required kind. |
| `package-service-unbound` | Identify the required host contract and the lack of an explicit application grant. |
| `package-lock-missing`, `package-lock-stale` | Show the first changed edge, if known, and recommend reviewing `jot install --dry-run`. |
| `package-lock-invalid`, `package-lock-format` | Preserve the lock. Identify the invalid entry or the required tool version. |
| `package-edit-conflict` | Preserve concurrent edits and explain how to review and retry. |
