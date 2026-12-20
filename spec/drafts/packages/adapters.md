# Platforms and outside packages

[Package proposal](README.md) · **Follow-on design** · No adapter syntax has been approved.

## One dependency can have several implementations

A library author exports one typed interface. The app imports that interface and selects a supported target. Jot checks compatibility, chooses an implementation, invokes only the relevant trusted tools and tells the developer why. The app's source should keep the same import when the platform changes.

Keep four choices separate.

| Choice | Examples | Who owns it |
| --- | --- | --- |
| Source | Workspace folder, crate registry, npm registry, JSR | The manifest and trusted project configuration |
| Installer or build tool | Cargo, npm, Bun, Deno | The root project for that ecosystem |
| Execution environment | iOS process, browser, server using Node, Bun or Deno | The build target and host |
| Export contract | Jot component, pure function, host service, custom view | A typed package interface checked by Jot |

Installing a JS package with Bun says nothing about whether it can use the DOM, start an HTTP server or run on iPhone. Likewise, a Rust crate can require OS features unavailable in Wasm. A compiler producing native machine code does not guarantee an OS-native control. No JS engine should enter an iPhone app implicitly.

## How a developer adds one

**Ordinary use.** Prefer a Jot package wrapping one or more implementations. An app author should be able to add a published calendar, import its documented component and select iOS or web without learning its internals. Before accepting an upgrade, show changes to runtime requirements, native code, build scripts, permissions and output size when known.

**Adapter authors.** A separate workflow should let an author bind an existing crate, npm module, JSR module or platform view to a Jot interface. A binding identifies the package and entry, expected interface version, type conversions, supported targets, lifecycle, capability requirements, and diagnostic locations. It uses a project-controlled bridge and explicit toolchain. A raw outside dependency alone does not provide a typed Jot import.

For example, `jot add cargo:time` or `jot add npm:chart.js --target web` could prepare an adapter project. These spellings are examples for discussion. Without a compatible binding, report `package-binding-required` and the missing interface. Never synthesize an unsafe FFI call, automatically trust a declaration file, or quietly insert a WebView. An app can still use a dependency directly in its own host project.

### Implementation rules

1. A **pure value function** declares inputs, result, error types and transfer limits. Code without a verified purity contract cannot back an ordinary JotScript `fn`. I/O belongs behind an explicit service or action. No borrowed pointer or raw JS object can outlive the call.
2. A **service** declares effects, request and response types, cancellation, lifetime and recoverable errors. The app explicitly binds it. The host controls authorization at runtime. A declaration cannot grant camera, microphone, storage or network access.
3. A **custom view** declares props, events, keys, accessibility, ownership and disposal. Keep animation and high-frequency input in the renderer. Deliver meaningful events through current, validated handles. Release resources on removal. A compatible Jot fallback may expose ordinary controls.
4. A build must reject an incompatible contract, unknown ABI, duplicate implementation, missing capability or unsupported target at the import site. Show the requesting package, path through the graph, intended target and available alternatives. A fallback must be declared, type-compatible, and visible in the plan. No automatic downgrade on integrity, signature or policy failure.

## Target selection

Resolve target support using metadata before downloading binaries, invoking a backend, installing JS packages or requiring an SDK. A target-specific check can succeed even if the SDK needed to link is absent. A build must additionally verify the selected toolchains, architecture and host ABI.

1. Determine the entry, requested platform, output, renderer and enabled features. A dependency may narrow this choice. It may never expand the app's permissions.
2. Visit only reachable imports for that entry and target. Check each requested export's exact compatible implementation. A portable implementation is a second choice. A fallback is last and only for a documented absence of platform support. Two equally specific candidates fail with `package-provider-conflict`.
3. Resolve each selected provider's own requirements recursively. Detect cycles, incompatible transitive features and denied grants before starting a tool. A common import of a web-only package still fails on iOS. A runtime `if` cannot make the import disappear. Use an adapter or an explicitly different target entry.
4. Report the selected provider, reason, related sources and required tools in `jot why` and structured metadata. Use a stable order and return no executable plan after any failure. Validate the real linked interfaces before shipping.

| Requested output | Planning rule |
| --- | --- |
| `--target ios`, `ios-sim` | Same iOS interface, separate device and simulator artifacts. The checks do not sign, install or launch an app. |
| `--target android`, `macos`, `linux`, `windows` | Match the actual platform and architecture. Fail if a required view or service has no approved provider. |
| `--target web` | Browser-compatible JS or Wasm. Reject server-only built-ins and unmanaged network imports. Prerender also requires a safe initial rendering path. |
| `--target html`, `auto` | HTML requires a static representation. For auto, select the static or hydrated path before linking its runtime. Avoid shipping JS or Wasm solely for a static import. |
| `--target wasm`, `rust`, `native` | These outputs can serve multiple platforms. Keep the existing host-free model and trace workflows. Require explicit host context if the model imports an otherwise ambiguous platform capability. |
| `--target preview`, `ir` | Keep current interpreter and IR restrictions. An unsupported import should name the supported build path. Remote IR must not request a package, install code or change host capabilities. |

These logical targets describe the desired compatibility check. The current standalone executable and repository compiler have different target lists. The proposal does not add new native build commands by itself.

## Example build plans

Consider an offline puzzle with a model and a custom board. The native and Wasm builds implement the same **session interface**. The pure Rust rules crate is an internal dependency of the model. A Wasm session wrapper and a Rust evaluation function have different signatures and cannot substitute for each other directly.

| Import | iOS | Web |
| --- | --- | --- |
| `game/session` | Native Rust model, linked through the host ABI | Wasm model, opened by a browser-compatible wrapper |
| `game/board` | Registered Swift view | Explicit Jot controls as an accessible fallback |
| `analytics/chart` | Unsupported | DOM chart library via the selected JS installer |

The [planning fixture](examples/targets.json) is a test matrix, separate from the format 1 manifest. Its strings identify test providers and tools. A real build will additionally verify typed contracts and SDKs.

An iOS-only build of the first two imports must not launch npm, Bun, Deno or Node. A web build can use the declared fallback and report reduced functionality. Removing that fallback must produce an error while model-only Wasm continues to work. Adding the chart to the shared entry must fail the iOS check with a path to the offending import.

```text
package-target-unsupported   target ios
  scoreboard → dashboard → analytics/chart
  The chart requires a browser DOM. Available target  web
  Move the import to a web entry or supply an iOS implementation.
  No adapter tools ran.
```

## One owner for each lock

- **Jot** owns the exact Jot graph and public export map. A later lock format will also record target predicates, selected bindings, interface digests and the applicable external lock references. Keep target branches separate so an unrelated missing web artifact never starts a JS install during an iOS build.
- **Cargo** owns crate versions, target dependencies and feature resolution. Pin the Rust toolchain and use the project's [Cargo.lock](https://doc.rust-lang.org/cargo/guide/cargo-toml-vs-cargo-lock.html). Combine adapter requirements in an app-controlled Cargo root when possible. A dependency cannot replace the root's compiler, registry settings or generated JotKit runtime. Reject duplicate native symbols and incompatible ABI or runtime versions before linking.
- **The selected JS tool** owns the JS graph. Associate each JS workspace with one tool and a pinned version. Use its native lock and strict install mode. Do not silently switch tools or translate a lockfile. Ambiguous roots require explicit selection. Use [npm CI](https://docs.npmjs.com/cli/v11/commands/npm-ci/), [Bun's frozen install](https://bun.sh/docs/pm/cli/install) or [Deno's project workflow](https://docs.deno.com/runtime/reference/cli/install/) only through a verified adapter. [JSR](https://jsr.io/docs/using-packages) is a package source. It does not imply a runtime. Deno or JSR support needs independent conformance tests.
- **The host** owns SDK selection, signing, permissions, legal entitlements and platform packaging. A successful resolution never authorizes installation or publication.

For a given target, record the adapter version, tool and version, root-relative manifest and lock locations, contract identity and SHA-256 digests of the relevant manifests and native locks. Never duplicate an outside tool's transitive graph in `jot.lock`. A changed digest invalidates that target's locked build. Other branches remain selectable. Changes to shared Jot dependencies still require a current shared graph.

Prepare outside lock changes in an isolated staging area. Preserve existing unrelated entries and show all proposed changes, including any outside changes that cannot be narrowed by the delegate. A failed or unavailable adapter must preserve the previous locks. If a tool cannot honor the requested frozen, offline or no-execution policy, fail with `package-tool-policy` before invoking it. A delegate's successful exit alone cannot establish reproducibility. A build receipt should record the toolchain, target, inputs, permissions and output digests. Exclude timestamps and machine-specific paths from dependency identities.

## Trust boundary

Package files and registry metadata are data. Reading manifests, opening docs, viewing a diff or exploring completion must not run package code. Disable dependency lifecycle scripts by default and consider transitive scripts as well as direct ones. [Cargo build scripts](https://doc.rust-lang.org/cargo/reference/build-scripts.html), procedural macros, compiler wrappers, JS install hooks and native plugins can execute host code. Inspect project-supplied tool configuration before trusting even a metadata command. Never run a new dependency's build step during a supposedly passive operation.

Only the consuming project or a trusted administrator can approve a specific package origin, content identity, host action and scope. Invalidate approval when reviewed code or requested powers change. An untrusted checkout's own policy cannot approve itself. Surface previously unknown native code, scripts and sensitive runtime services in the add or upgrade plan. CI fails closed on missing approval. Do not assume a disabled install script makes a runtime library safe.

A package manager's `--offline` flag covers resolution and all delegated dependency operations. An invoked compiler or approved build hook may have separate network capabilities. Require an enforced network boundary before claiming a fully isolated build. Redact secrets, isolate caches by trust domain and never pass registry credentials to build hooks or client bundles. Remote server-driven Jot can select only capabilities already present and authorized by the installed host.
