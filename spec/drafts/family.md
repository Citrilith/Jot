# Jot Family Specification

**Jot · JotScript · Joss · JotData · JotKit**
Working draft 02 · 18 December 2026 · For design review

The family shares a toolchain. Each language keeps its own version and rules. This edition connects Joss and JotData to a Jot 0.6 project while preserving the JOTL 0.5 audit.

## Contents

- [01 The Jot family](#01-the-jot-family)
- [02 Repository and releases](#02-repository-and-releases)
- [03 Jot markup](#03-jot-markup)
- [04 Local screens and components](#04-local-screens-and-components)
- [05 JotScript values and types](#05-jotscript-values-and-types)
- [06 Functions, actions and control flow](#06-functions-actions-and-control-flow)
- [07 Absence and errors](#07-absence-and-errors)
- [08 JotKit stores and transactions](#08-jotkit-stores-and-transactions)
- [09 Resources and boundaries](#09-resources-and-boundaries)
- [10 Worked example · Edit a profile](#10-worked-example--edit-a-profile)
- [11 Rust, hosts and offline behavior](#11-rust-hosts-and-offline-behavior)
- [12 Document IR and remote screens](#12-document-ir-and-remote-screens)
- [13 Conformance and decisions](#13-conformance-and-decisions)
- [14 Jot vocabulary reference](#14-jot-vocabulary-reference)
- [15 JotScript grammar](#15-jotscript-grammar)
- [16 Jot 0.5 language audit](#16-jot-05-language-audit)
- [17 Joss, the Jot Style Sheet](#17-joss-the-jot-style-sheet)
- [18 JotData and package manifests](#18-jotdata-and-package-manifests)

## 01 The Jot family

**Working draft 02 · 18 December 2026**
Write a view in Jot, its behavior in JotScript and its presentation in Joss. Use JotData for settings and structured content. JotKit connects the pieces to Rust and the device. A simple document can stop at Jot.

### 1.1 The language family

| Part | What the author writes | What an implementation provides |
| --- | --- | --- |
| **Jot** | A tree of elements, references, conditions and event bindings in `.jot` | Parsing, validation, layout semantics and a versioned document representation |
| **JotScript** | Typed values, transformations and actions in `.jots` or a local script block | Type checking, explicit effects, recoverable errors and compilation to a local program |
| **Joss** | Jot Style Sheet rules in local style blocks or `.joss` files | Scoped presentation, theme checks, public parts and width overrides |
| **JotData (JD)** | Structured data in `.jd`, including the default `jotkit.jd` manifest | Parsing, duplicate checks and a reference model. Applications add their own validation |
| **MJD** | Minified JotData | Separate design for compact representation, outside JD 0.1 |
| **JotKit** | Screens, stores, resources, services and application configuration | State lifetimes, event dispatch, scheduling, persistence, platform integration and a renderer |
| **Rust** | Optional domain code and platform services | An implementation language for generated logic and handwritten code with a typed interface |

Start with [the trail log](#171-one-project-four-files) to see a Jot screen, a JotScript module, a Joss stylesheet and a JD manifest together. [Project settings](#182-jotkitjd-and-json-compatibility) also accept JSON.

Jot is the short name used here for the markup family. The existing project uses JOTL, Jot Object Template Language. Existing names such as `jotl` in JSON, the `jotl` command, HTTP headers and `jotl_flutter` remain valid. A name change or a new wire version needs a separate decision.

### 1.2 How to read the draft

- **Baseline** records the pinned JOTL 0.5 behavior. The existing rulebook, decisions, IR and protocol govern their own domains. The protocol still has draft status upstream.
- **Preview** describes the Jot 0.6 toolchain. Its source edition is independent of the final JotData 0.1 core. JotKit's manifest checks are a separate application of JD.
- **Prototype** describes what has run in a separate local experiment. It makes no compatibility promise.
- **Proposal** defines a coherent target for review. In proposed sections **must** states a condition of conformance, **should** admits a documented reason to differ, and **may** marks an option. Unqualified rules describe the proposed default.
- **Open** identifies a decision that still belongs to Jacob. A working choice lets examples and tests agree while the decision is pending.

When a chapter mixes statuses, the narrower label wins. Where a summary of the baseline and the pinned files disagree, follow the pinned files and report the discrepancy. Proposed rules apply only to their declared profile. The numbered clauses are stable references within this edition.

### 1.3 Choose a build profile

| Profile | Input | When values resolve | Result |
| --- | --- | --- | --- |
| Document · baseline | JOTL 0.5 source, no data | Literal content now, unresolved references remain visible to the renderer | JSON IR 0.5 or diagnostics |
| Template · baseline | JOTL 0.5 source and data | On the server or at a chosen build step | Resolved JSON IR 0.5 or diagnostics |
| Local app · proposal | Trusted Jot source, JotScript modules, declared services | At build time for names and types, at runtime for values | Compiled model, local view plan and platform host |
| Script library · proposal | JotScript modules and typed imports | At link time and on calls | A typed module with explicit exports |

The project or build command selects the profile. Source content, a server response or a filename alone must never enable local execution. A local app can also contain a remote document viewer. The viewer has its own action allowlist.

### 1.4 A complete counter

**Prototype.** This file is the smallest useful tour. It includes a negative argument, a positive argument and an action with no arguments.

```jot
>> script [type=jot]:
  state count = 0

  action add(n: Int) { count += n }
  action reset() { count = 0 }
<< script

>> document:
  > heading.1: &count <
  > flex [dir=row gap=sm]:
    > button [on.press=@add(-1)]: −1 <
    > button.primary [on.press=@add(1)]: +1 <
    > button [on.press=@add(5)]: +5 <
  <
  > button.ghost [on.press=@reset]: Reset <
<< document
```

At launch the heading reads 0. Pressing +5, −1 and Reset yields 5, 4 and 0. The markup binds to `count`. The script owns that value. The host converts a press into a typed call, then displays the next committed value. There is no network request.

**Proposal.** Read `state` as a writable cell, `derive` as a computed value, `fn` as a pure transformation, `action` as an operation allowed to have effects and `resource` as a shared asynchronous read. A record describes data. An action or a function describes behavior. Neither declares a class.

### 1.5 Evidence from the first draft

The following observations describe the initial 15 December experiments. Chapters 17 and 18 cover the newer language work. The 0.5 reference point is JOTL commit `230876eccf68c5135417b979b06173fdba4f9dc3`. The family draft number, language editions, software package versions and JSON contract are separate.

| Capability | Evidence | Limit |
| --- | --- | --- |
| Document and template compilation | 55 expected IR files and 35 expected diagnostic files matched the 0.5 compiler | No local script accepted through this entry point |
| Counter and Make ten | A scratch compiler emits Rust, a native macOS trace runner and a browser Wasm module | Small typed syntax, fixed grid and a handwritten board |
| Mobile code generation | Rust produced iOS and Android object files | No linked or installed mobile application |
| Local data, errors and boundaries | Specification examples and behavioral test vectors | No production compiler or runtime for these features |
| Existing Flutter path | Existing package and reference mapping | The new Rust model has no tested Flutter bridge |

The portable goal covers Android, iOS, macOS, Windows, Linux and browsers. Native compilation says where the logic runs. Native controls say what draws a button and supplies its behavior. The two decisions are independent.

## 02 Repository and releases

**Proposal · Recommended for the first release.** Extend the existing JOTL repository as one monorepo with separately versioned languages and tools. Keep individual packages usable on their own. A user installing the document compiler should need neither the app runtime nor a Rust toolchain.

### 2.1 Where the code belongs

The checkout already has an npm workspace under `packages/*`, Flutter under `flutter/`, and shared specifications and fixtures. The proposed tree keeps those paths. A root Cargo workspace can name Rust members explicitly. Each ecosystem keeps its own dependency resolver and lockfile policy.

```text
JOTL/
  spec/                       existing JOTL contracts
    family/                   family overview, editions and decisions
    jotscript/                grammar, types, effects and errors
    joss/                     presentation rules and theme checks
    jotdata/                  data grammar, values and links
    jotkit/                   app profile, lifecycle and host contracts
  conformance/
    cases/                    existing 0.5 fixtures, unchanged
    jotscript/                type checks and value tests
    jotkit/                   bindings, event traces and host parity
  packages/
    compiler/                 existing Jot parser, validator and IR
    lsp/                      shared diagnostics and editor services
    server/                   existing remote template server
    ...                       existing integrations stay in place
  crates/
    jotscript/                script checker and typed program
    jotscript-rust/           Rust generation
    jotkit-core/              scheduler, stores and view updates
    jotkit-cli/               composes the compilers and target builds
  hosts/                      adapters, added as each is proven
  flutter/jotl_flutter/       existing Flutter consumer
  examples/                   small, redistributable demonstrations
```

This is a placement proposal. No move, repository rename, registry reservation, source transfer or release is implied. Tide, Crosswind and unrelated applications keep their own repositories, data and release schedules. Use a tiny independent fixture to exercise the same behavior in CI.

### 2.2 Dependency rules

1. Jot owns its syntax, element vocabulary, template semantics and document IR. It must build and run without JotKit or JotScript. A document event is a name and values.
2. JotScript owns its grammar, types, functions, effect checking, errors and typed callable interfaces. A standalone module needs no GUI dependency. Framework declarations use the same parser with a declared JotKit context.
3. Joss owns presentation properties, style names, responsive rules and token policy. A shared sheet cannot invoke actions.
4. JotData owns the core data format and reference rules. JotKit owns project validation. A general JD reader needs no UI runtime.
5. JotKit's build tool combines the required front ends. It owns script extraction, the mapping from Jot bindings to script symbols and the selection of a host. It must reject a mismatch before packaging. The runtime consumes linked artifacts and must not require a compiler on the device.
6. Hosts depend on the runtime contract. The core has no unconditional dependency on a particular GUI library, OS SDK, HTTP client or persistence provider. Applications inject services explicitly.
7. Keep one definition of each contract and generate bindings or fixtures for other languages. A parser's private syntax tree cannot become a cross-package API accidentally. Publish a versioned build interface for structured, source-mapped markup before stabilizing the local linker.

### 2.3 How a change travels

Suppose an action gains a tuple argument. A single review can update the script signature, local binding serializer, host decoder and shared test. If the change affects only the local program, retain 0.5 JSON and leave remote controls restricted to their existing argument forms. Changing the remote shape requires its own proposal, negotiation tests and a compatibility path.

| Change | Minimum checks | Release unit |
| --- | --- | --- |
| New document syntax | Positive and negative fixtures, IR diff, Flutter and server consumer checks | Affected Jot packages |
| Script inference or code generation | Compile-pass and compile-fail cases, Rust and Wasm value parity | JotScript toolchain |
| Stylesheet grammar or a new token | Compare inline rules with extracted sheets, check responsive overrides and reject executable properties | Joss and the affected front ends |
| JD grammar or projection | Key, type, reference and round-trip checks. Verify both supported manifest formats | JotData reader and its consuming tools |
| Scheduling or store behavior | Deterministic traces, teardown and stale-result tests, one host integration | JotKit |
| Shared contract | All producers and consumers, previous supported versions, explicit change note | A coordinated set of the affected packages |

### 2.4 Distribution and compatibility

Version Jot, JotScript, Joss, JotData and JotKit independently. Keep a tested combination in each JotKit release manifest. It records exact compiler builds, accepted source editions, supported IR versions, local artifact version, service interface hashes, host capabilities and the Rust toolchain used. The package proposal uses `jotkit.jd` by default, retains `jotkit.json` compatibility and records the resolved graph in `jot.lock`. Reproducing local inputs also requires the source revision. One supported install command should resolve that set for application authors.

Compatible fixes can ship alone. Breaking public changes require an edition or major-version decision for the affected surface, migration notes and an incompatibility diagnostic. Additive syntax must be gated by declared compiler capability. A document consumer negotiates the wire version even when bundled with a newer kit. A local host rejects a mismatched artifact before calling it.

Use path-based CI for isolated edits and run the union of dependent checks for shared files. Run the full compatibility matrix before publishing a supported combination. Keep examples pinned to a known combination. Require a failing fixture before accepting a cross-layer bug fix.

### 2.5 When to split

Separate repositories become worthwhile if ownership or access must differ, an independent community needs its own governance, or measured checkout and CI costs remain high after filtering. A candidate for extraction should already have a stable versioned interface, standalone builds, published fixtures and an automated consumer compatibility check. Independent release timing alone is already supported here.

## 03 Jot markup

**Baseline · JOTL 0.5.** This chapter is a guide to the existing language. The bundled `reference/RULEBOOK.md` specifies the full grammar and layout behavior. Chapter 14 lists its vocabulary. Chapters 4 and 9 describe opt-in local extensions.

### 3.1 Structure at a glance

A `.jot` file is UTF-8. Normalize CRLF and CR to LF and ignore an initial byte-order mark. At the top level allow directives, blank lines and comments. Each file has exactly one `document` and at most one `config`. Repeated `meta` keys use the last value. A `style` reference or brace body carries web styling. The host supplies the theme. For presentation in 0.6, see [Joss](#17-joss-the-jot-style-sheet).

```jot
>> meta [title="Library"]
>> document:
  > main [gap=md]:
    > heading.1: Reading list <
    > grid.flow [cols=1 cols^tablet=2 gap=sm]:
      > card:
        > text: **Islands** /> badge.success: Available </ <
        > button.primary [on.press=@reserve(42)]: Reserve <
      <
    < grid.flow
  < main
<< document
```

| Spelling | Rule |
| --- | --- |
| `>> document:` … `<< document` | A body directive may close with `<<` alone. Attribute-only directives have no closer. |
| `> card:` … `<` | A block takes a colon and closes anonymously or by a matching name. A one-line block ends with whitespace and `<`. |
| `> [pad=sm]:` … `<` | A neutral wrapper. A single child replaces an attribute-free bare wrapper. |
| `!> image [src="cover.png" alt="Cover"]` | A void element stands on its own line without a body. |
| `/> badge.success: Available </` | An inline element ends on the same line. |
| `- Item` | An item belongs to `list`, `links`, `headers` or `entry`. |
| `~ for`, `~ if`, `~<` | A template block closes inside its containing element. |

A line's initial indentation is conventional. Openers, closers, items and fences are line-oriented. Block containers accept paragraphs, other blocks, voids and code fences. Inline containers accept text and inline runs. Item containers accept item lines. A void has no content. Check the form, content model and parent rules separately.

### 3.2 Text, attributes and identity

Text lines join with spaces and whitespace collapses. `**strong**`, `_emphasis_`, backtick code and `#'Docs'[url="/docs"]` are inline forms. Triple-backtick fences preserve their contents. A backslash escapes ASCII punctuation. A leading `%` starts a comment in comment positions including the start of a line and inside attribute lists outside strings. `50% off` is ordinary text. Block comments use `%{` and `%}` and do not nest.

An element takes at most one variant after a dot. Use `button.primary [size=lg]`. Each attribute is a whitespace-separated key, `key=value` or `key^breakpoint=value`. A bare key means true. Quote strings containing spaces or punctuation. Unquoted identifiers denote string tokens. Repeating an attribute name at the same threshold is an error. Duplicate sibling identity values are a separate issue. Attribute kinds control accepted lengths, numbers, enums, durations and other values.

`id` identifies a node in a document. `key` gives sibling identity. `class` concerns web targets. `data.*` carries scalar metadata, `aria.*` carries supported accessibility values and `on.*` names event bindings. All elements accept `on.press`. Forms support `on.submit` and fields support `on.input`, `on.change`, `on.focus` and `on.blur`. Acceptance by the compiler does not guarantee that every host implements the same gesture. In the audited Flutter path a disabled button suppresses activation, while a generic press wrapper on a disabled field can still dispatch. See the language audit in chapter 16.

### 3.3 Layout and responsive values

Use logical viewport width. Start with the base attribute or renderer default, then apply the last override whose minimum is at most the current width. Named defaults are `tablet` 640, `desktop` 1024 and `wide` 1440 pixels. A numeric threshold such as `cols^768px=2` is also valid. A declared breakpoint set replaces its parent set. File configuration takes precedence over project configuration, which takes precedence over defaults.

Do not override identity, action, binding, metadata or accessibility keys by breakpoint. Check each attribute's eligibility. A layout may change while the same input keeps its identity.

| Mechanism | Observable behavior |
| --- | --- |
| Flow and flex | Containers stack vertically by default. Flex supports a row or column, gaps, alignment, wrapping and weighted growth. |
| Stack | Later children draw over earlier children. Unpinned children determine size. `pin=fill` fills that size. |
| Fixed grid | `cols=3` means three flexible tracks. A track may be fixed, flexible or content-sized. `..N` repeats a track. Named areas are rectangular. Placement starts at 1 and includes both endpoints. |
| Flow grid | Preserve source order, wrap, honor the requested minimum width and maximum count. An integer count uses a theme minimum of 160 px by default. |
| Carousel | Free scrolling, snap, slideshow and paged scrolling have distinct behavior. |

The rulebook defines track ranges, row sizing, overflow, clamping and parent-specific placement. Matching a layout requires those rules even on a host whose native grid uses different defaults.

### 3.4 Values and templates

`&products.0.name` reads from the data root. `$product.name` reads a loop variable. Paths traverse own fields and zero-based indices. `.length` reads list size or, in the current compiler, UTF-16 code units of text. A sigil embedded in a word is ordinary text. Rendered strings cannot become markup, actions or further references. A missing path is an error. A present null gives empty text or omits an attribute. A collection in a text position is invalid.

```jot
>> document:
  ~ if (&products.length > 0):
    ~ for (&products as $product, $i):
      > button [on.press=@post("/cart/add", $product.id, $i)]: Add $product.name <
    ~<
  ~ else:
    > text: Nothing in stock. <
  ~<
<< document
```

A loop preserves list order. Its optional index starts at zero. Null iterates zero times. Inner variables cannot shadow outer loop variables. Conditions select the first true arm. The template checker validates structure in every arm, even one skipped by the supplied data.

The template expression language supports literals, references, parentheses, negation, strict comparisons, short-circuit `&&` and `||`, and a conditional `? :`. In a template false, null, zero, empty text and an empty list are falsy. Logical operators return the deciding operand. Calls and arithmetic belong in the data loader. JotScript has its own expression rules.

### 3.5 Compilation outcomes

- **Without data** references and expression spans survive as unresolved IR. A view may show their source. Control flow requires data and triggers `needs-data`. A field's `bind` stays a reference.
- **With data** `compileTemplate(source).render(data)` expands control flow, resolves references and validates results. `bind` is unsupported in this profile. Use `value` for initial values and send a named form on submit.
- **On error** return diagnostics and no IR. The 0.5 entry point rejects `script`, `import`, `export`, `component` and `props` directives. Preserve that behavior. Older 0.4 syntax and the legacy web path are separate compatibility concerns.

The first button in the template above produces the arguments `["/cart/add","tote",0]` for product ID `"tote"`. The ID remains text and the index remains a number. The server sends the resulting data to the client.

## 04 Local screens and components

**Proposal · Local app profile.** Local views reuse Jot's element and layout rules. A build step links references to typed values and events to actions. The resulting view may change when local state changes. Loading a document over HTTP must never trigger this build step.

### 4.1 Source and imports

A local `.jot` file contains the normal document and at most one `>> script [type=jot]:` block before it. Close the script with `<< script` on its own line. Extract only a top-level directive, outside comments, strings and fences. Preserve original source offsets. The body uses the same lexical rules as a `.jots` module. A script-free file can be a static local view.

The file exports one view through its document. A local view import gives it an UpperCamelCase tag name. Its internal bindings stay private. A named module import exposes only explicit script exports. A project entry mounts a view as a screen, which owns a navigation identity. Other views mount as components. Recursive view imports are outside this draft.

### 4.2 A typed event from a child

The child `Stepper.jot` takes a read-only input and declares one event. Referencing an event as an action emits a typed payload to the parent.

```jot
>> script [type=jot]:
  prop label: String
  event change(amount: Int)
<< script

>> document:
  > button [on.press=@change(1)]: &label <
<< document
```

The parent `Score.jot` owns the number. It supplies the label and chooses how the event changes state.

```jot
>> script [type=jot]:
  import Stepper from "./Stepper.jot"
  state score = 0
  derive doubled = score * 2
  action add(amount: Int) { score += amount }
<< script

>> document:
  > heading.1: Score &score <
  > text: Double &doubled <
  > Stepper [label="Add one" on.change=@add($event.amount)]: <
<< document
```

The first press emits `{ amount: 1 }`. The parent adds one and publishes a single revision containing score 1 and double 2. The child cannot assign to the parent's cells. A component invocation is an empty block in this edition. Slots and arbitrary child content are deferred.

Require each declared prop unless it has a pure default. Unknown props, missing required props, mismatched event fields and duplicate bindings are build errors. An unsubscribed child event has no effect. A component may accept placement and identity attributes. These belong to its mount, never to the prop record.

### 4.3 Name resolution in a view

| Form | Local meaning |
| --- | --- |
| `&name.path` | Read a prop, state, derive, constant or accessible store member from the linked scope. |
| `$item`, `$i` | Read lexically scoped loop data. |
| `$event.value` | Read a field in the current event payload inside an event binding. |
| `$error.message` | Read a member of a typed catch variable named `error` in that arm. |
| `@save`, `@select($item.id)` | Call a linked action or emit a declared component event. A qualified action such as `@score.add(1)` must also link and satisfy the event contract. |
| `{&score > 0}` | Evaluate a restricted Jot expression. Complex processing belongs in a derive or function. |

Jot paths use the existing dot syntax. Local references must resolve statically. Local conditions require `Bool`. Logical operands must be boolean. A nullable path must be narrowed by a guard or projected in script before member access. Only scalar values or null can occupy text. Null still means empty text or an omitted optional attribute. The linker rejects missing required attributes and incompatible values. Dynamic values must pass the same attribute validation before publication.

`$event` is reserved inside local event arguments. Expressions in markup cannot call arbitrary functions, run a script, mutate state or start a request directly. Reading a resource subscribes the enclosing boundary. Local inline action references in text are inert unless an explicit event attribute supplies an activation point.

### 4.4 Events and input

Check every binding's name, argument count, types and return contract. Resolve local actions, declared output events and explicitly enabled host operations at build time. Reserve `@retry` in boundary fallbacks. No string lookup may invoke arbitrary Rust methods. Reject ambiguous names. An event entry must complete with `Unit`, including after awaiting its work. Handle a fallible action in a wrapper before wiring it to markup.

Capture explicit arguments from the displayed item and revision. Resolve payload fields from the new native event. Verify the mount and identity are still live at delivery. Discard events for disposed or replaced items. Never reinterpret a captured index against a reordered list. A deliberate repeat tap on a live button is a separate action.

| Event | Payload in the local profile |
| --- | --- |
| `press`, `focus`, `blur` | Empty record unless a component declares fields |
| `input`, `change` | `value`, a Bool for a checkbox and a String for text or a selected value, or null when a choice clears |
| `submit` | `form`, a snapshot of enabled, named fields with checked types |
| Declared component event | Named parameters form an immutable record |

A field may use `bind=&draft` for a writable state cell owned by that view. Treat the binding as a compiler-generated local input action. Check the field type against the cell. Reject simultaneous `value` and `bind`, a read-only target or a store path. Apply a committed input to the cell before its input handler in the same batch. Preserve text composition and selection. Host formatting changes must not echo as new user input.

A local submit button inside a form triggers one submit after validation. An enabled submit control requires an owning form. A link follows one destination and cannot also bind a competing press action. Reject an additional press binding on that submit button. Prevent duplicate dispatch from keyboard and pointer activation of the same gesture. Disabled controls and their activation wrappers cannot dispatch or submit. Read-only controls cannot alter their value. A host must supply equivalent keyboard and accessibility activation.

### 4.5 Identity over time

Identify nodes by parent mount, declaration site, kind and stable key when present. A dynamic loop with state, focus, events or child resources must supply a unique stable key on each repeated root. Allow a fixed-size, fixed-order loop to use its position. Keys compare by value within their sibling set. The portable key type is a nonempty String. An author starting with an integer can project a stable String in script. Compare final key values after any supported conversion. A duplicate key must fail the new render before applying changes. The same key can occur under another parent. Reject duplicate live document IDs independently.

Reordering the same keys preserves state, selection and focus. Removing a key ends its component lifetime. Changing kind creates a new mount. Conditional branches have distinct identities. Hiding content for a refresh must not accidentally give one user's input state to another. Dispose subscriptions before reusing a mount identifier.

### 4.6 Fields and form snapshots

Treat `value` as an initializer and `bind` as a live value. Resolve an initializer at the mount width. Resizing may reflow fields and change their labels but cannot erase a dirty draft. The local profile rejects breakpoint-specific initial values to avoid a device-dependent form default. Programmatic changes to a bound cell must update the same editor without synthesizing an input event.

| Field | Bound value | Submission |
| --- | --- | --- |
| Text, email, password, search, telephone, URL, textarea | `String` | Exact committed text |
| Number | `String` while editing | Validate the decimal text and submit the text. Parse explicitly to obtain a domain number. |
| Date | `String` | Empty if optional or a valid calendar date written `YYYY-MM-DD` |
| Checkbox | `Bool` | True or false, including an unchecked value |
| Select or radio | `String?` | The chosen value or null if optional |

A form must build a fresh, immutable snapshot from its current mounted controls at submission. Omit unnamed, disabled and removed controls. Include enabled read-only controls. Require unique active names per form. Independent forms can use the same name. Nested forms are invalid. Do not infer validity from input styling or a keyboard choice.

A required text field must be nonempty. A required checkbox must be checked. A required choice must have an allowed value. Enforce ordered inclusive numeric limits and a positive step from the declared minimum or zero using decimal arithmetic. Validate date ranges as dates. Report the first failing control in document order, keep the draft, expose its error to assistive technology and suppress submit. Check input again at a service boundary. Until a portable pattern dialect is selected, the local build must reject an unsupported `pattern` explicitly. Do not silently skip a constraint.

### 4.7 Interaction and accessibility

Prefer a button for an action and a link for a destination. A nonstandard pressable must expose an accessible name, a supported role, focus and keyboard activation. Reject unsupported combinations for the chosen host. A presentational inline span cannot own a local press action. An icon-only button needs an explicit accessible label. Require image alternatives or an explicit empty alternative for decoration. Hidden semantic subtrees must not retain focusable controls. Preserve focus order across responsive rearrangements and announce material changes once.

Advertising support for a role means exposing that role to the actual platform accessibility tree. A role string in a data structure alone is insufficient. Report an unavailable required capability at build or mount time. These are local profile requirements. The existing Flutter behavior is recorded in chapter 16.

## 05 JotScript values and types

**Proposal · Language core.** Give the type checker enough information at the edges of a program to infer ordinary local code. Favor records, functions and composition. A small script should require no classes, inheritance, object prototypes, lifetime annotations or explicit memory management.

### 5.1 A module in one screenful

```jots
export type Player = {
  name: String,
  hp: Int,
  active: Bool,
  nickname?: String
}

export fn damage(player: Player, amount: Int) -> Player {
  let hp = if amount <= 0 { player.hp }
           else if amount >= player.hp { 0 }
           else { player.hp - amount }
  { ...player, hp }
}

export fn summary(players: Player[]) -> (Int, Int) {
  let active = players.filter(p => p.active)
  let total = active
    .map(p => p.hp)
    .reduce((sum, hp) => sum + hp, 0)
  (active.length, total)
}

export fn label(player: Player) -> String {
  player.nickname ?? player.name
}
```

Given two active players with 6 and 4 HP and one inactive player with 8 HP, `summary(players)` yields `(2, 10)`. The original list stays unchanged. `let (count, total) = summary(players)` binds the two values. A caller that needs only the total can write `let (_, total) = summary(players)`.

### 5.2 Source and scope

JotScript module files use `.jots`. The `>> script [type=jot]:` block in a Jot file uses the same source language. Modules are UTF-8. Apply the same newline and initial byte-order normalization as Jot. Identifiers are case-sensitive ASCII letters or underscore followed by letters, digits or underscores. A lone underscore discards a destructured value. The literals `true`, `false` and `null` and grammar keywords cannot be declared as names. A percent sign begins a line comment outside a string in a comment position. The 0.6 preview also supports `%{ … }%` block comments and `%%` documentation lines. Use `rem` for integer remainder. Strings use double quotes with JSON escapes and must decode to valid Unicode scalar values.

Declarations have lexical scope. Duplicate bindings in the same scope are errors. Disallow shadowing visible cells, props, store imports or action names. A narrower scope can rename ordinary temporary values, with a shadowing warning. A binding is available after its initializer. Module signatures are available throughout the module. Cyclic value initialization is an error.

Import named symbols with `import { Player, damage } from "./players.jots"`. Resolve relative paths inside the declared package, including the extension. A bare alias such as `"app/api"` must appear in a build manifest. No network lookup is performed during resolution. For this edition module imports form a directed acyclic graph. Only `export` exposes a declaration across modules. A final expression returns a value inside a body. It never exports a variable from a file.

### 5.3 Fundamental types

| Type | Proposed semantics |
| --- | --- |
| `Unit` | The single value `()`. A completed action can return it implicitly. |
| `Bool` | Exactly `true` or `false`. Conditions take this type. |
| `Int` | Signed 32-bit two's-complement, matching the prototype. Addition, subtraction, multiplication and negation wrap identically on all targets and build modes. Out-of-range literal values fail at build time. |
| `Float` | IEEE binary64. Require an explicit conversion between an existing integer value and a float. Float division follows IEEE behavior. Reject non-finite numbers at a JSON boundary. |
| `String` | Immutable Unicode text. Equality compares scalar sequences without normalization. `length` counts Unicode scalars. A text editor's cursor follows the host's grapheme rules. |
| `T?` | Absence or a value of T. `null` denotes absence. The typed representation is `Option<T>`. |
| `T[]` | The same as `List<T>`. Ordered and immutable, with a zero-based `get(i) -> T?` and an `Int` length. |
| `(A, B)` | Positional product of two or more fixed types. `(x)` is grouping. `()` is Unit. |
| `Result<T, E>` | Exactly `Ok(T)` or `Err(E)`, described in chapter 7. |

Decimal integer literals default to `Int`. A decimal point with digits on both sides forms a float. Integer division uses `div(a, b)`, truncates toward zero and returns `Result<Int, ArithmeticError>` for zero or overflow. `rem(a, b)` uses the same failure conditions and the dividend's sign. Provide checked arithmetic for callers that cannot accept wraparound. Do not silently turn an integer into text, a string into a number or a nullable value into a boolean.

### 5.4 Records, tuples and variants

A type alias names a shape. A closed record is assignable when its fields, optionality and value types agree, independent of declaration order. Typing a literal against a known shape catches extra fields and missing required fields. A field marked `nickname?: String` can be omitted. Its read type is `String?`. Omission and null are equivalent after construction. Use a tagged value when an external API distinguishes omitted, cleared and set.

Record literals support field shorthand and one leading spread. `{ ...player, hp: 4 }` makes a new value, replacing only the named field. Duplicate explicit fields fail. Shared storage is an implementation choice. No subsequent assignment can change an earlier value. Tuples support destructuring, `pair.0` and `pair.1` with a constant in-range index. Prefer named records when callers depend on what each field means.

```jots
export enum Move {
  Pick(Int),
  Undo,
  Restart
}

export fn describe(move: Move) -> String {
  match move {
    Move.Pick(i) => "Pick",
    Move.Undo => "Undo",
    Move.Restart => "Restart"
  }
}
```

Enums have nominal identity and closed variants. An unqualified variant is allowed only for the built-in `Ok`, `Err` and option patterns. An explicit union such as `LoadError | SaveError` allows distinct, distinguishable alternatives. Flatten nested unions and remove duplicates. No runtime test may depend on erased generic arguments or overlapping record shapes. Use an enum for ambiguous payloads.

### 5.5 Inference and generic code

Type-check before code generation. Infer local variables from their initializer and callback parameters from the expected callable. An empty list, standalone null, unresolved error type or conflicting branch types needs context or an annotation. Do not introduce an implicit dynamic top type. A public function or action declares its parameter and return types. Private actions without a result annotation return `Unit`. Private functions may infer a single unambiguous result. Recursive functions require a result annotation.

`fn first<T>(xs: T[]) -> T? { xs.get(0) }` declares a generic function. Infer arguments from inputs and the expected result. Type parameters are invariant for this draft. The built-in `toString(n: Int) -> String` uses signed decimal notation without grouping. A function type `(A, B) -> C` denotes a pure callable. A tuple argument uses `((A, B)) -> C`. An unresolved type argument is a diagnostic. No implicit user-defined conversions, trait constraints or function overload sets are required.

Equality is structural for comparable records, lists, tuples and variants, and type-strict for scalar values. Named enums must have the same type. Closures, tasks, stores and service handles do not support equality. A nullable value can be compared to null. A guard narrows a stable local within its dominated branch. Snapshot a mutable cell in a `let` before narrowing across an effect or suspension.

## 06 Functions, actions and control flow

**Proposal · Language core and JotKit effects.** The choice between `fn` and `action` answers a practical question. Can this code observe or change something outside its inputs?

### 6.1 What each declaration can do

| Declaration | Read | Write or perform effects | Promise to the caller |
| --- | --- | --- | --- |
| `let` | Expressions allowed in its enclosing context | No reassignment | A stable value for its scope |
| `fn` | Arguments, immutable captures, constants and pure functions | None | Equal inputs give the same result |
| `state` | A pure initializer, props and earlier initialized local values | Writable by its owner through actions | One stored value per owner instance |
| `derive` | Tracked state, props, other derives, resource values and declared read-only service snapshots | None | A read-only value for the current revision |
| `resource` | A tracked input key and a declared asynchronous read | The runtime owns scheduling and cache updates | Shared, fallible data for a key |
| `action` | Its arguments, owned state and visible snapshots | Owned state, other actions and declared effects | Explicit entry point for change |

A pure function cannot read a store, clock, randomness, mutable state or a service with hidden state. Pass the needed value as an argument. A read-only service snapshot is still an observable dependency. A derive may read it if the service publishes a revision. A derive cannot call an action or start I/O. A pure function may return a recoverable error.

### 6.2 Statements and results

A body contains declarations, assignments, calls, control flow and an optional final expression. Ordinary local bindings use `let`. `=`, `+=` and `-=` are statements on owned cells. They evaluate operands once from left to right. Destructuring assignment evaluates the right side before publishing any writes. `(left, right) = (right, left)` swaps two distinct writable cells in a single batch. A repeated target is an error.

An expression at the end of a body supplies its result. An early `return expression` exits the nearest function, action or closure. Bare `return` supplies Unit. The closing brace of an empty block or the end of a statement-only body also supplies Unit. A trailing semicolon explicitly discards an ordinary expression's value. It cannot discard a `Result` or an unawaited operation.

A line break ends a complete statement unless the next token continues a chain with `.` or `?.`, is a following `else`, or completes an open expression. Continue after an operator, comma or opening delimiter. A newline directly after `return` ends a bare return. Use parentheses to make a multiline return explicit. A semicolon separates two statements on the same line. An expression used as an intermediate statement must yield Unit or be explicitly discarded.

### 6.3 Branches, patterns and closures

`if condition { a } else { b }` is an expression. Only the chosen arm runs. A missing else is allowed when the expression has type Unit. A `match` selects the first matching pattern in source order and must cover every case. A pattern may bind a name, ignore with `_`, destructure a tuple or variant, or match a literal. An arm that returns early imposes no value requirement on the remaining arms. Unreachable arms merit a warning.

Closures use `item => item.hp` or `(total, item) => total + item.hp`. A braced closure body may have local declarations and a tail expression. Parenthesize a record as a closure's single expression. A closure passed to a pure collection operation captures immutable snapshots only. A `return` in a callback returns from that callback. Stateful callbacks are outside this edition. Iteration uses the collection operations below and Jot's view loops.

### 6.4 Calls and chaining

Evaluate the receiver first and then arguments in source order, once each. First resolve declared members on a module, store, service or built-in type. If none exists, `player.damage(10)` can call the visible pure function `damage(player, 10)`. Require exactly one applicable function. A present non-callable field cannot fall through to this syntax. Free actions do not gain method syntax by accident. Use an explicit store receiver for a store action.

| Call on `List<T>` | Result | Rule |
| --- | --- | --- |
| `map(f)` | `List<U>` | Apply `(T) -> U` to each item. Preserve order and length. |
| `filter(test)` | `List<T>` | Keep values passing `(T) -> Bool` in original order. |
| `reduce(f, initial)` | `A` | Left fold using `(A, T) -> A`. An empty list returns the required initial value. |
| `tryMap(f)` | `Result<List<U>, E>` | Apply a fallible function in order. Stop at the first error. |
| `tryReduce(f, initial)` | `Result<A, E>` | Fold until the first error or the end. |
| `get(i)` | `T?` | Negative or past-end indices return null. |

Ordinary `map(parseInt)` on text yields one result per item if `parseInt` is fallible. Use `tryMap(parseInt)` to fail the batch on a bad value. This distinction lets an import screen collect every validation error and a transaction reject at its first invalid row.

### 6.5 Expression precedence

From tightest to loosest, operators within a row associate left unless indicated. Put parentheses around mixed expressions when the grouping matters.

| Level | Syntax | Rule |
| --- | --- | --- |
| 1 | `.`, `?.`, `()` | Member, optional access, call |
| 2 | `!`, unary `-`, `await`, `try` | Prefix, group from the right |
| 3 | `*`, `/` | Numeric multiplication, Float division |
| 4 | `+`, `-` | Same-type arithmetic or two Strings with `+` |
| 5 | `<`, `<=`, `>`, `>=`, `==`, `!=` | One comparison only. Ordering applies to like numeric types or scalar-wise String order. |
| 6 | `&&` | Short-circuit boolean and |
| 7 | `\|\|` | Short-circuit boolean or |
| 8 | `??` | Lazy fallback on null, right associative |
| 9 | `catch` | Lazy fallback or named recovery, right associative |

The pipe in a union is a type operator. `!` negates a boolean. The optional error-type shorthand remains open. `await api.read() catch err { return Err(err) }` catches the completed result. `try await api.read()` awaits first and then propagates failure.

### 6.6 Asynchronous actions

A declaration such as `async action save() -> Result<Unit, SaveError>` gives the completion type after awaiting. A call to an async action produces an operation which must be awaited exactly once, or be dispatched by a typed event adapter that observes completion. Synchronous actions cannot await. Resource loaders supply their own asynchronous context. This draft has no detached background tasks.

Arguments are captured before suspension. An action executes in order until it returns or awaits. Each await ends a batch. On resumption, validate the owner and operation generation before publishing changes. Previously captured values remain snapshots. Re-read current state if a decision depends on newer changes. Cancellation ends the obsolete continuation through the scheduler. It cannot turn into an application error or an implicit success.

## 07 Absence and errors

**Proposal · One recoverable error model.** A person writing the normal path can finish with a value. A person calling fallible code can see the error type and must decide what to do with it.

### 7.1 Pick the result that describes the operation

| Question | Type | Examples |
| --- | --- | --- |
| Does every valid input produce a value? | `T` | The length of a list |
| Can the answer legitimately be absent? | `T?` | A nickname or an empty undo stack's last move |
| Can the operation fail for a reason? | `Result<T, E>` | Parsing input or saving a profile |
| Can it fail or succeed with no match? | `Result<T?, E>` | Looking up a local save that might never have existed |

`T?` represents `Option<T>`. Optional access `player?.name` skips the access on absence. `nickname ?? name` evaluates the right side only for null. Empty text, zero and false are present values. Match `Some(value)` and `null` when the distinction matters. Repeated optional access yields one nullable layer. Use a tagged enum for more than one kind of absence.

### 7.2 The success path

```jots
export enum CountError {
  Negative,
  TooMany
}

export fn remaining(total: Int, cleared: Int) -> Result<Int, CountError> {
  if total < 0 || cleared < 0 { return Err(CountError.Negative) }
  if cleared > total { return Err(CountError.TooMany) }
  total - cleared
}

export fn lastPair(total: Int, cleared: Int) -> Result<Bool, CountError> {
  let left = try remaining(total, cleared)
  left == 1
}

export fn caption(total: Int, cleared: Int) -> String {
  let left = remaining(total, cleared) catch err {
    return "Check the pair count"
  }
  if left == 0 { "Complete" } else { "Keep going" }
}
```

`remaining(6, 5)` completes as `Ok(1)`. `remaining(6, 7)` completes as `Err(CountError.TooMany)`. `lastPair` preserves the same error, while `caption` converts it into a useful message. No exception handler is installed.

### 7.3 Implicit Ok

At a return site whose declared or already inferred target is `Result<T, E>`, apply these rules in order.

1. An explicit `Ok(value)` or `Err(error)` is checked against the full result type. Check the contained value against T or E without another implicit wrap.
2. An expression of the compatible full result type passes through unchanged. This includes a call returning that result.
3. A plain value assignable to T becomes `Ok(value)`. Apply this to an early return and a final expression, including the value-producing branches of a final `if` or `match`. A successful fallthrough can supply `Ok(())` only if T is Unit.
4. A result-valued expression used as the success payload of a nested result requires explicit `Ok(inner)`. An incompatible error type needs an explicit conversion. Otherwise issue a type error.

Apply this rule only at returns, including the return of a contextually typed closure. An argument, assignment, record field, list element or ordinary local binding never acquires a result wrapper implicitly. Do not infer fallibility from an ordinary final value. A private helper can infer a result if an explicit branch or propagated operation uniquely fixes both types. When inference cannot select one type, request an annotation.

| Body fragment | Expected return type | Outcome |
| --- | --- | --- |
| `42` | `Result<Int, E>` | `Ok(42)` |
| `return 42` | `Result<Int, E>` | `Ok(42)` |
| `Ok(42)` | `Result<Int, E>` | Exactly one wrapper |
| `Err(e)` as final expression | `Result<Int, E>` | The failure value |
| `read()` returning the target | `Result<Int, E>` | Original result unchanged |
| `null` | `Result<User?, E>` | `Ok(null)` |
| Empty body | `Result<Unit, E>` | `Ok(())` |
| `let x: Result<Int, E> = 42` | Any | Type error at the assignment |
| `inner` of type `Result<Int, E>` | `Result<Result<Int, E>, F>` | Require `Ok(inner)` |

An `Err` constructor creates a value. Writing `Err(e)` midway through a body does not exit the function. Use `return Err(e)` for an early failure. A discarded failure is an error at build time.

### 7.4 Propagation and recovery

- `try operation()` evaluates its operand once. On success yield its payload. On failure return the original error from the nearest fallible function, action or closure. The error must be assignable to the declared error type. Adapt incompatible errors explicitly with `mapError`.
- `operation() catch 0` yields a successful value or lazily substitutes 0. The substitute must match the success type.
- `operation() catch err { ... }` binds the error only in the recovery block. End with a compatible replacement value or leave the enclosing body with `return`. Catching a value provides no implicit retry.
- `match result { Ok(value) => value, Err(error) => fallback(error) }` makes both paths explicit. Match must be exhaustive.
- `map` transforms success, `mapError` transforms failure and `andThen` chains a fallible transformation. `recover` produces a replacement value from an error. `unwrapOr` takes an already evaluated default. Carry the original cause when translating a service error into a domain error.

Every result must be consumed, forwarded, returned, stored for a defined consumer or explicitly acknowledged with `ignore(result)`. A never-read local, wildcard binding or trailing semicolon cannot silently discard a result. `ignore` returns Unit and should require a justification in review. A failing UI entry needs an explicit error path.

### 7.5 Where failures go

| Origin | Owner | User-visible behavior |
| --- | --- | --- |
| Resource read | Nearest matching read boundary | Show a loading failure or a recoverable refresh failure |
| Action invoked by a control | The event adapter or form action | Keep valid displayed data and expose an actionable error |
| Cancellation, invalidated generation | The scheduler | No error banner and no obsolete writes |
| Compiler defect, broken invariant or Rust panic | Host fault policy | Isolate the faulty instance, preserve the last good save and report a fault |

There is no competing `throws` mechanism in this draft. `T ! E` remains an open spelling for the same type. All normative examples spell `Result<T, E>` in full. Automatic conversion of unrelated errors into a union and forced unwrapping are outside the proposed core.

## 08 JotKit stores and transactions

**Proposal · Runtime.** Instantiate a store once per declared lifetime and owner. Imports resolve the instance visible to the caller. Three screens in a session can observe one account while retaining separate input drafts.

### 8.1 Choose an owner

| Scope | Starts | Ends | Good fit |
| --- | --- | --- | --- |
| `@app` | Application instance starts | Instance shuts down | Theme and non-personal preferences |
| `@session` | Authenticated identity is established | Logout, account change or revocation | Current account and private API responses |
| `@screen` | Navigation entry mounts | That entry is removed | Search filters, editor flow |
| `@component` | Keyed child mounts | Child is removed or changes identity | Draft, focus and validation state |

Each store declares exactly one scope. A screen file's own cells use its mount lifetime. A store dependency can have the same or a longer lifetime. A long-lived owner cannot retain a shorter-lived instance. A session-scoped read needs a live session. Gate signed-in screens on session availability. A preview, test or second application gets a distinct app instance.

Lifetime controls ownership. Freshness controls whether a read needs revalidation. Persistence controls survival beyond process exit. Selecting a lifetime alone never writes anything to disk. A screen on the navigation stack can remain mounted while invisible. Pausing rendering must not lose its outstanding form draft.

### 8.2 Encapsulation

A store's state and cached resource values are writable only from actions declared by that store. An exported store exposes read-only views of declared cells, derives and resources, plus typed actions. Read access is not a mutable handle. Explicitly type exported store members. An exported store cannot leak platform handles, credentials or an unrestricted cache mutation interface.

```jots
@screen
export store score {
  state points: Int = 0
  derive doubled: Int = points * 2

  action add(n: Int) -> Unit {
    points += n
  }
}
```

`score.add(3)` changes the displayed pair from (0, 0) to (3, 6). An external `score.points = 3` fails ownership checking. Assigning to `doubled` fails even inside the store. Shared logic unrelated to a store belongs in ordinary pure functions.

### 8.3 Commit rules

An app serializes publication on one logical executor. Background work may complete concurrently. Deliver input and completion records in queue order, with stable ordering for a replay. Never run subscribers reentrantly during publication.

1. Validate the event's owner, generation, payload and linked action. Begin a batch. Synchronous nested action calls join it.
2. Evaluate expressions in program order. Reads see earlier writes from this batch. Stage writes and service snapshot revisions. A host service that affects a snapshot must report the change before publication.
3. On return or suspension, validate all staged cell types, owner lifetimes and resource fences. Commit changed inputs together, recompute observed derives in dependency order and publish at most one new revision for that batch.
4. Notify affected subscribers once for that revision. Render from the committed snapshot. Schedule downstream work after publication. A batch with no observable change requires no view update.

An ordinary `Err` is a return value. It does not roll back preceding assignments or external operations. Perform fallible validation before publishing success, or supply explicit compensation. A fault discards uncommitted cell changes and stops the affected instance. The host cannot promise to undo a service call that already ran. An `await` is a boundary between batches, even for an immediately available completion.

### 8.4 Dependency tracking

Track reads of the fields actually used in the active branch. Re-evaluation replaces the old dependency set. Derives may be lazy. A read observes a value from the same logical revision as its inputs. Publish neither intermediate combinations nor stale values for a new identity.

Equality for ordinary values follows chapter 5. For a resource loader, compare its normalized inputs before scheduling a new request. Reading `user.id` is a dependency on that ID, even if a new record object replaces the user. Changing only `user.name` updates name subscribers and leaves requests keyed only by `user.id` alone.

Reject static dependency cycles. Detect a cycle discovered during evaluation before recursion can overflow. Report the declaration path and fail that computation without partially publishing it. A derive must never schedule a write to break a cycle.

### 8.5 Disposal and isolation

On disposal, mark the owner inactive and advance its generation before releasing subscriptions. Drop queued input and continuations addressed to the old generation. A screen going away cannot undo a completed session write. The owning session action can finish for remaining screens, while its detached form continuation cannot update disposed cells.

Logout is a hard identity change. Invalidate the old session, detach child views, revoke its service capabilities, clear memory and disallow access to old cache entries before exposing a new session. Erase or invalidate private persisted entries according to the app's declared policy. Neither a coincidentally equal user ID nor a late response can reopen the old session.

## 09 Resources and boundaries

**Proposal · Asynchronous reads.** An author names the data a view needs. JotKit tracks those reads, shares the work and routes failures to the nearest matching boundary. Actions own writes.

### 9.1 Resource identity and demand

A declaration `resource user: Result<User, ApiError> = await api.getCurrentUser()` defines a fallible loader. The annotation describes its completion. A reactive read exposes the successful `User` or a pending or failed dependency tracked by the runtime. A direct read outside a reactive context uses an explicit asynchronous operation such as `await user.read()` and receives the typed result. It must not suspend a synchronous action implicitly.

Identify an entry by store instance, session generation where applicable, declaration and normalized inputs. Include every input that can change the answer, including locale or tenant if the service depends on it. The loader's explicit arguments and tracked input values determine the key. Use typed structural comparison, stable record field order and a distinction between strings and numbers. Require finite, serializable keys with bounded size. Never include credentials in a printed cache key.

On first demand, evaluate the loader's dependencies. If a required parent has no value, subscribe to it and defer the child. A failed parent blocks its dependents and reports one root failure. Once every input is ready, start all independent demanded loaders without waiting on their siblings. For a single current key, share one usable in-flight read and its cached value.

### 9.2 State transitions

| State | What a subscriber sees | Transitions |
| --- | --- | --- |
| Idle | No usable value and no request | Demand starts a read or waits for a prerequisite |
| Loading | No usable value and one pending read | Success becomes ready. Failure becomes failed. |
| Ready | A confirmed value for this identity | Revalidation becomes refreshing. A successful write can replace the value directly. |
| Refreshing | Confirmed value plus pending revalidation | Success replaces the value. Failure becomes refresh failed if the value is still permitted. |
| Failed | A typed failure with no usable value | Explicit retry starts a fresh read. |
| Refresh failed | A usable same-identity value and a typed error | Keep content with an error affordance. Retry refreshes. |

An entry waiting on another entry inherits the root wait or failure and starts no request of its own. Removing authorization, changing identity or invalidating unsafe data clears visibility immediately. No old content may appear as a placeholder for a different key.

An explicitly fresh read returns from cache. The draft default is fresh until invalidated within the owner lifetime. An application may set a shorter validity interval, opt into same-identity stale display, or request revalidation on a lifecycle event. Time passing alone causes no request without demand or a declared policy. Automatic retries must have a finite budget. The default is manual retry.

Parameterized resources must declare a finite entry budget. Evict least recently used unobserved entries first. Do not evict a live subscriber's value to meet the budget. If every entry is pinned, apply the declared backpressure policy or surface a capacity error. On the last unsubscribe release interest, cancel obsolete reads when possible and reject their late results. One screen leaving cannot cancel a request still needed by another.

### 9.3 Boundary grammar

```text
~ boundary:
  body
~ loading:
  initial fallback
~ refreshing:
  refresh indicator
~ catch (error: ApiError):
  recovery controls
~<
```

A boundary is a block-level local control. It has one body, at most one loading arm, at most one refreshing arm and zero or more ordered typed catch arms. Those arms appear in that order and share one terminator. A catch binding is available with a dollar sigil inside its own arm. `@retry` targets that arm's failed dependency set.

Each boundary discovers reads in its active body, including reads inside derives and mounted components. A nested boundary owns its handled reads. Collect independent sibling demands before deciding what to show. A suspended value cannot invent an input to a dependent request. Only the selected conditional branch contributes demand. Discover requirements without dispatching actions or committing incomplete view state.

1. If all reads have usable values, show the body. While refreshing, retain safe content and add the optional refreshing arm.
2. If any required value is missing and pending, show the loading arm. Without a local loading arm the pending state bubbles to the enclosing boundary. The app root supplies a fallback.
3. A blocking failure takes priority over loading. Route it to the first compatible local catch, then outward. If several fail, select the first in declaration and view order, independent of arrival time within a batch. Retain remaining failures for subsequent review or retry.
4. A refresh failure with safe same-key data keeps the body and adds the matching recovery arm in place of the refreshing indicator. A failed authorization check removes private content first.
5. An error or wait inside a fallback goes to a parent. Never recursively re-enter the same fallback. An unhandled root failure reaches a host error view with a safe message.

Retry each distinct failed prerequisite once. Reuse successful siblings. A retry starts a new request generation. Stop repeated taps from starting duplicates. Boundaries catch read failures only. They do not observe arbitrary past event failures or intercept an unsuccessful save.

### 9.4 Writes and stale responses

A resource can be replaced only by its current loader or its owning store's action. The build determines the potential write set of a resource-mutating action, including direct helper calls. Reject an unbounded or ambiguous write set in this edition. Serialize writes per identity and resource. Acquire multiple reservations in a stable order. A queued write begins from the latest committed value.

At the start of a write, advance its mutation generation. Supersede reads started before that fence and defer new conflicting reads until the write settles. Record owner, key, request and mutation generations with every operation. A completion must match all current tokens before publishing data, an error, a loading flag or a notification. Cancellation alone is insufficient because a transport may deliver a response anyway.

| Write outcome | Required behavior |
| --- | --- |
| Complete authoritative value | Validate identity and schema, replace once, mark fresh and release matching pending reads from the cache. No extra GET. |
| Confirmed fields only | Merge just the confirmed fields if the endpoint guarantees their meaning. Otherwise invalidate and revalidate on demand. |
| Known rejection | Retain the last confirmed value and return the typed failure to the caller. If no value remains and demand exists, resume the blocked read. |
| Unknown commit outcome | Surface uncertainty, mark the value for reconciliation and avoid blind resubmission. A fresh read or service-specific idempotency check may be needed. |
| Obsolete completion | Drop it without touching another operation's state. |

Optimistic presentation is optional. Keep the confirmed base and an ordered set of pending edits identified by mutation ID. Recompute visible data from the base and surviving edits. On rejection remove only the failed edit. On success replace the base with the confirmed response and reapply newer edits. Never restore an entire earlier record over newer work. An optimistic cache policy does not change the order of server writes.

## 10 Worked example · Edit a profile

**Proposal · Linked example.** Home, Profile and Settings should all show the server-confirmed display name after one successful edit. Keep a failed draft available for correction. The example assumes a signed-in session with all three screens mounted.

### 10.1 The shared account

The build maps `"app/api"` to a typed service. A user has `id` and `name` strings. A notice or activity has `id` and `title` strings. An API error has a code and a safe message. The service contract in `examples/proposed/api.json` describes the four asynchronous methods. The update method returns the complete current user with the same ID.

```jots
import { api, ApiError, User, Notice, Activity } from "app/api"

@session
export store account {
  resource user: Result<User, ApiError> = await api.getCurrentUser()
  derive displayName: String = user.name

  resource notifications: Result<Notice[], ApiError> =
    await api.notifications(user.id)
  resource activity: Result<Activity[], ApiError> =
    await api.activity(user.id)

  async action rename(name: String) -> Result<User, ApiError> {
    let updated = try await api.updateUser({ name })
    user.set(updated)
    updated
  }
}
```

At first demand, three consumers share one user read. Notifications and activity wait for the ID, then start independently. The store calls `user.set(updated)` only after success. A name-only change recomputes the heading on every subscribed screen. The two list keys have not changed. A screen mounted later sees the same current value for the rest of the session, subject to freshness policy.

### 10.2 A boundary for the profile

```jot
>> script [type=jot]:
  import { account } from "./account.jots"
  import { ApiError } from "app/api"
  import Editor from "./Editor.jot"
<< script

>> document:
  ~ boundary:
    > heading.1: &account.displayName <
    > Editor [key=&account.user.id initialName=&account.displayName]: <
  ~ loading:
    > text: Loading profile… <
  ~ refreshing:
    > text: Updating profile… <
  ~ catch (error: ApiError):
    > text [aria.live=polite]: $error.message <
    > button [on.press=@retry]: Try again <
  ~<
<< document
```

Use the user ID as the key for the editor. A changed name preserves the user's current edit. A changed identity creates a fresh editor. A failed initial load shows the recovery controls. A failed refresh with safe data leaves the editor visible.

### 10.3 A local form with a fallible save

```jot
>> script [type=jot]:
  import { account } from "./account.jots"
  import { ApiError } from "app/api"

  prop initialName: String
  state draftName = initialName
  state saving = false
  state saveError: ApiError? = null
  derive message = saveError?.message ?? ""

  async action save() {
    if saving { return }
    saving = true
    saveError = null
    let updated = await account.rename(draftName) catch err {
      saveError = err
      saving = false
      return
    }
    draftName = updated.name
    saving = false
  }
<< script

>> document:
  > form [on.submit=@save]:
    !> field [type=text name="name" label="Name" bind=&draftName disabled=&saving]
    ~ if (&message != ""):
      > text [aria.live=polite]: &message <
    ~<
    > button.primary [type=submit disabled=&saving]: Save <
  <
<< document
```

The prop initializes the draft once per editor identity. The draft is private until submission. The action guards duplicate submissions, disables input while awaiting the answer and restores the confirmed spelling on success. A known rejection leaves the current draft and last confirmed name alone. The form owns the message and retry is another deliberate submit.

A form whose user has signed out is disposed. If a form closes while its session remains active, a successful session write still updates other observers. A disposed form can receive no local completion. The host must not treat intentional cancellation as a failed rename.

### 10.4 Independent parts of Home

```jot
>> script [type=jot]:
  import { account } from "./account.jots"
  import { ApiError } from "app/api"
<< script

>> document:
  ~ boundary:
    > heading.1: Hello &account.displayName <
    ~ boundary:
      ~ for (&account.notifications as $notice):
        > text [key=$notice.id]: $notice.title <
      ~<
    ~ loading:
      > text: Loading notifications… <
    ~ catch (error: ApiError):
      > text: $error.message <
      > button [on.press=@retry]: Retry notifications <
    ~<
    ~ boundary:
      ~ for (&account.activity as $entry):
        > text [key=$entry.id]: $entry.title <
      ~<
    ~ loading:
      > text: Loading activity… <
    ~ catch (error: ApiError):
      > text: $error.message <
      > button [on.press=@retry]: Retry activity <
    ~<
  ~ loading:
    > text: Loading account… <
  ~ catch (error: ApiError):
    > text: $error.message <
    > button [on.press=@retry]: Retry account <
  ~<
<< document
```

If the user fails to load, neither list can start. If only notifications fail, the heading and the activity section remain available. Retry notifications without retrying either successful dependency. The Settings example in the source bundle reads only `&account.displayName` and supplies its own boundary.

### 10.5 A deterministic race

The shared name below is the value seen by each of the three headings. Read counters are cumulative from the start of the trace. List reads count notifications and activity together. The explicit refresh starts before the rename. A dash means no value is visible.

| Step | Event | Shared name | Draft | Form error | User GETs | List GETs |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Three screens subscribe | — | — | — | 1 | 0 |
| 2 | Sam arrives and both lists can start | Sam | Sam | — | 1 | 2 |
| 3 | Refresh the same account | Sam | Sam | — | 2 | 2 |
| 4 | Submit “mira” and supersede the refresh | Sam | mira | — | 2 | 2 |
| 5 | The server confirms “Mira” | Mira | Mira | — | 2 | 2 |
| 6 | The old refresh returns “Sam” | Mira | Mira | — | 2 | 2 |
| 7 | Submit another name | Mira | Kai | — | 2 | 2 |
| 8 | The server rejects the edit | Mira | Kai | Name unavailable | 2 | 2 |
| 9 | A new refresh starts | Mira | Kai | Name unavailable | 3 | 2 |
| 10 | Sign out and dispose the session | — | — | — | 3 | 2 |
| 11 | A second session mounts | — | — | — | 4 | 2 |
| 12 | Session A responds after logout | — | — | — | 4 | 2 |
| 13 | Session B receives its own data | Ari | Ari | — | 4 | 4 |

Compare steps 4 through 6. Both read counts stay fixed across the successful response and a late refresh. Compare steps 7 and 8. A rejected edit leaves Kai in the field, the error in the form and Mira on every screen. At step 12 even a valid previous-session response is unusable.

The trace specifies expected behavior, including request counts. Its companion model checks ordering and identity in isolation. It does not execute the example JotScript or contact a real API.

## 11 Rust, hosts and offline behavior

**Proposal · Platform contract.** Share domain logic, values, action dispatch, state changes and test traces. Put devices, controls, storage facilities and lifecycle events behind explicit adapters. Make a second host prove that the boundary works before selecting a renderer for the family.

### 11.1 Build pipeline

1. Discover one `jotkit.jd` or `jotkit.json` manifest and apply [the shared project checks](#182-jotkitjd-and-json-compatibility). Select the source profile, entry view, applicable dependency lock and target. Parse trusted local JotScript, Joss and the surrounding Jot markup with source coordinates intact. Resolve imports and service definitions.
2. Type-check pure values, effects, result use, ownership and dependency graphs. Check all branches and link each view slot, event, component and resource to its declaration. Fail before code emission on errors.
3. Lower to a typed program suitable for generating Rust and a separate local view plan. Keep source maps for build diagnostics and runtime failures. Use the 0.5 IR builder for subtrees that genuinely meet its contract. Preserve new constructs in the local plan.
4. Compile the generated Rust and typed service adapters into the target library, executable or Wasm module. Link only capabilities enabled by the app. Bundle the matching plan, assets and compatibility manifest.
5. Have the host check versions and required capabilities before creating an instance. On failure report the missing contract and avoid invoking a mismatched binary.

The reference strategy compiles ahead of time. JotScript syntax must never be interpolated as arbitrary Rust source. Generate code from validated typed nodes, escape literals and isolate user names from generated symbols. A future interpreter would need to match the same value, scheduling and error tests.

### 11.2 The logical host interface

The following operations describe behavior across a boundary. A C interface, generated bindings or Wasm exports can implement it. A stable binary calling convention is still open.

| Operation | Contract |
| --- | --- |
| Create | Check the manifest, inject typed services and allocate a distinct application instance. |
| Mount | Choose a route, supply checked inputs and receive a view identity, first revision and semantic tree. |
| Dispatch | Accept a live mount, event ID, captured values, revision and typed payload. Reject unknown or obsolete events without effects. |
| Complete | Deliver an asynchronous result with its operation ID, owner and generation. Deliver at most once. |
| Observe | Read a full snapshot or ordered changes with a base revision. A missed revision requires a fresh snapshot. |
| Suspend and resume | Pause appropriate work, attempt a bounded flush and revalidate only according to policy. |
| Unmount and dispose | Invalidate the affected generation, unsubscribe, release host resources and reject subsequent calls. |

A snapshot describes text, enabled state, values, identity, arrangement, actions and accessible semantics from one revision. An adapter may apply a diff only to its declared base revision. It must apply the complete change before accepting a dependent event. A slow renderer may coalesce intermediate frames if it preserves ordered actions, announcements and committed effects.

Service interfaces distinguish pure functions, versioned read-only projections, reads that may suspend and commands with effects. Check the interface hash, argument types, result type, error mapping and permission requirements at link time. Receive expected failures as typed results. Never let an unwinding panic pass through a foreign call boundary.

### 11.3 Values crossing the boundary

Use the same logical value model on every host. Represent an Int with a signed 32-bit value, a Bool with a checked boolean, a String with validated UTF-8 and an explicit byte length, and an option or result with an explicit discriminant and appropriate payload. A tuple's fields are positional. Records use the declared schema. Stable enum tags and schema versions must be negotiated before decoding stored or transmitted data.

Define who owns and releases every buffer. A borrowed slice expires at the declared boundary. Copy it before another mutating call or a suspension. Validate lengths, discriminants, offsets, encoding and recursion limits before use. Test empty input, embedded zeroes, tabs, non-ASCII text and memory growth. Do not expose Rust's private type layout or a native pointer as a portable protocol.

### 11.4 Targets and renderer choices

| Target | Shared logic | Host responsibilities to prove |
| --- | --- | --- |
| iOS | Native Rust library linked into an app | Lifecycle, signing, text input, VoiceOver, storage and navigation |
| Android | Native Rust library for each supported ABI | Platform bridge, activity recreation, system back, TalkBack and storage |
| macOS | Native application or library | Windows, keyboard, menus, focus, accessibility and suspend |
| Windows | Native application or library | Scaling, keyboard, input methods, accessibility and installer |
| Linux | Native application or library | Window sessions, fonts, input, accessibility and packaging |
| Browser | Wasm module with a browser adapter | Semantic DOM or equivalent accessibility, event loop, storage, navigation and offline assets |

| Rendering approach | Why try it | What could rule it out |
| --- | --- | --- |
| Rust UI toolkit | Reuse existing layout and input infrastructure | Gaps in required controls, target support or accessibility |
| OS controls backed by Rust | Direct platform interaction, text and assistive behavior | Cost of maintaining several adapters and matching layout across hosts |
| Shared custom renderer | Control drawing and consistency for unusual layouts and games | Responsibility for text shaping, selection, accessibility, focus and system conventions |

Keep the current Flutter renderer usable. It is a useful candidate for an inexpensive second host via a narrow adapter. A local model compiled to native machine code makes no guarantee about the origin of its widgets.

**Largest risk.** A successful counter hides text composition, keyed list changes, navigation restoration and accessible focus. A useful comparison runs the same editable list, failed save and offline undo on two real host implementations. Record input-to-paint latency, peak memory, binary size, accessibility behavior and maintenance effort with the same build settings. Report separately on model time and host work. No universal speed guarantee follows from generating Rust.

### 11.5 Reliable offline state

Keep storage outside the view. The app defines a schema and its invariants. Store a versioned envelope with app and profile identity, puzzle identity when relevant, schema version, monotonic revision, domain state and undo information. Persist data required for restoration and recompute derived values. Validate any redundant counts against the domain model.

- A missing save permits a fresh start. A present but malformed, truncated, wrong-owner or unsupported save does not. Preserve it separately and offer recovery, a compatible migration or an explicit reset.
- Write atomically using a transaction or a validated replacement. Keep a last known good copy where supported. Never report a durable revision until the storage provider acknowledges it. Ignore a late write that would replace a newer committed revision.
- Restore and validate into a fresh model before publishing a view. Migrate older schemas deterministically without modifying the only good copy. Do not replay external effects.
- If storage is unavailable, keep a usable in-memory session and surface the loss of durability. Browser offline launch also requires local access to the app bundle and Wasm. A cached resource alone cannot guarantee offline launch.

### 11.6 Undo as an acceptance test

**Proposal.** For a Crosswind integration, let the puzzle's own rules determine a legal move. Start with a known board and R remaining pairs. Choose a legal move that removes exactly one pair. Publish the changed board, R minus one and enabled Undo together. Persist that revision, disconnect, terminate and relaunch. Undo restores the prior board and R in the same revision. Persist again and relaunch offline to verify restoration. Repeating Undo with an empty history must be safe.

Do this with a test double before involving an application. The family does not own the standalone puzzle, its rules or its repository. Single selections and unsuccessful attempts are domain decisions. A board service must publish board and remaining count from one authoritative snapshot.

**Prototype.** Make ten is a separate toy with 12 fixed tiles. Pressing the 6 at index 0 and the 4 at index 6 removes one pair. Undo restores six pairs. An unsuccessful completed pair also counts as a try. Undoing only a pending selection does not decrement tries. The prototype stores a bounded event log in browser storage. It has no production save migration or corruption recovery.

### 11.7 A project that ties the examples together

**Proposal.** The following `jotkit.jd` illustrates the profile app in chapter 10. Routes, session requirements, capabilities and the target list describe a future host contract. This example requires an implementation of the proposed service, session and navigation rules. For a smaller project targeting the 0.6 preview, see [the trail log](#171-one-project-four-files).

```jd
>> jotkit
  edition: "0.6"
  profile: local
  entry: "/"
  requiresSession: true

  # routes
    "/": "./Home.jot"
    "/profile": "./Profile.jot"
    "/settings": "./Settings.jot"

  # services
    "app/api": "./api.json"

  > capabilities | network
  > targets | ios | android | macos | windows | linux | web
```

- Resolve paths relative to the manifest. Require an explicitly supported edition and profile. Reject a missing entry, duplicate route, missing view, duplicate service alias, incompatible module name or undeclared capability before linking. A target list expresses build intent. It does not certify support.
- This edition uses exact, case-sensitive local paths with a leading slash. Reject ambiguous, absolute external or traversal paths. The entry must be a registered route. Keep external links, remote document destinations and local routes distinct.
- The root waits for a live session when `requiresSession` is true. A signed-out host presents its own sign-in experience. It must not mount a view or start its private loaders until a new session exists.
- A local navigation action pushes a new screen instance. A replacement disposes the old entry. Back pops one entry or delegates to the host at the root. Store the navigation entry ID separately from its path so two visits can have separate drafts. A tab host may keep inactive entries mounted. Use that policy for the concurrent profile example.
- A project capability is a request. The platform still controls availability and permission. A missing required service prevents mounting. Runtime permission denial becomes a documented, recoverable service failure. No secret, token or signing material belongs in this file.

### 11.8 Build tool behavior

Use the `jot` executable. The 0.6 preview includes checking, documentation and web builds. A project test command and a platform-specific iOS build command remain proposals. The reader runs none of these commands.

| Invocation | Responsibility |
| --- | --- |
| `jot check` | Resolve the project, verify source and imports, report stable diagnostics and avoid writing a runnable bundle |
| `jot docs` | Generate a local API reference from typed declarations and `%%` comments |
| `jot test` · proposed | Run the project's pure tests and deterministic host traces with injected services |
| `jot build --target web` | Validate the selected target and create its view plan, Wasm, host assets and compatibility metadata |
| `jot build --target ios` · proposed | Prepare the native model and host project for the platform build. Signing and distribution remain host steps. |

Support the same target selector for every declared target. Report a nonzero exit code on errors and preserve the last verified bundle. A missing SDK is a target diagnostic. It must not block independent document or script checks. The editor should use the same project resolver as the build.

## 12 Document IR and remote screens

**Baseline · IR 0.5 and the existing draft wire protocol.** The document is a portable data contract. The app supplies any behavior implied by an event. See the pinned `reference/IR.md` and `reference/PROTOCOL.md` for the complete definitions.

### 12.1 A versioned tree

This is the first button from conformance case 008, placed in a one-button document.

```json
{
  "jotl": "0.5",
  "breakpoints": {
    "tablet": 640,
    "desktop": 1024,
    "wide": 1440
  },
  "children": [
    {
      "tag": "button",
      "variant": "primary",
      "on": {
        "press": {
          "action": "addToCart",
          "args": [
            42,
            "tote"
          ]
        }
      },
      "aria": {
        "label": "Add tote"
      },
      "data": {
        "testid": "add"
      },
      "content": [
        "Add"
      ]
    }
  ]
}
```

The document carries `jotl`, the resolved `breakpoints` map and root `children`. Optional `meta` and `styles` preserve document information. Each node has `tag`. Include its default variant if the vocabulary defines one. Omit empty optional maps and arrays. Inline spans belong in `content` and structural nodes in `children`. A node never carries both.

- `attrs` contains checked base values. `responsive` maps an attribute to ascending minimum widths and values. Attribute defaults belong to the renderer.
- `on` maps event names to an action name and optional ordered arguments. Omit `args` when empty. Preserve numbers, booleans, strings and null. The compiler and Flutter also pass through JSON objects and arrays from template references, even though the IR guide illustrates scalar arguments. Treat such data as opaque and require a compatible host schema. Never parse a rendered string as markup or an action.
- `data` and `aria` keep their respective namespaces. Span kinds include text, inline nodes, references, actions and expressions, as applicable to the selected profile.
- An unresolved reference uses a path and sigil. After rendering with data, no template control nodes, reference spans or executable expressions remain. Typed argument values reach the host as values.

A reader rejects an unsupported IR version. Within a supported version it ignores unknown optional keys and handles an unknown tag with a development marker or its usable children or text in release. A new meaning or incompatible shape for an existing key needs a new contract version. Never reinterpret an unknown node as executable code.

### 12.2 Remote requests

The client has a configured base URL. A screen path must start with `/` and cannot start with `//`. Resolve it under the configured base. The host supplies authentication and validates external destinations. In production use HTTPS. Sending a new route never authorizes access to an arbitrary service.

| Interaction | Contract |
| --- | --- |
| GET or HEAD | Advertise supported IR versions in `JOTL-Accept`. Send `If-None-Match` when a cached representation has an ETag. |
| 200 | Read JSON, verify `JOTL-Version`, the body's version and structure. Store the ETag for the correct screen identity. |
| 304 | Reuse the matching cached representation. No new document body. |
| 406 | No mutually supported version. Fall back to a usable screen. |
| Unusable read | Prefer the correct cached screen, then a bundled screen for that path, then a host error view. |
| Development | `JOTL-Live` advertises optional change polling. Development diagnostics may contain source details. Release responses must avoid these details. |

`@navigate(path)` pushes a fetched screen. `@back` pops unless already at the root. `@reload` fetches the current screen. `@open(url)` delegates supported external links to the host. `@post(path, …args)` sends a JSON object containing the remaining arguments and a form map. Other names go through the host's registered event handler. Invalid built-in arguments must be rejected or ignored and reported, never redirected to a different action.

For `@post("/cart/add", "tote", 0)` from a button, the request body is as follows.

```json
{"args":["tote",0],"form":{}}
```

On a form submission, include field values by name. An IR response replaces the active screen. A navigation response pushes the specified path. A 204 response reloads the current screen. An unsuccessful post keeps the screen and reports the failure. Never cache, queue offline or automatically retry a remote post. The local mutation rule in chapter 9 concerns a different interface with a declared service contract.

### 12.3 Existing Flutter path

`JotlView` consumes a document. `JotlEvent` carries the event, action name and arguments, originating node and optional event value to the host. The current package also supports remote screens. A generated Dart representation and dynamic JSON consumption are both existing paths. Keep their 0.5 behavior and rendering fixtures available while experimenting with local Rust programs.

### 12.4 Separating a local build from remote data

**Proposal.** A local view plan can hold typed slot IDs, linked events, branch and loop plans, component instances and boundary declarations. It must have its own manifest and compatibility check. A file containing these extensions cannot label itself plain IR 0.5. The remote reader never loads generated Rust, JotScript, Wasm, dynamic libraries or local plan instructions from a screen response.

Restrict remote host actions by name, argument schema, origin and current authorization. An identically named local action grants no access. Validate URL normalization including redirects, path traversal and the configured base before a request. Bound decoded size, depth and node counts. A host rendering web data must use text-safe insertion, restrict style and asset sources and reject executable URL schemes.

Partition cached documents by application, origin, route, session and negotiated representation. Remove private copies on logout. Do not expose stale personal data in a fallback or carry private headers to an unrelated origin. Keep logs free of credentials and form values. A compiled local app and a server screen can coexist without sharing these privileges.

## 13 Conformance and decisions

**Proposal · Implementation and review.** Name the profile, edition, target and supported feature set in every conformance report. An experiment that passes two local screens can claim those screens. A complete local app implementation also needs the language, scheduling, storage and platform checks in this chapter.

### 13.1 Diagnostics

Retain 0.5 diagnostic codes and the existing format for a document. A diagnostic carries a stable code, severity, helpful message, one-based line and column, exclusive end position and an optional hint and source file. Columns count UTF-16 code units after newline normalization. Sort by file and source position, then stable code. Map embedded script errors back to the original `.jot` location. Do not emit an executable for an erroneous program.

These proposed local codes give editor integrations a shared vocabulary. Preserve the most actionable source range, with a related location for the conflicting declaration when available.

| Code | Trigger | Useful correction |
| --- | --- | --- |
| `unknown-symbol` | Missing reference, action or import | Suggest a visible name or import |
| `type-mismatch` | Incompatible argument, assignment, pattern or return | Show expected and actual types |
| `effect-in-pure-context` | Action, mutable read or I/O in a pure computation | Pass an input or move the effect into an action |
| `readonly-target` | Assignment to prop, derive or immutable binding | Write the owned source state instead |
| `foreign-write` | External mutation of a store member | Call an action on the owning store |
| `unhandled-result` | Ignored result or fallible UI entry | Use try, catch, match or an explicit adapter |
| `invalid-propagation` | No compatible enclosing failure type | Declare a result or map the error |
| `ambiguous-result` | Implicit wrapping would hide a nested result | Write the intended constructor explicitly |
| `missing-await` | Unobserved async operation | Await it in an async action |
| `missing-key` | A dynamic stateful loop lacks stable identity | Bind a unique item ID |
| `dependency-cycle` | Cyclic initializer, derive or resource reads | Report the path back to the first declaration |
| `host-mismatch` | Incompatible local manifest, service or platform capability | Rebuild the host and linked plan together |

### 13.2 Acceptance by layer

| ID | Stimulus | Required observation |
| --- | --- | --- |
| J-01 | Compile the pinned 90-case corpus | 55 exact IR values and 35 exact diagnostic lists, including project overrides and template data |
| J-02 | Compile a local script with the document compiler | No IR and `unsupported-directive` |
| J-03 | Pass markup-looking text through a template | Literal text. No additional node, action or binding |
| S-01 | Summarize the three players in §5.1 | `(2, 10)`, source values unchanged |
| S-02 | Return a plain number, forward an error, then catch it | Match the success and failure cases of §7.3 |
| S-03 | Evaluate `2147483647 + 1` as Int in both build modes | `-2147483648` under this draft's arithmetic choice |
| S-04 | Access a cell from `fn`, write a derive or discard a result | A stable diagnostic for each invalid construct |
| ST-01 | Check the [trail sheet](#171-one-project-four-files) at 639 and 640 | The card and text match section 17.2. The counter retains its value |
| ST-02 | Replace the stylesheet extension and its import with `.jotstyle`, then add an action to a rule | The legacy import works. The event in the rule fails |
| JD-01 | Load the JD and compatible JSON manifests separately | Identical settings. A directory containing both files fails discovery |
| JD-02 | Try an array of dependencies and a duplicate dependency key | The first fails package validation. The second fails JD parsing |
| JD-03 | Resolve the [trail data](#181-read-a-jd-document), then try the same reference in a manifest | The general JD reader preserves identity. The manifest profile rejects the reference |
| K-01 | Press +5, −1, Reset on the counter | Initial 0 followed by 5, 4, 0 on native and Wasm |
| K-02 | Reorder two keyed editors during text composition | Draft, focus and selection follow the same stable identity |
| K-03 | Run the profile trace | All 13 snapshots agree, including list-read and user-read counts |
| K-04 | Fail the parent read, retry, fail one child and retry that child | No premature children. One request per needed key. Successful sibling retained |
| K-05 | Dispose one of two subscribers and then the last subscriber | The shared read survives the first disposal. Late completion cannot update a disposed owner |
| K-06 | Multiple optimistic edits, then an earlier failure | Only the failed change is removed |
| K-07 | Kill and restore after a move and after Undo | Board, remaining count and undo history agree offline |
| K-08 | Supply a truncated or newer save and simulate storage denial | Preserve the old bytes, report the condition and avoid false success |
| H-01 | Unknown event, expired mount, invalid string length, mismatched host | No effects or partial view change |
| H-02 | Activate a control by pointer, keyboard and assistive input | One semantic activation per gesture and a usable focus transition |
| R-01 | Receive a remote action named like a privileged local action | No call outside the remote allowlist |
| R-02 | Test conditional GET, incompatible version and failed post | Correct cache fallback. No automatic repeat write |

### 13.3 Strength of the evidence

**Baseline.** The source bundle's read-only checker uses the pinned compiler source and conformance expectations. It verifies the complete corpus, preserves `[42,"tote"]` in case 008 and `["/cart/add","tote",0]` in case 204, and checks rejection of local script blocks. No fixtures in the original checkout are regenerated.

**Prototype.** The separate script lab passed 27 tests, including 1,024 deterministic presses comparing the desktop runner and Wasm. A scalar increment optimized to the same two ARM64 instructions as its handwritten counterpart on the test machine. This excludes dispatch, allocation, conversion, I/O and painting. The experiment supports a fixed list and a small subset of the language. Its text snapshot is unsuitable for arbitrary input. It does not run the proposed account store.

**0.6 preview.** The optional `tools/verify-project.mjs` check compares the three JD manifests with their JSON fixtures. It compiles the trail log to Rust and probes a static view with the same style rules. Those checks cover project reading and style resolution. Packaging, host behavior and application-specific validation require separate tests.

**Proposal.** The source bundle contains syntax examples, expected behavior, a profile trace and small independent checks. A grammar check says whether a sample has the intended shape. A model can test a transition rule. Neither is a full compiler or a device certification. Windows, Linux desktop, linked mobile apps and a Flutter-to-Rust bridge have yet to be demonstrated here.

### 13.4 Decisions for the first review

| ID | Draft choice | What would change it |
| --- | --- | --- |
| D-01 | Extend the existing monorepo and version each language and tool independently | A real ownership, access or measured tooling constraint |
| D-02 | Use Jot, JotScript, Joss, JotData and JotKit. Reserve MJD for Minified JotData | Naming review before publication or conflicts with existing tooling |
| D-03 | Use explicit `Result<T, E>` with implicit success at returns | Try `T ! E` in larger signatures and evaluate readability and diagnostics |
| D-04 | Use a signed wrapping Int for prototype compatibility | Evaluate checked arithmetic as the default before freezing persistent numeric data |
| D-05 | Use named public errors and explicit maps for mismatches | Demonstrate an inference rule for unions with predictable public signatures |
| D-06 | Use typed local components, explicit events and empty component invocations | A real need for slots, children or composition beyond props |
| D-07 | Keep a logical host API and an open renderer choice | Compare the same accessibility, editing and offline traces on a second host |
| D-08 | Use explicit persistence and confirmed writes by default | A reviewed use case for a synchronized outbox or optimistic policy |

### 13.5 Smallest useful next implementation

First, place one counter and one form in a second UI host. Keep the existing compiler output for document-only screens. Feed the same native model a typed button event, a Unicode text edit and a rejected save. Unmount and recreate the screen. Verify restored state, caret behavior and accessible names. If the host needs to reconstruct all controls after every edit, revise the view update interface before adding more widgets.

Next, implement the typed result examples and profile trace against a deterministic fake API. Make the existing document tests and negative cases mandatory before adding syntax. Then test an offline board, storage corruption and interruption on an actual device. Promote only the demonstrated capabilities in the compatibility matrix.

## 14 Jot vocabulary reference

**Baseline · Generated from the pinned vocabulary.** The table contains 36 named tags plus the bare wrapper. A variant marked with ∗ is the default. The attributes column lists tag-specific names including variant-specific names. A dash means there are none in that category. Some names are valid only for a particular variant or form.

| Element | Forms | Content | Variants | Attributes |
| --- | --- | --- | --- | --- |
| section | block | block | — | gap, pad, align |
| article | block | block | — | gap, pad, align |
| aside | block | block | — | gap, pad, align |
| header | block | block | — | gap, pad, align |
| footer | block | block | — | gap, pad, align |
| main | block | block | — | gap, pad, align |
| nav | block | block | — | gap, pad, align |
| brand | block | inline | — | — |
| links | block | items | — | gap |
| heading | block | inline | 1∗, 2, 3, 4, 5, 6 | align |
| text | block | inline | body∗, lead, muted, caption | align |
| list | block | items | bullet∗, number, none | gap |
| flex | block | block | — | dir, gap, justify, align, wrap, pad |
| grid | block | block | fixed∗, flow | gap, gap-row, gap-col, fill, pad, cols, rows, areas |
| stack | block | block | — | align, pad |
| carousel | block | block | snap, slideshow, paged | gap, auto, interval, controls, indicators, loop, item-width |
| button | block | inline | secondary∗, primary, ghost, danger | size, type, disabled |
| link | block, inline | block | — | url, title |
| form | block | block | — | gap, pad, align |
| field | void | none | — | type, name, label, placeholder, value, required, disabled, readonly, rows, min, max, step, pattern, help, options, bind |
| card | block | block | elevated∗, bordered, flat | gap, pad, align |
| table | block | block | — | — |
| headers | block | items | — | — |
| entry | block | items | — | — |
| image | void | none | — | src, url, alt, ratio, fit, width, height |
| icon | void, inline | none | — | name, size |
| avatar | void, inline | none | — | src, name, size |
| badge | inline | inline | neutral∗, info, success, warning, danger | — |
| time | inline | inline | — | value |
| break | void, inline | none | — | — |
| divider | void | none | — | — |
| spacer | void | none | — | size |
| strong | inline | inline | — | — |
| em | inline | inline | — | — |
| code | inline | inline | — | — |
| span | inline | inline | — | — |
| (bare) | block | block | — | gap, pad, align |

### 14.1 Common rules

Global attributes are `id`, `key` and `class`, plus `data.*`, supported `aria.*` and `on.press`. Supported accessibility keys are `label`, `role`, `pressed`, `live`, `hidden` and `expanded`. Use `off`, `polite` or `assertive` for `aria.live`. Additional events on a form are `submit` and on a field are `input`, `change`, `focus` and `blur`.

A link needs `url`. An image requires `src` or `url`. An icon needs `name`. Parent-specific placement belongs to the direct child. `grid.fixed` allows named areas and explicit row and column placement. `grid.flow` uses its own column and row sizing vocabulary. The two modes do not share all placement keys.

### 14.2 Detailed contracts

The bundle's `checks/vocabulary.json` gives attribute kinds, token sets, responsive eligibility, requirements, child rules and per-variant differences. `reference/RULEBOOK.md` specifies the full forms, including shorthand, spacing and table rules. `reference/ELEMENT_MAPPING_FLUTTER.md` describes the existing Flutter mapping. Structural IR nodes such as `item` and `codeblock` are generated by syntax and are absent from the tag list.

## 15 JotScript grammar

**Proposal · Reference grammar.** This appendix covers a script module or the body of a local script directive. Jot markup retains its own grammar. Quoted terminals are literal tokens. Brackets indicate optional syntax, braces indicate repetition and a vertical bar separates alternatives. Lists accept a trailing comma. Chapters 4 through 9 supply the context and typing rules.

### 15.1 Declarations

```ebnf
module      = { import }, { declaration } ;
import      = "import", ( name | "{", names, "}" ), "from", string ;
names       = name, { ",", name } ;
declaration = [ "export" ], ( alias | enum | function | action | constant )
            | cell | derived | prop | event | store ;
constant    = "let", name, [ annotation ], "=", expression ;
alias       = "type", name, [ parameters ], "=", type ;
enum        = "enum", name, [ parameters ], "{", case, { ",", case }, "}" ;
case        = name, [ "(", types, ")" ] ;
function    = "fn", name, [ parameters ], args, [ result ], block ;
action      = [ "async" ], "action", name, args, [ result ], block ;
parameters  = "<", names, ">" ;
args        = "(", [ argument, { ",", argument } ], ")" ;
argument    = name, annotation ;
annotation  = ":", type ;
result      = "->", type ;

cell        = "state", name, [ annotation ], "=", expression ;
derived     = "derive", name, [ annotation ], "=", expression ;
prop        = "prop", name, annotation, [ "=", expression ] ;
event       = "event", name, args ;
scope       = "@app" | "@session" | "@screen" | "@component" ;
store       = scope, [ "export" ], "store", name, "{", { member }, "}" ;
member      = cell | derived | resource | action ;
resource    = "resource", name, [ annotation ], "=", expression ;
```

Named imports refer to modules and the single-name form imports a view. Props and output events are view-only. Top-level cells and derives require a view owner. Stores and resources require JotKit. Pure library code can compile without it. A private cell or derive can use inference. A public store member needs its full signature. A resource expression must denote a permitted loader.

### 15.2 Types and patterns

```ebnf
type        = product, { "|", product } ;
product     = atomType, { "?" | "[]" } ;
atomType    = name, [ "<", types, ">" ]
            | "{", [ field, { ",", field } ], "}"
            | "(", type, ",", types, ")"
            | "(", [ types ], ")", "->", type
            | "(", type, ")" ;
types       = type, { ",", type } ;
field       = name, [ "?" ], annotation ;
binding     = name | "_" | "(", binding, ",", binding, { ",", binding }, ")" ;
pattern     = binding | literal | name, ".", name, [ "(", patterns, ")" ]
            | ( "Ok" | "Err" | "Some" ), "(", pattern, ")" ;
patterns    = pattern, { ",", pattern } ;
```

The trailing arrow distinguishes a function type from a tuple. A function type's result extends as far right as possible. Use parentheses to place a function in a union. `Unit` names the unit type. `()` is its value. `T??` is not a type spelling. A wildcard can discard part of a destructuring pattern only when the result-use rules allow it.

### 15.3 Bodies and expressions

```ebnf
block       = "{", { statement }, [ expression ], "}" ;
statement   = "let", binding, [ annotation ], "=", expression, end
            | binding, ( "=" | "+=" | "-=" ), expression, end
            | "return", [ expression ], end
            | expression, end ;
end         = ";" | statementBreak | beforeClosingBrace ;
expression  = lambda | recovery ;
lambda      = ( name | "(", [ names ], ")" ), "=>", ( block | expression ) ;
recovery    = fallback, [ "catch", ( name, block | expression ) ] ;
fallback    = disjunction, [ "??", fallback ] ;
disjunction = conjunction, { "||", conjunction } ;
conjunction = comparison, { "&&", comparison } ;
comparison  = sum, [ ( "==" | "!=" | "<" | ">" | "<=" | ">=" ), sum ] ;
sum         = term, { ( "+" | "-" ), term } ;
term        = prefix, { ( "*" | "/" ), prefix } ;
prefix      = ( "!" | "-" | "try" | "await" ), prefix | postfix ;
postfix     = primary, { ( "." | "?." ), ( name | index ) | call } ;
call        = "(", [ expressions ], ")" ;
expressions = expression, { ",", expression } ;
primary     = literal | name | "(", [ expressions ], ")"
            | "[", [ expressions ], "]" | record | branch | match ;
record      = "{", [ spread, [ ",", fields ] | fields ], "}" ;
spread      = "...", expression ;
fields      = valueField, { ",", valueField } ;
valueField  = name, [ ":", expression ] ;
branch      = "if", expression, block, [ "else", ( branch | block ) ] ;
match       = "match", expression, "{", arm, { ",", arm }, "}" ;
arm         = pattern, "=>", ( block | expression ) ;
literal     = integer | float | string | "true" | "false" | "null" ;
```

Apply the line rules of §6.2 before resolving a tail. A final undelimited expression before the closing brace wins over the statement alternative, including across a trailing newline. In an expression position braces construct a record. After a function signature, branch condition, named catch or closure arrow, braces form a body. Parenthesize a record literal to disambiguate after an arrow. A negative sign is an operator. A tuple index is an unsigned decimal integer. An assignment target must be a writable cell or tuple of distinct writable cells.

### 15.4 Parser aids and exclusions

The source bundle supplies an executable syntax check for the illustrated script forms and invalid examples. It is an aid to review. It deliberately accepts whitespace between declarations and statements liberally. A production parser must enforce line termination, location tracking, lexical validity and contextual restrictions as specified above.

This edition leaves classes, inheritance, macros, unrestricted dynamic evaluation, a public binary ABI, arbitrary multithreading and user-defined operators unspecified. Do not silently accept them in a conforming build. Propose additions with both successful and failing examples and explain the effect on compatibility.

## 16 Jot 0.5 language audit

**Design review · 15 December 2026.** Keep the markup and the 0.5 document format. Fix identity, form ownership and event delivery before expanding the element catalog. Add a local app profile for typed behavior. Test a few new authoring rules separately so an old remote screen keeps its meaning.

### 16.1 The decision in one page

Jot 0.5 already expresses the useful part of a puzzle board in a few lines. This template compiled with two tile records. It preserves the stable tile ID and the numeric index in each button event. A local model can supply the changing tiles and undo history.

```jot
>> document:
  > grid.fixed [cols=3]:
    ~ for (&tiles as $tile, $i):
      > button [key=$tile.id on.press=@pick($tile.id, $i)]: $tile.label <
    ~<
  <
<< document
```

The hardest problem appeared in a two-row form. The compiler kept the keys. A mounted Flutter view reused the editor at the same position after the rows swapped. A different person then had the edited value. The markup can already identify the intended row. Enforce that identity end to end before adding another way to write a list.

| Priority | Decision | Compatibility |
| --- | --- | --- |
| First | Keep a field's state, focus and selection with its key. Remove fields from submitted data when they disappear. | Renderer and runtime work. No new IR field required. |
| First | Suppress disabled activation and give one owner to submit and navigation. | Correct disabled behavior. Warn on ambiguous legacy combinations and reject them in the local profile. |
| First | Specify exactly which validation rules and accessibility semantics a host implements. | Publish host capabilities. Require declared support in local builds. |
| Next | Make compiler and editor profiles explicit. Type-check event names against the host or store contract when available. | Tooling can improve with no wire change. |
| Next | Align checkbox values, choices, null defaults and text length across layers. | Preserve existing meanings for 0.5. Use an opt-in source capability or version a changed payload. |
| Later | Add reusable components and asynchronous boundaries to the local profile. Evaluate new media, slots and styling against real screens. | Keep the remote data contract independent of the local linker. |

### 16.2 What was checked

The baseline is JOTL `230876eccf68c5135417b979b06173fdba4f9dc3` on the existing 0.5 line. The audit used the checkout as read-only input. Flutter tests ran on a separate package copy using Flutter 3.50.1, Dart 3.14.0 and material_ui 1.13.0 on macOS. The API tests use fake responses. The application repositories were untouched.

| Evidence | Observation | Limit |
| --- | --- | --- |
| Upstream compiler fixtures | All 90 matched, consisting of 55 IR documents and 35 diagnostic lists | Agreement with existing expectations |
| Successful fixture trees | 35 of 36 named tags, 39 of 40 allowed tag forms and all 30 listed variant names occur. The missing form is inline `span`. | Presence in IR cannot prove interaction or assistive behavior |
| New compiler inputs | 96 targeted examples. 67 produced IR and 29 were rejected. Six inputs were also compared in document and template-check modes. | The inputs target specific design questions. Counts do not measure a success rate. |
| Existing Flutter checks | 229 passed, including rendering at 390, 820 and 1280 logical pixels, layout, behavior, storefront and mock remote tests | Three Linux-only golden comparisons skipped on macOS |
| Audit widget checks | 18 observations reproduced, including controls and one alternative keyed host | These tests assert today's behavior, including unwanted behavior. A future fix should change the corresponding expectation. |

No installed-device, screen-reader, production-network or cross-platform rendering claim follows from these checks. The findings concern Jot 0.5, its checked compiler and one Flutter implementation. The proposed JotScript and JotKit runtime have separate acceptance criteria.

### 16.3 A field must stay with its person

Load this document, change the first field to "Edited Ada", then swap the two lines without replacing the entire view.

```jot
>> document:
  !> field [key="a" name="a" label="A" value="Ada"]
  !> field [key="b" name="b" label="B" value="Ben"]
<< document
```

| Mount strategy | B after swap | A after swap | Interpretation |
| --- | --- | --- | --- |
| Existing `JotlView` updated in place | Edited Ada | Ben | State followed position despite distinct keys |
| New document with a fresh root key | Ben | Ada | Clean values, but the edit disappeared |
| Test host with `ValueKey(n.attrs['key'])` on each direct sibling | Ben | Edited Ada | The original controller, focus and cursor offset 3 survived |

The alternative host used the existing node renderer in a keyed column. It shows a minimal viable fix for that arrangement. It says nothing yet about keys under flexible wrappers, grids, carousels or virtualized lists. The existing remote view uses a new document key on replacement. It should not be described as reproducing the in-place swap.

**Recommendation.** Use key, element kind and owner identity at the actual sibling reconciliation point, including wrappers. Keep `data.testid` independent. Reject duplicate active sibling keys after expansion and normalization. The compiler accepted literal and loop-generated duplicates. Number `12` and text `"12"` both became key `"12"` while their action arguments remained distinct. Require nonempty String keys in local dynamic lists. Allow separate parents and mutually exclusive active branches to reuse them.

**Regression tests.** Reorder, filter, remove, reinsert and change the kind of a keyed child. Repeat under each layout wrapper. Verify text, caret, composition, focus, draft and action target. Removal must dispose the old state. A different session must never inherit it.

Evidence includes `fields-ab`, `fields-ba`, `key-collision`, `reorder`, `remount` and `keyed-host`. See `flutter/jotl_flutter/lib/src/render.dart` lines 25–38 and 422–430, `widgets/fields.dart` lines 45–68 and `remote/remote.dart` near line 584.

### 16.4 A form needs one source of truth

| Probe | Observed in the current Flutter implementation | Proposed rule |
| --- | --- | --- |
| `form-draft-removed` | After removing B, submit still included `b = "Edited Ben"` alongside A. | Snapshot only active, enabled, named controls at submit time. |
| `same-name` | Two fields named `name` initially yielded Ada. Editing the second changed that same entry to Edited Ben. | One name per active form, unless a group type explicitly defines shared names. |
| `two-events` | One press emitted `submit → save` with the form and then `press → save` with null. The form included an empty required email and a disabled reference. | The form owns submission. Exclude disabled controls in the new profile. Block invalid input. |
| `form-simple` | A button with only `type=submit` emitted one submit. | Teach this shape first. |
| `form-limits` | Number 9 with maximum 6 and text "bad" against a digits-only pattern both reached submit. | Define validation or diagnose unsupported constraints. A visible asterisk is insufficient. |
| `responsive-value` | At width 1280, the IR resolved "Wide" but the newly mounted field displayed "Compact". | Initialize from resolved values where supported. Avoid width-dependent data defaults in local apps. |
| `bind-only` | The document carried a reference. The input began empty. Template mode rejected the binding. | Keep remote initial values and local two-way bindings distinct. |

The current Flutter form stores a map populated during initialization and edits. Its submit method emits that map. The controller initializes from base attributes. See `flutter/jotl_flutter/lib/src/widgets/fields.dart` lines 19–30, 53–84 and 96–202. The older mapping explicitly includes every named field. Excluding a disabled field would change that contract. Handle this with a named profile or negotiated policy.

Use the following pattern for a current remote edit. The service validates the input. An app using the future local profile instead binds an owned draft and handles an action result.

```jot
>> document:
  > form [on.submit=@post("/account/name")]:
    !> field [name="name" label="Name" value=&user.name required]
    > button.primary [type=submit]: Save <
  <
<< document
```

### 16.5 A handler in IR must have a defined effect

- **Disabled controls.** `button-disabled` emitted nothing. `field-press` still emitted `press → edit` through the outer gesture wrapper. Suppress user activation at every applicable layer. Add a negative test for a disabled field inside a pressable parent.
- **Links.** `link-press` emitted an action and opened the path. One gesture can therefore navigate twice if the action also navigates. Warn in the legacy profile and reject competing activation owners locally.
- **Inline spans.** The compiler kept `on.press` on `span`, but tapping its text emitted nothing. An inline link at the same coordinates invoked the link callback. Either provide full interaction semantics or restrict that form. Keep a neutral span for styling and grouping.
- **Roles.** A card with `aria.role="button"` and an action exposed no button flag in the Flutter semantics test. A real icon button labeled Undo exposed the correct flag and name. Prefer semantic controls. Require an accessible name for icon-only actions. Reserve an empty alternative for deliberately decorative images.
- **Unknown names.** `@Undoo` and `@account.rename("Mae")` compiled as names. That flexibility serves open host integrations. An optional host signature catalog can detect a typo without outlawing custom actions. Require a resolved, type-compatible event entry in a linked app.

Check `flutter/jotl_flutter/lib/src/render.dart` lines 25–58, 315–325 and 349–363 and `rich_text.dart` lines 65–100. A semantic flag test is only a starting point for actual keyboard and screen-reader checks.

### 16.6 Which values should change

| Topic | Current evidence | Recommendation |
| --- | --- | --- |
| Checkbox | `value=true` and a boolean from data fail with `invalid-value`. `value="true"` compiles and initializes a checked Flutter box. | Accept booleans in the authoring type for checkboxes. An older target can lower to its tested text representation. Preserve boolean event values. |
| Choice identity | A pipe-delimited options string becomes an array of display strings. A list of `{value, label}` records from data fails. | Keep the short form for simple cases. Prototype stable option values separate from localized labels with an explicit target capability. |
| Null and zero | `{&score \|\| 10}` displays 10 for zero. `{&score == null ? 10 : &score}` displays 0. `??` currently fails. A missing path is still an error. | Preserve old logical operators. Consider null-only `??` in a future template edition and reuse JotScript spelling. Keep missing data diagnostic. |
| Text length | `"A🌊"` produced 3. The current evaluator counts UTF-16 code units. A scalar count would be 2. A decomposed accented letter can have two scalars but one visible character. | Specify units. Preserve the baseline. Use explicit conversion or counting operations when sharing validation across profiles. |
| Arguments | The template compiler emitted a JSON record and a list as arguments. Flutter forwarded the record. The IR guide talks about scalar values and the TypeScript shape permits nested data. | Resolve the documentation gap. Treat structured arguments as opaque typed payloads and prefer an ID for an edit. Avoid an accidental narrowing or a new interpretation of old IR. |
| Expressions | `{&n + 1}` can survive in an unresolved document but fails template validation. | Keep the template subset small. Use `derive next = n + 1` in local code or a computed server value. |

Syntax-only features that the server can resolve entirely to existing values may preserve the same wire format. A new payload shape that a client must interpret needs a capability or version agreement. The source edition and wire decisions should be recorded separately.

### 16.7 Authoring and tooling

The language server calls `compileTemplate` for diagnostics. That is sensible for a server template. The same default makes an unresolved document and the editor disagree on valid input.

| Source | Plain document | Template check | Local app expectation |
| --- | --- | --- | --- |
| `bind=&user.name` | Reference retained | Unsupported | Bind an owned state cell such as `&draftName` |
| `{&n + 1}` | Opaque expression retained | Invalid expression | Compute in JotScript |
| `~ for` with no data supplied | Needs data | Can validate structure | Require a typed list and a stable key for stateful rows |
| `>> script [type=jot]:` | Unsupported | Unsupported | Only enabled by a trusted local build |
| `@Undoo` | Accepted as a host action | Accepted as a host action | Unknown symbol unless explicitly registered |

Configure the profile per project or source root and display it beside diagnostics. An explicit preview may try a different profile. Never infer execution privileges from an untrusted file. A template schema can catch a misspelled path even when sample data has an empty list. The empty-loop probes show that a bad tag is diagnosed while a bad field name can escape detection without an item.

Keep one conventional style for examples. Use named closers on long blocks, anonymous closers on short ones, and formatter support for splitting attributes. Preserve the parser's helpful variant, closer, breakpoint and cell-count diagnostics. Test common mistakes such as spaces around equals and opening a nested block on the same line before loosening those rules. Add an editor fix for each common mistake first.

### 16.8 Coverage of the rulebook

| Rulebook area | Retain | Improve or decide |
| --- | --- | --- |
| §§1–3 · Principles, files and lexical rules | UTF-8, explicit directives, content-safe escapes and comment positions | Teach the three build profiles together. Add consistent formatting and source locations across a script block. |
| §§4–8 · Block, inline, void, items and fences | Distinct forms, plain paragraphs and literal code | Add inline-span coverage. Do not silently upgrade literal item text such as `- [key="a"]` to an attribute. |
| §§9–11 · Text, content models and variants | Limited inline styling, one variant and structural checks | Include escaped mentions, literal dollar amounts and references in examples. Define which inline forms can be interactive. |
| §§12–13 · Attributes and vocabulary | Semantic containers, headings, lists, tables, field types and metadata | Enforce identity, typed events, form rules and accessible controls. Check aliases such as simultaneous `src` and `url`. |
| §§14–15 · Layout and grid | Mobile-first flow, flex, stack, carousel, fixed and wrapping grids | Test text scaling, bidirectional content, narrow placement, oversize children, entirely pinned stacks and reduced motion on each host. |
| §16 · Configuration | Existing replacement precedence for breakpoint maps | Surface the effective map in the editor. Keep app capabilities and theme configuration separate from layout. |
| §§17–18 · Data and control | Server interpolation as literal data, strict path errors, loops and conditions | Type-check local paths, preserve keys after expansion and consider null-only fallback. |
| §§19–20 · Components and generated documents | Both remain open upstream | Keep reusable local components opt-in. Generated remote documents must use the same passive schema and validator. |
| §§21–22 · Targets and diagnostics | Existing IR, Flutter, stable codes and source ranges | Require per-host capability tests and profile-specific diagnostics. Keep frozen 0.4 tooling isolated. |

The upstream change appendix still describes control flow as future work, while §§17–18 and the implementation already support data-driven control flow. The decisions register mentions D44 and D45 in its status range but has no individual rows for them. Clarify these editorial details without guessing their intended contents.

### 16.9 A release sequence

1. **Current implementation.** Add failing behavior tests for keyed reorder, removed fields and disabled activation. Compare every layout wrapper with the keyed control. Keep the current 90 compiler expectations fixed.
2. **Compatible tooling.** Add editor mode selection, warnings for duplicate identity and ambiguous activations, and first-class examples for accessible buttons, checkbox values and form submission. Warn before changing previously accepted behavior.
3. **Next source edition.** Try a boolean checkbox initializer, null-only fallback and typed action signatures. Name the target capabilities. Recompile the same screens to an older reader when the translation is lossless.
4. **Local app preview.** Demonstrate a real edit, recoverable rejection, offline undo, a schema migration and correct input focus on two hosts. Keep choices about new controls, component slots, advanced styling and a default renderer open until the examples expose a need.

For review, start with a dense settings form, a reorderable list and the independent puzzle board. Measure errors, corrections needed and lost input as well as source length. The most useful improvement over 0.5 is a predictable answer to “which value will this control read, update and submit?”

The source bundle includes `audit/inputs.json`, `audit/observed.json`, `audit/coverage.json`, `audit/profile-modes.json`, `audit/jot_audit_test.dart` and `audit/widget-results.json`. Its README gives the reproduction commands and scope of each check.

## 17 Joss, the Jot Style Sheet

**Jot 0.6 preview.** Joss describes presentation. Try it on a trail log that adds two kilometres with each press. Move the distance rule to a shared sheet and change its size at tablet width. The event, the number on screen and the code that computes it stay the same.

### 17.1 One project, four files

The example lives in `examples/trail/`. The four files belong in the same directory.

| File | What it controls |
| --- | --- |
| `jotkit.jd` | Source edition, local profile and style policy |
| `distance.jots` | The pure JotScript calculation |
| `trail.joss` | Rules that views can import |
| `main.jot` | Markup, a local style, state and event handling |

**Project settings.** `edition` is text. Keep the quotes around `"0.6"`. The project's color policy requires named tokens. Its spacing policy warns about literal lengths. See [section 18.2](#182-jotkitjd-and-json-compatibility) for the equivalent JSON file.

```jd
>> jotkit
  edition: "0.6"
  profile: local
  strict: true

  # style
    # tokens [colors: require spacing: warn]
```

**JotScript.** Put this function in `distance.jots`. A double percent line documents the public symbol. Callers import the exported function by name.

```jots
%% Add one two-kilometre loop.
export fn nextDistance(km: Int) -> Int {
  km + 2
}
```

**Joss.** Put these two classes in `trail.joss`. A sheet contains rules directly. The enclosing `>> style:` directive belongs only in a Jot file.

```joss
% Shared only by views that import this file.
.panel [pad=md pad^tablet=lg gap=sm]
.distance [color=accent fontWeight=bold fontSize=lg fontSize^tablet=xl]
```

**Jot.** The `main.jot` screen imports both files. Its action owns the state change. The `compact` class belongs to this screen.

```jot
>> script [type=jot]:
  import { nextDistance } from "./distance.jots"
  state km = 0
  action addLoop() { km = nextDistance(km) }
<< script

>> style [from="./trail.joss"]
>> style:
  .compact [pad=sm]
<< style

>> document:
  > card [class="panel compact"]:
    > heading.2: Trail log <
    > text [class="distance"]: &km km <
    > button.primary [on.press=@addLoop()]: Add a loop <
  < card
<< document
```

With a compatible Jot 0.6 toolchain, run `jot check .` from the example directory. For the compiled web build use `jot build . --target web` with its Rust and Wasm prerequisites. The expected display starts at `0 km`. Two presses produce `2 km` and `4 km`. Resizing alone must never add a loop.

### 17.2 Rules, scope and precedence

A rule names a class with a leading dot, followed by a Jot attribute list. List class names without dots at the use site. Use `>> style [from="./trail.joss"]` to import a shared sheet. A local `>> style:` block uses the same rule grammar and ends with `<< style`. Only the importing view sees those names. Duplicate rule names in one view fail validation.

At a given minimum width, apply the host theme, then classes in their listed order, then classes supplied to public parts through explicit forwarding, then inline properties. The last value at that threshold wins. A parent reaches a nested part only if the intervening component forwards it. The outermost supplying parent wins a conflict on a forwarded part. The element's inline property still has priority for that threshold.

After merging, choose the applicable minimum width closest to the current width for each property. In the trail example, `compact` changes the base padding while `panel` still supplies the tablet padding. With the default tablet threshold the expected values are as follows.

| Width | Card padding | Distance size | Distance color |
| --- | --- | --- | --- |
| 639 | `sm` | `lg` | `accent` |
| 640 | `lg` | `xl` | `accent` |

Try `class="compact panel"` on the card. The base padding becomes `md` because the last class supplies it. To change just the tablet value, add `pad^tablet=sm` directly on the card. To affect a parent-supplied style, expose a named part deliberately and target it with `part.name` on the component invocation.

### 17.3 Safety and compatibility

- A Joss rule can style a supported property such as `color`, `pad` or `fontSize`. It cannot supply identity, accessibility text, bindings, field values or event handlers. Keep them in the view.
- Resolve a relative import within the project. A sheet cannot load a URL, import another file or execute code. The compiler checks even unused rules and should point to the offending file and line.
- The style policy can allow, warn about or require tokens by category. Unknown tokens and unsupported properties fail under every policy. A warning permits an otherwise valid value. A requirement rejects a custom literal.
- Use `.joss` for new sheets. The 0.6 reader also accepts the earlier `.jotstyle` extension. To rename one, update the filename and every explicit import together. Keep legacy 0.5 CSS behavior on its own path.
- A JotKit package can propose a public stylesheet export. Its resolution uses the same explicit export checks as a view or JotScript module. The example here uses only relative imports, so it needs no package resolver.

## 18 JotData and package manifests

**JotData 0.1 core · JotKit manifest rules.** JotData (JD) is a standalone data language. It can describe a project, a game level or an inventory. JD checks structure and references. JotKit adds the rules that make one of those documents a valid project.

### 18.1 Read a JD document

```jd
>> trail
  > loops
    # East [km: 2 open: true]
    # West [km: 3 open: false]
  selected: &loops.East
```

The display name `trail` adds no wrapper. `loops` is an ordered array of two objects. `selected` points to the object labelled `East`. Reordering the objects leaves that selection intact. A reference to `&loops[0]` would follow the first position. A label belongs to the surrounding array and is separate from an object's fields.

| Form | Meaning |
| --- | --- |
| `>> name` | Object root with an optional display name |
| `# name` | Object field in a parent object, or a labelled object item in an array |
| `> name` | Named array in an object. A single `>` can also introduce an array root or a nested anonymous array item |
| `key: value` and `[key: value]` | A field on its own line or in an object header. Duplicate keys in one object fail |
| `\| value` | A scalar or reference at the root, or a value appended to an array |
| `&loops.East` | A link to a concrete value by name. Brackets support positions and quoted names |

Choose tabs or two spaces per level consistently. Indentation establishes ownership. A quoted name can contain punctuation, including a route such as `"/profile"`. Quote strings such as `"007"` or `"0.6"` to preserve their exact values. A bare `007` fails validation. The number `0.6` and the string `"0.6"` are different values. JD 0.1 has no comment syntax. The percent comments in Jot, JotScript and Joss belong to those languages.

A general JD document can begin with a directive such as `>> import [routes: "./routes.jd"]`. The host supplies the available files. The reader resolves paths relative to the importing document and performs no network access. Circular imports and loops of unresolved references fail. Two concrete objects can link to one another. Expanding that graph as ordinary JSON requires breaking the cycle. Even acyclic expansion can lose labels and shared identity.

The source archive includes the full 0.1 specification in `reference/JotData-0.1.md`. **MJD means Minified JotData.** It is a separate format under design. JD 0.1 specifies neither an MJD encoding nor a compact package lock.

### 18.2 jotkit.jd and JSON compatibility

Use **`jotkit.jd` by default** for new projects. Existing `jotkit.json` files remain supported. A project owns one manifest. If both filenames occur in the same directory, report the ambiguity before choosing a profile, checking imports or editing a file. Keep the chosen format on an ordinary edit. A malformed document must surface its error.

The [trail project](#171-one-project-four-files) selects its settings with JD. The following compatibility fixture has the same values. A project that uses this representation saves it as `jotkit.json` in place of `jotkit.jd`.

```json
{
  "edition": "0.6",
  "profile": "local",
  "strict": true,
  "style": {
    "tokens": { "colors": "require", "spacing": "warn" }
  }
}
```

Both readers produce an object for the same project checks. Preserve string types, array order and the distinction between omitted values and explicit nulls. Apply the same rules for edition, profile, strictness, token policy and service paths. Keep project settings separate from `jotl.config.jot` layout settings and any allowed `jot.config.json` profile override.

For this first JotKit manifest profile, require an object root and a plain tree. Reject imports, references and array labels in the JD manifest. This keeps every editable value in one file and makes its JSON representation unambiguous. Ordinary JD files still support those features. A host must validate its own required fields and types after parsing.

### 18.3 Package aliases and workspaces

**Package manager proposal.** A managed project adds a package identity and direct dependencies. The following app calls its scoring dependency `score`. The package's version is independent of the Jot edition and the JD specification.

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

Use `# dependencies` because the aliases are keys of an object. For example, `controls` maps to an object with a `workspace` field. Writing `> dependencies` would produce an array. A plain JSON projection would drop the labels, and JotKit must reject that shape. Two `# score` entries under the same object fail in the JD reader itself.

A virtual workspace uses an ordered array of paths in the input.

```jd
>> jotkit
  edition: "0.6"
  # workspace
    > members
      | apps/scoreboard
      | packages/controls
      | packages/scoring
```

Each member can independently use either supported manifest format. The proposed resolver uses the same normalized dependency graph and the same generated `jot.lock` for equivalent JD and JSON. Reordering members or converting the manifest alone should produce no lock diff. Project commands should update the actual manifest in its original format. A dry run must leave both the manifest and the lock unchanged.

### 18.4 Errors at the right layer

| Input | Where to diagnose it | Useful response |
| --- | --- | --- |
| A repeated inline and stacked field | JD reader | Show the repeated key and both source lines |
| `edition: 0.6` | Manifest validator | Request the text `"0.6"` and preserve the authored number until corrected |
| A link in a project manifest | JotKit's JD profile | Point to the link and request the value directly |
| JD and JSON in one project directory | Project discovery | Name both files and let the author choose which to keep |
| Two packages with one name from different paths | Proposed dependency resolver | Report both origins and the conflicting dependency chains |
| An event in a stylesheet | Joss validator | Report the rule and move the event to a Jot element |
