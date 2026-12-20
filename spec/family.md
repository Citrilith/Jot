# The Jot family

Each language has its own version. JotKit combines the languages into an application and supplies compilers, a runtime and host adapters. The [four-file example](../examples/trail) shows which file handles each responsibility.

| Name | Source | Current reference |
| --- | --- | --- |
| Jot | `.jot` | [0.6 preview](EDITION-0.6.md) for local screens and templates, [0.5 rulebook](RULEBOOK.md) for the existing server protocol |
| JotScript (JOTS) | `.jots` or an embedded `script` block | [Functions, state, types and actions](JOTSCRIPT.md) |
| Joss (JOSS, Jot Style Sheet) | `.joss` or an embedded `style` block | [Styles, tokens and component parts](JOTSTYLE.md) |
| JotData (JD) | `.jd` | [Final JD 0.1 core](jd/0.1/CORE.md) and [reader and manifest guide](JOTDATA.md) |
| Minified JotData (MJD) | `.mjd` | Experimental. No stable reader or grammar in this preview. |

JD can be read independently of the UI runtime. `jotkit.jd` uses a self-contained subset of JD for predictable editing and JSON compatibility. General data files support references and imports. The compiler also reads existing `jotkit.json` projects.

[Document IR](IR.md) is independently versioned. Rust and WebAssembly are compilation targets. The [host guide](../jotkit/README.md) explains how compiled logic reaches the platform.

## Design work

The [family draft](drafts/family.md) records proposed behavior alongside the historical audit. The [package draft](drafts/packages/README.md) includes example manifests and acceptance cases. Neither draft changes a finalized spec. Use [the contribution process](../CONTRIBUTING.md) to propose normative changes. The [recovery register](../docs/RECOVERY.md) lists work still to verify.
