# JOTL v0.5 Rule Book

**Status: draft v0.5.** This is the authoritative specification of the JOTL language. It merges the v0.5 post-session draft (`spec/drafts/v0.5-post-session.md`, sections 1–8) into the v0.4 rules that still stand (`spec/RULEBOOK-v0.4.md`). Where the draft left a question open, the answer comes from `spec/DECISIONS.md`, cited as (Dn). Sections marked **TBD** are not part of v0.5.

- **Primary target:** Flutter, through the JOTL IR (`spec/IR.md`) and the `jotl_flutter` renderer.
- **Legacy targets:** the HTML compiler and `solid-jotlang` implement v0.4 and are frozen (D2).
- **Primary use case:** a model or a person writes a `.jot` document; the compiler validates it and produces IR; a Flutter app renders the IR natively.

---

## 1. Design principles

1.1. **As simple as Markdown, as structured as XML.** Content uses lightweight sigils; structure uses one consistent bracket grammar.

1.2. **Readable by people and models.** Scannable without highlighting; fewer tokens than the equivalent HTML or JSON widget tree.

1.3. **One sigil, one job.**

1.4. **Nesting follows meaning.** Wrappers exist for semantics or layout, not for styling.

1.5. **Visible entry and exit.** Every structure has an opener and a closer a reader can find without matching names.

1.6. **Variants express kinds; attributes express configuration.** `button.primary` is a kind of button; `size=lg` configures it.

1.7. **Strict and explainable.** Anything the compiler does not understand is a diagnostic with a location and, where possible, the fix. Nothing is silently ignored.

1.8. **The host owns the look.** Documents describe structure and semantic kinds; colours, fonts and shapes come from the host theme (D1).

---

## 2. Files and directives

2.1. A JOTL document is a UTF-8 `.jot` file made of **directives**. A directive starts with `>>` at the start of a line.

2.2. Directives in v0.5:

| Directive | Form | Purpose |
|---|---|---|
| `>> meta [attrs]` | attributes only | Document metadata (`title`, `description`, any other key). May appear more than once; later keys win. |
| `>> style [attrs]` / `>> style [attrs]: { … }` | attributes, optional brace body | CSS for web targets. Kept in the IR as web-only data (D1). |
| `>> config:` … `<<` | body | File-level configuration (§16). At most one. |
| `>> document:` … `<<` | body | The content tree. Exactly one. |

2.3. `>> script`, `>> import`, `>> export`, `>> component` and `>> props` are reserved. The v0.5 front-end reports them as `unsupported-directive` (D12). Any other name is `unknown-directive`.

2.4. A directive with a body ends with `<<` or `<< name` on its own line (`<< document`, `<< config`). A directive with only attributes ends at the end of its attribute list; it takes no closer.

2.5. A `>> style` brace body runs from `{` to the matching `}`, may span lines, and may be followed by `<<` or `<< style`.

2.6. Nothing but directives, blank lines and comments may appear at the top level (`unexpected-content`).

2.7. Conventional order: `meta`, `config`, `style`, `document`.

```jotl
>> meta [title="Lumen" description="Everyday goods"]
>> config:
  breakpoints {
    tablet: 700px
    desktop: 1100px
  }
<<
>> document:
  > heading.1: Hello, world <
<< document
```

---

## 3. Lexical rules

3.1. **Lines and indentation.** The grammar is line-oriented: openers, closers, items and fences are recognised at the start of a line (after indentation). Indentation is not significant but is conventional (two spaces per level).

3.2. **Comments** (D17). `%` starts a comment that runs to the end of the line when it appears:
- as the first non-blank character of a line;
- as the first non-blank character of the content after a `:`;
- after an attribute list, a closer, or a void element;
- anywhere inside an attribute list, outside strings.

Inside running text `%` is literal: `> text: 50% off today <` is plain text. `%{ … %}` is a block comment, allowed in the same positions, may span lines, and does not nest. `\%` is always a literal `%`.

3.3. **Escapes in content.** `\` followed by any ASCII punctuation character produces that character literally (`\*`, `\_`, `` \` ``, `\&`, `\@`, `\$`, `\{`, `\#`, `\<`, `\>`, `\%`, `\-`, `\\`, …). Before any other character the backslash is literal.

3.4. **Strings** (D26). `"…"` or `'…'`. Either may contain the other quote unescaped. Inside an attribute list a string may span lines; newlines are kept. Escapes: `\"`, `\'`, `\\`, `\n`, `\t`, `\uXXXX`, and `\` before punctuation. An unterminated string is `unclosed-string`.

---

## 4. Block elements

4.1. A block element opens with `>`, a tag name, at most one variant (§11), an optional attribute list (§12) and a mandatory `:`.

```jotl
> section [id="hero"]:
  > heading.1: Welcome <
<
```

4.2. **Closers.** A block closes with `<` on its own line, optionally followed by the tag name and variant: `< section`, `< grid.fixed`, `< grid` (D13). A named closer that does not match the innermost open block is `mismatched-closer`. Named closers are recommended for blocks longer than about ten lines.

4.3. **Single-line form.** Content may follow the `:` on the same line and end with whitespace and `<`:

```jotl
> heading.2: Featured <
> placeholder-free-example: <      % an empty block on one line
```

4.4. **Content on the opener line.** Content after `:` without a closing `<` is the first line of the block's content; the block continues on the next lines until its closer.

4.5. **Trailing closer** (D21). Any content line that ends with whitespace followed by `<` closes the enclosing block. A literal trailing `<` is written `\<`. Item lines may not end this way.

4.6. **Missing colon.** `> tag` or `> tag [attrs]` without `:` is `missing-colon`.

4.7. **Bare tags.** A block with no tag name — `> [attrs]:` or `> :` — is a neutral wrapper. It imposes no layout, semantics or styling; every effect comes from its attributes. It accepts the global attributes and the placement attributes of its parent. A bare tag with no attributes and exactly one child is replaced by that child in the IR.

```jotl
> stack:
  !> image [src="hero.jpg" alt="Shelf of ceramics"]
  > [pin=bottom-left pad=lg]:
    > heading.1: Welcome <
  <
<
```

4.8. **Void tags as blocks.** A void tag written as a block (`> image [...]: <`) is `wrong-flavor` (D4).

---

## 5. Inline elements

5.1. An inline element is `/> tag[.variant] [attrs]: content </`, written inside content. It cannot span lines. Inline elements may nest.

5.2. The `:` is mandatory. An empty inline element is `/> tag [attrs]: </` and is the canonical form for inline icons and avatars.

```jotl
> text: Ships tomorrow /> badge.success: In stock </ <
> button.primary: /> icon [name=cart]: </ Add to cart <
```

5.3. An inline opener without its `</` on the same line is `unclosed-inline`. A stray `</` is `unexpected-closer`.

---

## 6. Void elements

6.1. A void element is `!> tag[.variant] [attrs]` on its own line. It has no content and no closer. Only a comment may follow it.

6.2. Void elements appear only where block children are allowed. In running text use the empty inline form (`/> icon [name=star]: </`).

```jotl
!> image [src="/tote.jpg" alt="Canvas tote" ratio=1]
!> divider
!> field [type=email name="email" label="Email" required]
```

---

## 7. Items

7.1. Inside `list`, `links`, `headers` and `entry`, each item is a line starting with `- ` followed by inline content (D23). Items are single-line.

7.2. An item anywhere else is `item-not-allowed`. Any other child of an item container is `invalid-child`.

```jotl
> list.number:
  - Choose a size
  - Add to cart
  - Check out
<
```

---

## 8. Fenced code

8.1. A line starting with ```` ``` ```` opens a fenced code block, optionally followed by a language name; the next line that is exactly ```` ``` ```` (after indentation) closes it. Everything between is kept verbatim, with the fence's indentation removed. Comments, sigils and escapes are not processed inside.

8.2. A fence produces a `codeblock` element. `codeblock` cannot be written as a tag (D16). An unterminated fence is `unclosed-fence`.

---

## 9. Text content

9.1. **Paragraph text.** Content lines of one element are joined with a single space, and whitespace runs collapse (D19). Text lines placed directly in a block container (§13.1) form an implicit paragraph, equivalent to a `text` element.

9.2. **Markdown sigils.**

| Sigil | Equivalent |
|---|---|
| `**text**` | `/> strong: text </` |
| `_text_` | `/> em: text </` |
| `` `text` `` | `/> code: text </` |

`**` and `_` open only before a non-space character and close only after one; `_` must also not touch a letter or digit on its outer side, so `snake_case_name` is plain text. Sigils do not nest inside each other (`**bold _not italic_**` keeps the underscores). References are allowed inside `**` and `_`, not inside backticks.

9.3. **Link shorthand.** `#'text'[url="…"]` or `#"text"[url="…"]` is an inline link. Whitespace between the closing quote and `[` is allowed. Attributes: `url` (required), `title`. The text may contain references.

9.4. **References** (D22). In content and attribute values:

| Form | Meaning |
|---|---|
| `&path` | value from the data context (`&user.name`, `&cart.items`) |
| `$path` | loop item (`$product.price`) |
| `@name` / `@name(args)` | action reference |
| `{expression}` | computed value |

A path is a name followed by any number of `.name` or `.N` segments, where a name is `[a-zA-Z_][a-zA-Z0-9_]*` and `N` is a list index (`&items.0.title`). A sigil must not follow a letter, digit or `_` and must be followed by a letter or `_` (D19), so `R&D`, `ada@example.com` and `$48` are plain text. Rendered with data, references become values (§17); compiled without data, they are carried in the IR unresolved (D22, D37).

9.5. **Structural sigils in text.** Text that begins with `>`, `!>`, `>>` or `<<` (for example after a single-line opener's colon) is `structural-in-text`; escape the sigil to mean it literally.

---

## 10. Content models

Every tag has one content model (D20):

| Model | Holds | Tags |
|---|---|---|
| **inline** | text, inline elements, Markdown, references | `heading`, `text`, `button`, `brand`, inline-only tags |
| **block** | block, void and fenced children, and text lines (as paragraphs) | semantic containers, `flex`, `grid`, `stack`, `carousel`, `card`, `link`, `form`, `table`, bare tags |
| **items** | `-` items only | `list`, `links`, `headers`, `entry` |
| **none** | nothing | void tags |

A block or void element inside an inline-model tag is `block-in-inline`.

---

## 11. Variants

11.1. A variant follows the tag name after a dot: `heading.2`, `button.primary`, `grid.flow`.

11.2. A tag takes **at most one** variant (D6). `button.primary.lg` is `too-many-variants`; write `> button.primary [size=lg]:`.

11.3. Each tag lists its variants and its default (D27). The default applies when no variant is written. An unlisted variant is `unknown-variant`.

---

## 12. Attributes

12.1. **Syntax.** An attribute list is `[ … ]` after the tag and variant. Entries are separated by whitespace, including newlines. Each entry is one of:
- `key=value`
- `key` alone, meaning `key=true`
- `key^bp=value`, a responsive override (§12.5)

12.2. **Keys.** A key is a name, or a namespace and a name joined by a dot (§12.4). A name is `[a-zA-Z_][a-zA-Z0-9_-]*`. Repeating a key, or a key and breakpoint pair, is `duplicate-attribute`.

12.3. **Values.**

| Kind | Examples |
|---|---|
| string | `"Canvas tote"`, `'It''s'` (quoted; required for spaces and punctuation) |
| number | `3`, `29.99`, `-1` |
| boolean | `true`, `false`, or the bare key |
| identifier | `row`, `primary`, `top-left` — a string literal, never a reference |
| length | `16px`, `1.5rem` (1 rem = 16 px) |
| duration | `5s`, `300ms` |
| range | `2->4`, `250px->400px` |
| reference | `&user.name`, `$product.id` |
| action | `@addToCart`, `@addToCart($product.id, 1)` |
| expression | `{&count > 0}`, `{&user.nickname \|\| "Guest"}` |

Any other unquoted text is `invalid-value` with the hint to quote it. Whether a value fits an attribute (`gap=banana`) is checked against the tag's vocabulary (§13).

12.4. **Namespaces.** `data.*` (custom metadata; any name; string, number or boolean), `on.*` (events; value is an action), `aria.*` (accessibility: `label`, `role`, `pressed`, `live`, `hidden`, `expanded`). An unknown `on.*` or `aria.*` name is `unknown-attribute`.

12.5. **Responsive overrides** (D5). `key^bp=value` overrides `key` from the breakpoint upward (mobile-first). `bp` is a configured breakpoint name (§16) or a pixel length (`768px`). The override needs no base value; without one the tag's default applies below the breakpoint.

```jotl
> grid.flow [cols=1 cols^tablet=2 cols^desktop=4 gap=sm gap^desktop=md]:
```

- Implicit overrides (`^768px=2`) and parenthesised breakpoints (`^(768px)`) are `legacy-syntax`.
- An unknown name is `unknown-breakpoint`; there is no built-in `mobile` (the base value is the mobile value).
- Overrides are not allowed on `id`, `key`, `name`, `type`, `url`, `bind`, `on.*`, `data.*` or `aria.*` (`not-responsive`).

12.6. **Global attributes** (D28). Every element accepts `id`, `key`, `class` (web-only), `data.*`, `aria.*` and `on.press`. A child also accepts its parent's placement attributes:

| Parent | Child attributes |
|---|---|
| `grid.fixed` | `col`, `row`, `area`, `span` |
| `grid.flow` | `span` (`place` is not yet supported, D8) |
| `flex` | `grow` |
| `stack` | `pin` |

12.7. **Spacing values.** Attributes of kind *space* take a token or a length. Tokens: `none` (0), `xs` (4), `sm` (8), `md` (16), `lg` (24), `xl` (32), `xxl` (48) logical pixels by default; the host theme may rescale them.

---

## 13. Tag vocabulary

Attributes listed per tag are in addition to the global ones (§12.6). "Required" attributes must be present.

### 13.1 Semantic containers — model **block**, vertical flow (§14.1)

| Tag | Purpose | Attributes |
|---|---|---|
| `section`, `article`, `aside`, `header`, `footer`, `main` | semantic regions | `gap`, `pad`, `align` |
| `nav` | navigation region; usually holds `brand` and `links` | `gap`, `pad`, `align` |
| `brand` | brand mark inside `nav` (model **inline**) | — |
| `links` | navigation links (model **items**) | `gap` |

`align` on a container: `start`, `center`, `end`, `stretch` (cross-axis; default `stretch`).

### 13.2 Content

| Tag | Model | Variants (default first) | Attributes |
|---|---|---|---|
| `heading` | inline | `1` … `6` | `align` (`start`/`center`/`end`) |
| `text` | inline | `body`, `lead`, `muted`, `caption` | `align` |
| `list` | items | `bullet`, `number`, `none` | `gap` |
| `codeblock` | — | — | produced by fences only (§8) |

### 13.3 Layout — model **block** (§14, §15)

| Tag | Variants | Attributes |
|---|---|---|
| `flex` | — | `dir` (`col`/`row`, default `col`), `gap`, `justify` (`start`/`center`/`end`/`between`/`around`/`evenly`), `align` (`start`/`center`/`end`/`stretch`), `wrap` (boolean), `pad` |
| `grid` | `fixed`, `flow` | see §15 |
| `stack` | — | `align` (positions, D9), `pad` |
| `carousel` | (default: free scroll), `snap`, `slideshow`, `paged` | `gap`, `auto`, `interval`, `controls`, `indicators`, `loop`, `item-width` |

### 13.4 Interactive

| Tag | Model | Variants | Attributes |
|---|---|---|---|
| `button` | inline | `secondary`, `primary`, `ghost`, `danger` | `size` (`sm`/`md`/`lg`), `type` (`button`/`submit`/`reset`), `disabled` |
| `link` | block | — | `url` (required), `title` |
| `form` | block | — | `gap`, `on.submit` |
| `field` | none (void) | — | `type`, `name`, `label`, `placeholder`, `value`, `required`, `disabled`, `readonly`, `rows`, `min`, `max`, `step`, `pattern`, `help`, `options`, `bind`, `on.change`, `on.input`, `on.focus`, `on.blur` |

`field` types (D24): `text` (default), `email`, `password`, `number`, `date`, `checkbox`, `radio`, `textarea`, `select`, `search`, `tel`, `url`. `select` takes `options="Small | Medium | Large"`. `bind` must be a `&` reference.

A `button` with `type=submit` inside a `form` triggers the form's `on.submit`.

### 13.5 Grouping

| Tag | Model | Variants | Attributes |
|---|---|---|---|
| `card` | block | `elevated`, `bordered`, `flat` | `gap`, `pad`, `align` |
| bare tag | block | — | `gap`, `pad`, `align` |

### 13.6 Tables (D7)

| Tag | Model | Notes |
|---|---|---|
| `table` | block | children: at most one `headers` (first), then `entry` rows |
| `headers` | items | header cells |
| `entry` | items | data cells; same count as `headers` |

### 13.7 Media and small elements

| Tag | Forms | Variants | Attributes |
|---|---|---|---|
| `image` | void | — | `src` (required; `url` is an alias), `alt`, `ratio` (number or `"W:H"`), `fit` (`cover`/`contain`/`fill`), `width`, `height` |
| `icon` | void, inline | — | `name` (required), `size` |
| `avatar` | void, inline | — | `src`, `name` (initials fallback), `size` |
| `badge` | inline | `neutral`, `info`, `success`, `warning`, `danger` | — |
| `time` | inline | — | `value` (ISO 8601) |
| `break` | void, inline | — | — |
| `divider` | void | — | — |
| `spacer` | void | — | `size` (space value) |

### 13.8 Inline-only tags

| Tag | Equivalent | Attributes |
|---|---|---|
| `strong` | `**…**` | — |
| `em` | `_…_` | — |
| `code` | `` `…` `` | — |
| `span` | neutral inline wrapper | — |
| `link` (inline) | `#'…'[url]` | `url` (required), `title` |

### 13.9 Not in v0.5

- `video`, `audio`, `details`, `summary`, `dialog` are TBD in the draft: `not-yet-specified`.
- Lowercase unknown tags: `unknown-tag` (D11).
- Capitalized tags (components, §19): `component-unsupported`.
- v0.4 tags `group`, `row`, `columns`, `block`, `stack` (the v0.4 vertical meaning changed): `group`, `row`, `columns` and `block` are `legacy-syntax` with the replacement; `stack` is valid with its v0.5 meaning (§14.3).

---

## 14. Layout system

14.1. **Default flow.** Semantic containers, `card`, `form`, `link` and bare tags stack their children vertically. Semantic containers, `card` and `form` use the theme's flow gap unless `gap` is set; bare tags use no gap.

14.2. **`flex`.** One-dimensional layout. `dir=col` (default) or `dir=row`. `justify` distributes along the main axis; `align` aligns on the cross axis; `wrap` lets a row wrap. A child's `grow=N` gives it N shares of the free main-axis space.

```jotl
> flex [dir=col dir^desktop=row gap=md align=center]:
  > heading.2: Spring collection <
  > button.primary [on.press=@shopSpring]: Shop now <
<
```

14.3. **`stack`.** Children overlap on the z-axis, first child at the back. `align` on the stack positions children; a child's `pin` overrides it, and `pin=fill` stretches the child over the stack. The stack is as large as its children without `pin`; a pinned child is as wide as its content, at most the stack (D9).

14.4. **`carousel`.** Horizontally scrollable children (D10).

| Variant | Behaviour |
|---|---|
| (none) | free horizontal scroll |
| `snap` | scroll snaps to the start of each item |
| `slideshow` | one item at the full width; controls, swipes, indicators or `auto` advance it |
| `paged` | scrolls a full page of items at a time |

Items size to their content up to 85 % of the carousel width, or exactly `item-width`; every item takes the height of the tallest. `auto` advances every `interval` (default `5s`); `loop` wraps at the end; `controls` shows previous and next buttons; `indicators` shows position dots.

---

## 15. Grid system

### 15.1 `grid.fixed` (the default for `grid`)

Attributes: `cols`, `rows`, `areas`, `gap`, `gap-row`, `gap-col`, `fill`, `pad`.

**Tracks.** `cols` and `rows` take a track list, tracks separated by `|`, or an integer `N` meaning `flex..N`:

| Track | Behaviour |
|---|---|
| `fixed SIZE` | exactly SIZE |
| `fixed MIN->MAX` | MAX when space allows, shrinking toward MIN before anything overflows; never larger than MAX (D8a) |
| `flex` | a share of the remaining space; content larger than the track scrolls (D8b) |
| `flex N` | N shares of the remaining space |
| `flex MIN->MAX` | a share of the remaining space, kept between MIN and MAX |
| `auto` | the size of its content |
| `auto max SIZE` | the size of its content, at most SIZE |

`..N` after any track repeats it N times: `fixed 120px..5`, `flex..3`, `fixed 100px->500px..5`. Sizes are pixel lengths or rem. Missing `cols` means one `flex` column; rows not listed are `auto` (D8h).

**Areas.** `areas` is a multi-line string, one line per row, cells separated by spaces. `.` is an empty cell. Each name must cover a rectangle; the number of lines must match `rows` and the number of cells must match `cols` when those are given; otherwise missing tracks default to `auto` rows and `flex` columns (D8f).

```jotl
> grid.fixed [
    cols="fixed 250px | flex"
    rows="fixed 60px | flex | fixed 80px"
    areas="
      nav header
      nav main
      nav footer
    "
    fill=viewport
  ]:
  > nav [area=nav]: … <
  > header [area=header]: … <
  > main [area=main]: … <
  > footer [area=footer]: … <
< grid.fixed
```

**Placement** on children: `col=N`, `col=N->M`, `row=N`, `row=N->M` (1-based, inclusive: `col=2->4` covers columns 2, 3 and 4), `area=NAME`, `span=N` (columns from the automatic position) or `span=full`. Children without placement fill the next free cells row by row. A `col` placement beyond the largest column count at any breakpoint is `placement-out-of-range`; at a width where the grid has fewer columns, the placement is clamped to the last column (D32). An `area` not in `areas` is `unknown-area`.

### 15.2 `grid.flow`

Items flow in source order and wrap into rows. Attributes: `cols`, `rows`, `gap`, `gap-row`, `gap-col`, `fill`, `pad`.

| `cols` | Meaning |
|---|---|
| `"fit SIZE"` | as many items at least SIZE wide as fit; items stretch to fill the row |
| `"fit MIN->MAX"` | as above, items at most MAX wide; spare space stays at the end (D8g) |
| `"fit SIZE max N"` | as many as fit, at most N per row |
| `N` | at most N per row, fewer when items would be narrower than the theme minimum (160 px) (D8c) |
| `"N MIN"` | at most N per row, fewer when items would be narrower than MIN |

`rows` optionally fixes item height: `"fixed SIZE"` or `auto` (default). Items in one row share the height of the tallest. Children accept `span=N` and `span=full`; `place` is not yet supported (D8e).

### 15.3 Container size and spacing

`fill` sets the grid's height (D8d): `viewport`, `parent`, `SIZE`, `MIN->MAX`, or `"SIZE max"`. `gap` sets both gaps; `gap-row` and `gap-col` override one axis. Both grid variants cannot be mixed in one grid; nest them instead.

---

## 16. Configuration

16.1. `>> config:` holds sections of `key: value` pairs in braces. v0.5 defines one section:

```jotl
>> config:
  breakpoints {
    tablet: 768px
    desktop: 1200px
    wide: 1600px
  }
<<
```

16.2. **Breakpoints** are mobile-first thresholds in pixels. A name applies from its threshold upward until a larger breakpoint overrides it. Names follow the attribute-name pattern.

16.3. **Defaults:** `tablet` 640px, `desktop` 1024px, `wide` 1440px.

16.4. **Levels** (D15). Built-in defaults, then the project's `jotl.config.jot`, then the file's `>> config:`. A level that declares `breakpoints` replaces the inherited set. The CLI finds `jotl.config.jot` by walking up from the source file; it may contain only a `>> config:` directive.

16.5. Unknown sections, non-pixel values and duplicate names are errors (`invalid-config`).

16.6. Theme tokens, component registrations and build options are **TBD**.

---

## 17. Data and references

A document can be a **template**: the server renders it with data for each request and sends plain IR to the app (D37). The app never sees references, loops or conditions, only their results. There is no client-side script.

17.1. **Rendering.** `compileTemplate(source).render(data)` (or `jotl compile --target ir --data data.json`) resolves every reference, expression, `~ for` and `~ if`, then validates the result like any other document. The template is checked once without data (§17.7); each render checks only what depends on the data. Compiled without data, references stay unresolved (D22) and control flow is `needs-data`.

17.2. **Data references** (D33). `&path` reads the data object passed to `render`: `&user.name`, `&items.0.title`. Only the data's own fields are visible. `.length` gives the size of a list or text.

- A missing field is `unresolved-reference`, with the closest field name as a hint.
- `null` renders as empty text. An attribute whose value is `null` is left out, as if it were not written.
- A list or object where text goes is `invalid-value`; loop over a list with `~ for` and reference an object's fields.
- **Values are never parsed as markup.** A string from the data becomes one text run or one attribute value, whatever it contains: `> button [...]: x <`, `**bold**`, `&secret` and `<<` all stay literal text.

17.3. **Values in attributes.** An attribute may take a reference or expression wherever it takes a value, except `bind` (§17.6). The value from the data must suit the attribute: a number or a numeric string for a number (`cols=&layout.columns`), a token such as `"md"` or `"12px"` for spacing and lengths, `true`/`false` for a boolean. Anything else is `invalid-value` at the reference.

17.4. **Expressions** (D36). `{…}` in content or as an attribute value, and the condition of `~ if (…)`:

| Form | Meaning |
|---|---|
| `"text"`, `'text'`, `3`, `-2.5`, `true`, `false`, `null` | literals |
| `&path`, `$path` | references |
| `!a` | not |
| `a && b`, `a \|\| b` | and, or; the result is the deciding value, so `{&user.nickname \|\| "Guest"}` gives a default |
| `a == b`, `a != b` | strict equality: `3 == "3"` is false |
| `a < b`, `a <= b`, `a > b`, `a >= b` | between two numbers or two texts; anything else is an error |
| `cond ? a : b` | choice; only the chosen side is evaluated |
| `( … )` | grouping |

Precedence, loosest first: `? :`, `||`, `&&`, comparisons (which do not chain), `!`. **Falsy** values are `false`, `null`, `0`, `""` and the empty list; everything else is truthy. There are no function calls and no arithmetic: the server's data loader formats and computes values (`"priceLabel": "$48"`), which keeps templates declarative and safe to send to models. A value shown as text is written as JSON would write it (`true`, `3`).

17.5. **Actions.** `@name` and `@name(args)` in `on.*` attributes and inline in text (§9.4). Arguments are literals, references or expressions; references are resolved when rendered, so `@post("/cart/add", $product.id)` reaches the app as `{"action": "post", "args": ["/cart/add", "tote"]}`. The following names are **built in** (D38): the app performs them without host code, and their arguments are checked at compile time and again with the rendered values.

| Action | Arguments | The app |
|---|---|---|
| `@navigate(path)` | a path on the same server: starts with `/`, not `//` | fetches and pushes that screen |
| `@back` | none | pops the current screen |
| `@reload` | none | fetches the current screen again |
| `@open(url)` | an `https:`, `http:`, `mailto:` or `tel:` URL | passes it to the host (`onLink`), which may open a browser |
| `@post(path, …args)` | a path, then any values | POSTs `{"args": [...], "form": {...}}` to the path; `form` holds the field values when the action is a form's `on.submit` (D39) |

Any other name is a **host action**: the app hands it to the host's `onEvent` handler, as in G1. A wrong number of arguments, a destination on another host or a `javascript:` URL is `invalid-action`.

17.6. **`bind`** is client-side state and is not supported in a template (`not-yet-supported`). Set a field's initial value with `value=&path`; a form sends its field values with `@post` (D39).

17.7. **Checking a template.** Without data, the compiler checks every branch of every `~ if` and every loop body once, so a typo in a branch the data rarely takes is still found. It reports unknown tags and attributes, `$` names used outside their loop, malformed expressions and built-in actions with literal arguments. Whether a path exists, and whether a value suits its attribute, is checked when rendered. `jotl check FILE --template` runs this check; `jotl check FILE --data data.json` renders.

## 18. Control flow

18.1. Control-flow lines start with `~` at the start of a line (after indentation) and may appear wherever block children or `-` items may appear. They nest with elements in both directions but must be closed inside the element that contains them.

18.2. **Loops** (D34).

```jot
> grid.flow [cols=3]:
  ~ for (&products as $product, $index):
    > card [on.press=@navigate($product.path)]:
      > heading.3: $product.name <
      > text: {$index}. $product.priceLabel <
    <
  ~<
<
```

The body repeats once per item of the list, in order. `$product` is the item and the optional `$index` its 0-based position; both exist only inside the body. A `$` name used elsewhere is `unknown-variable`; an inner loop that reuses an outer name is `shadowed-variable`. The list is a data reference or a loop variable's field (`~ for ($group.items as $item):`). A `null` list repeats nothing; anything else that is not a list is `invalid-value`.

18.3. **Conditionals** (D35).

```jot
~ if (&cart.count == 0):
  > text: Your cart is empty. <
~ else if (&cart.count == 1):
  > text: One item. <
~ else:
  > text: &cart.count items. <
~<
```

The first branch whose condition is truthy (§17.4) is rendered; `~ else:` must come last and is optional.

18.4. **Syntax.** The list or condition is in parentheses and the header ends with `:`. `~<` closes the nearest open `~ for` or `~ if`. Errors: `~ for (&a in $b)` (`invalid-syntax`; JOTL uses `as`), a missing `:` (`missing-colon`), `~ else` without an open `~ if` or after `~ else` (`unexpected-closer`, `invalid-syntax`), an element closed while a `~` block inside it is still open (`unclosed-control`), and any other word after `~` (`invalid-syntax`). `~ async` is reserved (`not-yet-supported`): load data on the server before rendering.

## 19. Components — **TBD**

Any `.jot` file importable as a component, with attributes as props. Not designed: prop declarations, slots, lifecycle, styling scope.

## 20. AI generation — **TBD**

Planned for G3: an "AI-safe" profile, a vocabulary reference generated from the compiler's data, diagnostics shaped for retry, and an evaluation of validity and token cost.

## 21. Targets

| Target | Input | Output | Status |
|---|---|---|---|
| `ir` | v0.5 | JOTL IR JSON (`spec/IR.md`) | primary |
| `flutter-dart` | v0.5 | a Dart widget that embeds the IR and renders it with `jotl_flutter` | primary |
| `html` | v0.4 | HTML + runtime (`spec/ELEMENT_MAPPING_HTML.md`) | legacy, frozen |
| `solid-jotlang` | v0.4 | Solid TSX | legacy, frozen |

Flutter widget mapping: `spec/ELEMENT_MAPPING_FLUTTER.md`.

---

## 22. Diagnostics

22.1. Every problem is reported with a code, a severity (`error`, `warning`, `info`), a message, a 1-based start and end position, and where possible a `hint` with the fix. A document with errors produces no IR.

22.2. Codes:

| Code | Meaning |
|---|---|
| `unexpected-content` | text outside a directive |
| `unknown-directive` / `unsupported-directive` | directive name not in v0.5 / reserved (§2.3) |
| `missing-document` / `duplicate-directive` | no `>> document:` / a second `document` or `config` |
| `missing-colon` | opener without `:` |
| `invalid-syntax` | other malformed syntax: a stray token in an attribute list, spaces around `=`, a missing variant name after `.` |
| `unclosed-block` / `unclosed-directive` / `unclosed-inline` / `unclosed-string` / `unclosed-attributes` / `unclosed-fence` / `unclosed-comment` | something opened is never closed |
| `unexpected-closer` / `mismatched-closer` | closer with nothing open / naming the wrong element |
| `structural-in-text` | text starting with a structural sigil (§9.5) |
| `unknown-tag` / `component-unsupported` / `not-yet-specified` / `not-yet-supported` | vocabulary and feature gaps (§13.9, §17.6, §18.4) |
| `wrong-flavor` | tag used as block, inline or void where it is not one |
| `unknown-variant` / `too-many-variants` | §11 |
| `unknown-attribute` / `duplicate-attribute` / `missing-attribute` / `invalid-value` | §12 |
| `unknown-breakpoint` / `not-responsive` | §12.5 |
| `legacy-syntax` | a v0.4 form, with the v0.5 replacement (D2) |
| `block-in-inline` / `item-not-allowed` / `invalid-child` | content-model violations (§7, §10) |
| `unknown-area` / `invalid-areas` / `placement-out-of-range` | grid errors (§15); a malformed track is `invalid-value` |
| `cell-count` | table row with a different number of cells from `headers` |
| `invalid-config` | §16 |
| `unresolved-reference` / `unknown-variable` / `shadowed-variable` | a path not in the data / a `$` name outside its loop / a loop reusing an outer name (§17–§18) |
| `invalid-expression` | §17.4 |
| `invalid-action` | a built-in action with the wrong arguments (§17.5) |
| `needs-data` / `unclosed-control` | control flow compiled without data / a `~` block not closed with `~<` (§18) |

22.3. `jotl check FILE --json` prints the diagnostics as JSON; the exit code is 1 when any error is present. `--template` checks a server template without data and `--data FILE.json` checks it rendered (§17.7).

---

## Appendix A — changes from v0.4

- Event, data and accessibility attributes use dot namespaces: `on.press`, `data.testid`, `aria.label`.
- Responsive overrides: explicit `attr^name=value` with configurable named breakpoints; implicit and parenthesised forms removed.
- Layout: `flex`, `grid.fixed`, `grid.flow`, `stack` (now z-axis), `carousel`; `group`, `row` (layout), `block` removed; bare tags added.
- Tables: `headers` and `entry` replace `columns` and `row`; header items are plain cells.
- One variant per tag; button size is `size=`.
- `>> config:` and `jotl.config.jot`.
- `%` inside running text is literal (D17); multi-line strings use ordinary quotes (D26).
- `>> component`, `>> props`, `>> script`, `>> import` and `~` control flow are not part of v0.5; they return with G2 and §19.
