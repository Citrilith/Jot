# Jot

**Build modern applications with a family of focused languages.**

Jot describes application structure, JOSS styles it, and JOTS adds behavior. JotData provides standalone structured data. Rust and WebAssembly integration are planned for applications that need more computational power.

## The language family

| Language | Extension | Purpose | Status |
| --- | --- | --- | --- |
| Jot | `.jot` | Declarative markup | Existing implementation; migration pending |
| JOSS | `.joss` | Jot Style Sheets | Specification recovery pending |
| JOTS | `.jots` | JotScript, standalone or embedded in Jot | Specification recovery pending |
| JD | `.jd` | JotData, general-purpose structured data | 0.1 specification finalized; migration pending |
| MJD | `.mjd` | Compact data serialization | Experimental |

## Getting started

This repository is being consolidated. There is not yet an installable unified Jot SDK or project generator here. The existing TypeScript reference compiler can be explored in the [original JOT-Language repository](https://github.com/gmango-ai/JOT-Language).

### Try the existing markup compiler

Install Git, Node.js and npm, then run:

```sh
git clone https://github.com/gmango-ai/JOT-Language.git
cd JOT-Language
npm install
npm run build
npm run dev
```

These commands are documented by the original repository. They launch its development playground, not the planned unified native framework. Consult its [specification](https://github.com/gmango-ai/JOT-Language/blob/main/spec/RULEBOOK.md) and [examples](https://github.com/gmango-ai/JOT-Language/tree/main/examples) for markup syntax. The commands have not been independently rerun during this migration.

### Try JotData syntax

Create a file named `settings.jd`:

```text
>> settings
  title: My first Jot project
  offline: true
  # window [width: 1280 height: 720]
  > features | Search | Settings
```

JD is standalone and does not require the Jot renderer. This example illustrates finalized JD 0.1 syntax; a reader installation command will be added when the implementation is migrated.

### Editor support

The original repository includes a VS Code extension and language server. To package the existing extension after building the workspaces:

```sh
cd packages/vscode-extension
npm run build
npx vsce package --allow-missing-repository --no-dependencies
```

Install the resulting VSIX using VS Code's Extensions: Install from VSIX command. Zed support was previously started and is pending recovery. No marketplace availability is claimed here.

## Project direction

A modern Jot application can separate markup, style, script and data into dedicated files, or embed JotScript within markup. Native Rust and portable WASM modules are planned extension targets, not additional Jot languages. Exact integration APIs will be documented after their specifications are recovered or approved.

## Repository development

The intended layout separates normative specifications (`spec/`), experiments (`proposals/`), conformance fixtures (`conformance/`), implementations and editor tooling. Each language will be independently versioned. Existing assets will be audited before migration; the original Gmango repository remains unchanged.

## Contributing

Open an issue to discuss a language proposal or report a bug. Do not treat experimental syntax as normative. Contribution policies, CI checks and release instructions will be added as repository governance is established.
