# JOTL IR v0.5

The JOTL intermediate representation is the contract between the compiler and every renderer. `jotl compile file.jot --target ir` writes it; `compileToIR(source)` returns it; `jotl_flutter` reads it at runtime.

The IR is plain JSON. It is **fully resolved**: no JOTL syntax is left inside strings, every value has been parsed and checked, and breakpoints are pixel numbers. Input with any error produces diagnostics and no IR, so a renderer never sees invalid input.

The executable definition is `packages/compiler/src/v05/ir.ts` (types) and `conformance/cases/*.ir.json` (examples). This page explains them.

## Document

```json
{
  "jotl": "0.5",
  "meta": { "title": "Hello" },
  "breakpoints": { "tablet": 640, "desktop": 1024, "wide": 1440 },
  "styles": [{ "ref": "site.css" }],
  "children": [ … nodes … ]
}
```

| Key | Type | Notes |
|---|---|---|
| `jotl` | `"0.5"` | IR version. A renderer rejects versions it does not know. |
| `meta` | object | From `>> meta [ … ]`. Values are strings, numbers or booleans. Omitted when empty. |
| `breakpoints` | object | The resolved breakpoint set (defaults, then `jotl.config.jot`, then the file's `>> config:`; each level replaces the previous, D15). Informational: overrides in nodes already carry pixel thresholds. |
| `styles` | array | From `>> style`. Web-only (D1); the Flutter renderer ignores it. Omitted when empty. |
| `children` | node[] | The body of `>> document:`. |

Keys appear in this order, and key order inside nodes is stable, so IR files diff cleanly.

## Node

```json
{
  "tag": "button",
  "variant": "primary",
  "attrs": { "size": "lg" },
  "responsive": { "size": [{ "min": 1024, "value": "md" }] },
  "on": { "press": { "action": "addToCart", "args": [42] } },
  "data": { "testid": "add" },
  "aria": { "label": "Add tote" },
  "content": ["Add"]
}
```

| Key | Type | Notes |
|---|---|---|
| `tag` | string | A vocabulary tag, or `"bare"` for `> [ … ]:`. Also `"item"`, `"codeblock"` and inline tags (see below). |
| `variant` | string | Always present for tags that have variants; the default is filled in (D27): `heading` `"1"`, `text` `"body"`, `list` `"bullet"`, `grid` `"fixed"`, `card` `"elevated"`, `button` `"secondary"`, `badge` `"neutral"`. `carousel` has no default variant: no `variant` key means free scroll. |
| `attrs` | object | Base (mobile) values of plain attributes, parsed (see Values). Attribute defaults are **not** filled in; the renderer applies them. |
| `responsive` | object | Per attribute, overrides sorted by `min` ascending. `min` is a pixel width; the override applies when the viewport is at least `min` wide, until a larger override applies (mobile-first). |
| `on` | object | Event name (`press`, `submit`, `change`, `input`, `focus`, `blur`) → action. |
| `data` | object | `data.*` attributes without the prefix. Strings, numbers, booleans. |
| `aria` | object | `aria.*` attributes without the prefix. |
| `children` | node[] | Block children. Present for tags whose content model is block or items. |
| `content` | span[] | Inline content. Present for tags whose content model is inline. |

Empty objects and arrays are omitted. A node has `children` or `content`, never both.

### Structural nodes

- **Paragraphs.** Text lines written directly in a block container become `{"tag": "text", "variant": "body", "content": [ … ]}`.
- **Items.** Each `- item` line inside `list`, `links`, `headers` or `entry` becomes `{"tag": "item", "content": [ … ]}`.
- **Code blocks.** A fence becomes `{"tag": "codeblock", "attrs": {"lang": "ts"}, "content": ["code…"]}`. `lang` is omitted when the fence has none; the code is one string with `\n` line breaks and the fence's indentation removed.
- **Bare tags.** `> [ … ]:` becomes `{"tag": "bare", …}`. A bare tag with no attributes and exactly one child is replaced by that child.

## Spans

`content` is a list of spans:

| Span | Example | From |
|---|---|---|
| string | `"Plain text"` | Text, with escapes removed and whitespace collapsed (D19) |
| node | `{"tag": "strong", "content": ["bold"]}` | `**…**` → `strong`, `_…_` → `em`, `` `…` `` → `code`, `/> tag: … </` → that tag, `#'text'[url="…"]` → `link` |
| reference | `{"ref": "user.name", "sigil": "&"}` | `&path` or `$path` |
| action | `{"action": "go", "args": [1]}` | `@go(1)` in text |
| expression | `{"expr": "count + 1"}` | `{count + 1}` |

Inline nodes use the same node shape. Inline tags are `strong`, `em`, `code`, `span`, `link`, `badge`, `time`, `break`, `icon` and `avatar`; the void ones (`break`, `icon`, `avatar`) have no `content`.

**Rendered with data** (RULEBOOK §17, D37), a document has no reference or expression spans: they become strings, adjacent strings are joined, and `~ for` / `~ if` are expanded into ordinary nodes. Action arguments hold the resolved values (any JSON scalar, including `null`). The shape is unchanged, so the IR stays `"jotl": "0.5"`.

**Compiled without data**, references, actions and expressions are carried unresolved (D22), and renderers show their source text.

**Built-in actions** (D38): an action whose name is `navigate`, `back`, `reload`, `open` or `post` is performed by a remote-mode renderer itself (`spec/PROTOCOL.md`); any other name goes to the host's event handler.

## Values

| Attribute kind | IR value | Example source → IR |
|---|---|---|
| string, enum, identifier | string | `dir=row` → `"row"`; `alt="Logo"` → `"Logo"` |
| number, integer | number | `rows=4` → `4` |
| boolean | boolean | `required` → `true`; `wrap=false` → `false` |
| length | number of px | `120px` → `120`; `1.5rem` → `24` (1 rem = 16 px) |
| space (`gap`, `pad`, spacer `size`) | token string or px | `gap=md` → `"md"`; `gap=8px` → `8`. Tokens: `none`, `xs`, `sm`, `md`, `lg`, `xl`, `xxl`; the renderer's theme maps them to lengths. |
| size (icon, avatar) | token string or px | `size=lg` → `"lg"` |
| duration | number of ms | `interval=5s` → `5000` |
| ratio | number | `ratio="16:9"` → `1.777…`; `ratio=1.5` → `1.5` |
| options | string[] | `options="S \| M \| L"` → `["S", "M", "L"]` |
| reference (`bind`, `aria.*`, `class`) | reference object (without data) | `bind=&userName` → `{"ref": "userName", "sigil": "&"}`; rendered with data, any attribute's reference becomes the value, converted to the attribute's kind |
| action (`on.*`) | action object | `@addToCart(42, "tote")` → `{"action": "addToCart", "args": [42, "tote"]}`; `args` is omitted when empty |

### Layout values

**`grid.fixed` `cols` / `rows`** — an array of tracks, repetition expanded:

| Source | Track |
|---|---|
| `fixed 250px` | `{"kind": "fixed", "size": 250}` |
| `fixed 100px->200px` | `{"kind": "fixed", "min": 100, "max": 200}` |
| `flex` / `flex 2` | `{"kind": "flex", "factor": 1}` / `{"kind": "flex", "factor": 2}` |
| `flex 100px->300px` | `{"kind": "flex", "factor": 1, "min": 100, "max": 300}` |
| `auto` / `auto max 200px` | `{"kind": "auto"}` / `{"kind": "auto", "max": 200}` |
| `cols=3` | three `{"kind": "flex", "factor": 1}` |

**`areas`** — rows of cells, `null` for `.`:

```json
"areas": [["nav", "header"], ["nav", "main"], ["nav", "footer"]]
```

When `areas` is given without `cols` or `rows`, the missing tracks are not added to the IR; the renderer uses `flex` columns and `auto` rows (D8f).

**`grid.flow` `cols`**:

| Source | Value |
|---|---|
| `cols=4` | `{"mode": "count", "max": 4}` |
| `cols="4 250px"` | `{"mode": "count", "max": 4, "min": 250}` |
| `cols="fit 250px"` | `{"mode": "fit", "min": 250}` |
| `cols="fit 250px->400px"` | `{"mode": "fit", "min": 250, "max": 400}` |
| `cols="fit 250px max 4"` | `{"mode": "fit", "min": 250, "maxCount": 4}` |

**`grid.flow` `rows`**: `{"mode": "auto"}` or `{"mode": "fixed", "size": 120}`.

**`fill`**: `{"mode": "viewport"}`, `{"mode": "parent"}`, `{"mode": "fixed", "size": 600}`, `{"mode": "range", "min": 200, "max": 400}`, `{"mode": "max", "max": 500}`.

**Placement** (`col`, `row` on `grid.fixed` children): `{"start": 2, "end": 4}`, 1-based and inclusive; `col=3` is `{"start": 3, "end": 3}`. The compiler checks `col` against the largest column count at any breakpoint; at narrower widths the renderer clamps it to the last column (D32).

**`span`**: a number, or `"full"`.

**`pin`** (stack children): a position (`"top-left"` … `"bottom-right"`, `"center"`) or `"fill"`.

## Responsive values

```json
"attrs": { "cols": { "mode": "count", "max": 1 } },
"responsive": {
  "cols": [
    { "min": 640, "value": { "mode": "count", "max": 2 } },
    { "min": 1024, "value": { "mode": "count", "max": 4 } }
  ]
}
```

To resolve an attribute at width `w`: take the last entry in `responsive[key]` whose `min` ≤ `w`; otherwise `attrs[key]`; otherwise the renderer's default. An attribute may appear in `responsive` without a base value in `attrs`.

## Diagnostics

`jotl check --json` and `compileToIR` report diagnostics in this shape:

```json
{
  "code": "unknown-variant",
  "severity": "error",
  "message": "`card` has no variant `raised`.",
  "line": 4,
  "column": 10,
  "endLine": 4,
  "endColumn": 16,
  "hint": "Variants: `elevated`, `bordered`, `flat`.",
  "file": "jotl.config.jot"
}
```

Lines and columns are 1-based; `end*` is exclusive. `hint` is present when there is a concrete fix. `file` is present only when the diagnostic belongs to another file than the one compiled (the project config). Diagnostics are sorted by position. `code` is stable and meant for programs (and models) to act on; `message` and `hint` are for people and may change.

| Code | Meaning |
|---|---|
| `invalid-syntax`, `missing-colon`, `unclosed-*`, `unexpected-closer`, `mismatched-closer`, `unexpected-content` | Syntax |
| `unknown-tag`, `unknown-variant`, `too-many-variants`, `wrong-flavor`, `component-unsupported` | Tags |
| `unknown-attribute`, `duplicate-attribute`, `missing-attribute`, `invalid-value`, `not-responsive`, `unknown-breakpoint` | Attributes |
| `invalid-child`, `item-not-allowed`, `block-in-inline`, `structural-in-text`, `cell-count` | Content models |
| `invalid-areas`, `unknown-area`, `placement-out-of-range` | Grid |
| `unknown-directive`, `unsupported-directive`, `duplicate-directive`, `missing-document`, `invalid-config` | Directives and config |
| `legacy-syntax` | v0.4 syntax, with the v0.5 replacement in the hint (D2) |
| `not-yet-supported`, `not-yet-specified` | Settled but deferred (`place=`, `~`), or TBD in the draft (`video`, `dialog`, …) |

## Versioning

The IR version follows the language version. Adding an optional key or a new tag is a minor change within `0.5`; renderers ignore keys they do not know; an unknown tag renders as a marker in debug builds and as its children or text in release builds (D41). Changing the meaning or shape of an existing key requires a new version.
