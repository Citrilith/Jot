# Editable examples

The browser worker checks a single local Jot file with the same parser, name resolution,
expression checker, form contracts and Rust code generator used for app builds. Only a
successful check can produce a preview program. The program is private to this build.
It is never accepted as a server document, saved app snapshot or external source module.

Jot Play interprets the checked expressions inside WebAssembly. Layout, control identity,
validation, event handles, disabled controls and transactional state changes use the same
Rust JotKit session as compiled apps. The components gallery keeps live state for
style-only edits. The editor compares the declarations, then the VM checks the revision
and document structure before accepting new presentation values. A new revision
invalidates pending events. Changing content or logic, Run and Reset start a fresh
example. A failed check leaves the running example intact. Production builds emit Rust.

The preview is intentionally bounded. It accepts up to 32,768 source characters,
1 MiB per request, 64 nested execution levels, 1,024 items per list, 1,024 rendered
nodes, 65,536 UTF-8 bytes per string and 50,000 evaluation steps per operation.
A separate accounting budget limits copying and expansion. It is an editor tool for
local examples. Do not use it as a server for untrusted programs.

Use an ahead-of-time build for modules, imported components and stores, projects with
custom breakpoints, pattern validation, form collections, external media, links, host
actions and persistence. The website disables remote resources in the demo adapter.
Regular JotKit apps do not carry the interpreter or compiler.

## Checks

Build this crate with `cargo build --release --locked --target wasm32-unknown-unknown`.
From the repository root, set `JOT` to the absolute path of the native Jot executable
and run `bun test jotkit/tests/play.test.ts`. The tests compare frames and saved state
against newly compiled Wasm on every transition, including failures and corrections.
Without `JOT` the tests use the existing builds from `npm run test:jotkit`.
