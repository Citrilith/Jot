# Source history and recovery

Citrilith/Jot started with the [family overview](../spec/family.md), [final JD 0.1 specification](../spec/jd/0.1/CORE.md) and [recovered branding](../branding/README.md). The original branding archive, symbols and final JD text are preserved. The archive records a design study whose final palette is unconfirmed.

## Source imported for the 0.6 preview

The import uses the tracked JOTL development snapshot `2d2ead2dac05b0f75f5a8f77a3832470dbe324d3`, descended from the [earlier TypeScript project](https://github.com/gmango-ai/JOT-Language). This is a source snapshot. Older development history remains in its original repository. The [MIT license](../LICENSE) and [third-party notices](../THIRD_PARTY.md) accompany the sources.

The import covers the compiler, JotKit runtime and hosts, JotScript, Joss, the JD reader, CLI, editor sources, examples and tests. The family draft and four-file trail example accompany the implementation. The website, application credentials, signed builds and previous release automation are outside this migration. Generated editor bundles and old VSIX files can be rebuilt. npm uses `package-lock.json` for the workspaces.

## Open work

- Validate complete JD tooling, including writing and application validation, against the [core](../spec/jd/0.1/CORE.md). The [reader tests](../packages/compiler/tests/jotdata.test.ts) cover parsing and projection.
- Review the [package proposal](../spec/drafts/packages/README.md), MJD research and Rust/Wasm extension boundaries separately.
- Recover and verify Jot Mono, Jot Mono NF, the final branding decisions and JD/MJD icons.
- Establish the full device and browser test matrix, distribution packages and a separately approved release process. See the [current checks](../.github/workflows/ci.yml).
