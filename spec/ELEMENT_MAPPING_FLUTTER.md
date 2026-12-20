# Element mapping — Flutter

How `jotl_flutter` renders each IR node. The IR is described in [IR.md](./IR.md); the rules behind each choice are in [RULEBOOK.md](./RULEBOOK.md) and [DECISIONS.md](./DECISIONS.md). Source: `flutter/jotl_flutter/lib/src/render.dart` and `lib/src/widgets/`.

Colours, fonts and shapes come from the host app's `ThemeData` (D1). Layout constants the spec leaves open live in `JotlTheme`.

## Shared behaviour (every node, D28)

| IR | Flutter |
|---|---|
| `on.press` | Buttons and links call it on tap; any other element is wrapped in a `GestureDetector` with a click cursor. The host receives a `JotlEvent` (`event`, `action.name`, `action.args`, `node`, `value`) through `JotlView.onEvent`. |
| `aria.label`, `aria.pressed`, `aria.expanded`, `aria.live` | `Semantics(container: true, label, toggled, expanded, liveRegion)` around the element; on a `button` they go inside the button's own semantics node, and `aria.label` replaces the text as its name (`excludeSemantics`), like `aria-label` on the web |
| `aria.hidden=true` | `ExcludeSemantics` |
| `data.testid` | `KeyedSubtree(key: ValueKey<String>(testid))`, so tests can use `find.byKey(ValueKey('…'))` |
| other `data.*` | available on `JotlNode.data`; not rendered |
| `class`, `>> style` | ignored (web-only, D1) |
| unknown tag | in debug builds, an outlined box naming the tag; in release builds (`JotlTheme.markUnsupported: false`), its children, or its text, or nothing (D41) |

**Responsive values.** `JotlNode.attr(key, width)` returns the last override whose `min` ≤ width, else the base value. The width is `JotlView.width` if given, else `MediaQuery.sizeOf(context).width`.

## Containers

| Tag | Widget | Attributes |
|---|---|---|
| `section`, `article`, `aside`, `header`, `footer`, `main`, `nav` | `Column(mainAxisSize: min, crossAxisAlignment: stretch, spacing: theme.flowGap)` | `gap` (default `flowGap`, 16), `pad`, `align` (cross-axis) |
| bare (`> [ … ]:`) | same `Column`, gap 0 | `gap`, `pad`, `align` |
| `card` | `Card` (`.elevated`, elevation 1), `Card.outlined` (`.bordered`), `Card.filled` (`.flat`), content in a `Column` | `pad` (default `cardPadding`, 16), `gap` (default 12) |
| `form` | `JotlForm` (collects field values) around the container `Column` | `on.submit` receives `{name: value}` for every named field |
| `link` (block) | `Semantics(link)` + `GestureDetector` around a `Column` | `url` → `JotlView.onLink(url, node)` |

## Text

| Tag | Widget | Notes |
|---|---|---|
| `heading.1` … `.6` | `Text.rich` in `Semantics(header: true)` | `headlineLarge`, `headlineMedium`, `headlineSmall`, `titleLarge`, `titleMedium`, `titleSmall`; `align` → `TextAlign` |
| `text` (`.body`, `.lead`, `.muted`, `.caption`) | `Text.rich` | `.body` `bodyLarge`; `.lead` `titleMedium` at 18 px, regular weight; `.muted` `bodyLarge` and `.caption` `bodySmall`, both in `onSurfaceVariant` |
| `brand` | `Text.rich` | `titleLarge`, bold |
| `list` (`.bullet`, `.number`, `.none`) | `Column` of `Row(marker, Expanded(Text.rich))` | `gap` (default 4) |
| `links` | `Wrap` of rich text items | `gap` (default 16) |
| `codeblock` | `Container` with `surfaceContainerHighest`, horizontally scrollable `Text` | `monospace` font |
| `table` / `headers` / `entry` | `Table` with inner horizontal borders; the header row is tinted | cells are rich text; short rows are padded with empty cells |

### Inline spans (inside `Text.rich`)

| IR | Span |
|---|---|
| string | `TextSpan` |
| `strong`, `em` | `TextSpan` with `FontWeight.w700`, `FontStyle.italic` |
| `code` | `TextSpan` in `monospace` on a tinted background |
| `link` | primary-coloured, underlined `TextSpan`s with a tap recognizer on every text leaf → `onLink(url)` |
| `badge` | `WidgetSpan(JotlBadge)`: a rounded label; `.neutral`, `.info`, `.success`, `.warning`, `.danger` pick container colours |
| `icon`, `avatar` | `WidgetSpan` with the inline sizes |
| `time` | its content, or the `value` attribute when empty |
| `break` | `"\n"` |
| reference, action, expression | their source text (`&user.name`), until G2 (D22) |

## Layout

| Tag | Widget | Notes |
|---|---|---|
| `flex [dir=col]` | `Column(mainAxisSize: min)` | `justify` → `MainAxisAlignment`; `align` → `CrossAxisAlignment` (default stretch); `grow` children become `Expanded(flex: grow × 100)` when the column's height is bounded |
| `flex [dir=row]` | `Row` | children share the width through `Flexible`, except buttons, icons, avatars, spacers, badges and flex groups made only of those, which keep their natural width; `grow` → `Expanded`; `align=stretch` (default) wraps the row in `IntrinsicHeight` so children share the tallest height |
| `flex [dir=row wrap=true]` | `Wrap(spacing: gap, runSpacing: gap)` | `justify` → `WrapAlignment` |
| `grid.fixed` | `JotlFixedGrid` (custom render object, D31) | tracks: `fixed`, `fixed MIN->MAX` (shrinks toward MIN before overflowing, D8a), `flex N` (weighted, clamped to its range), `auto`, `auto max`; rows default to `auto`; `areas`, `col`/`row` placement and `span`; with a bounded `fill`, `flex` rows share the height and their cells scroll (D8b); placements beyond the current column count are clamped (D32) |
| `grid.flow` | `JotlFlowGrid` (custom render object) | `cols=N` reduces N while items would be narrower than `theme.minFlowItemWidth` (160) or `"N MIN"`'s MIN (D8c); `fit MIN->MAX` keeps items in range with spare space at the row end (D8g); `span`; equal heights per row; `rows="fixed SIZE"` |
| `fill` (grids) | `viewport` → the `MediaQuery` height; `parent` → the incoming max height, or content height when unbounded; `SIZE`, `MIN->MAX`, `"SIZE max"` → constraints on the grid's height (D8d) |
| `stack` | `Stack` | the unpinned children set the size; `align` positions them (default top-left); `pin=POSITION` → `Positioned` + `Align` + `IntrinsicWidth`, inset by `pad`, so a pinned child is as wide as its content (at most the stack), like an absolutely positioned box on the web; `pin=fill` → `Positioned.fill` (D9) |
| `carousel` | `Scrollable` + a horizontal viewport + `_CarouselRow` | items size to their content, capped at `theme.carouselItemFraction` (85 %) of the carousel width, or exactly `item-width`; all items take the tallest height (D10) |
| `carousel.snap` | same, with physics that settle on the nearest item start | |
| `carousel.paged` | same, with `PageScrollPhysics` (a page is the carousel width) | |
| `carousel.slideshow` | `_Slides`: every slide is laid out at full width and the tallest height; only the current slide paints, receives taps and appears in semantics; swipe to change | |
| carousel `controls`, `indicators` | a bar under the items: previous and next `IconButton`s around the position dots | `auto` + `interval` advance with a timer; `loop` wraps |

## Interactive

| Tag | Widget | Notes |
|---|---|---|
| `button.secondary` (default) | `OutlinedButton` | `size=sm\|md\|lg` sets padding and minimum height (32, 40, 52); `disabled` |
| `button.primary` | `FilledButton` | |
| `button.ghost` | `TextButton` | |
| `button.danger` | `FilledButton` in `error` / `onError` | |
| `button [type=submit]` | as its variant; inside a `form` it also submits the form | |
| `field [type=text\|email\|password\|number\|tel\|url\|search]` | `TextField` with `OutlineInputBorder` | `label` (with ` *` when `required`), `placeholder` → hint, `help` → helper text, `value`, `readonly`, `disabled`; `search` adds a search icon |
| `field [type=textarea]` | multi-line `TextField` | `rows` (default 3) |
| `field [type=date]` | read-only `TextField` opening `showDatePicker` | |
| `field [type=select]` | `DropdownMenu` | `options` |
| `field [type=radio]` | `RadioGroup` of `RadioListTile`s under the label | `options` |
| `field [type=checkbox]` | `CheckboxListTile` (control first) | `help` → subtitle |
| field events | `on.input` per keystroke, `on.change` on submit or selection, `on.focus`, `on.blur` | |

## Media and small elements

| Tag | Widget | Notes |
|---|---|---|
| `image` | `JotlView.imageBuilder(context, src, node)` if given; else `Image.network` for `http(s)` sources; else a placeholder | `ratio` → `AspectRatio` (default 16:9 when neither `ratio` nor `height` is given); `width`, `height`; `fit` (`cover` default, `contain`, `fill`); `alt` → semantics label |
| `icon` | `Icon` | `name` → `JotlView.iconResolver(name)` first, then a built-in table (`add`, `arrow-left`, `arrow-right`, `bag`, `bell`, `calendar`, `cart`, `check`, `chevron-*`, `close`, `delete`, `download`, `edit`, `error`, `eye`, `filter`, `gift`, `heart`, `home`, `info`, `leaf`, `location`, `lock`, `mail`, `menu`, `minus`, `pause`, `phone`, `play`, `plus`, `refresh`, `search`, `settings`, `share`, `sort`, `star`, `star-outline`, `tag`, `trash`, `truck`, `upload`, `user`, `warning`); `size` `sm` 16, `md` 20, `lg` 28 or a length |
| `avatar` | `CircleAvatar`-style clip of `imageBuilder(src)`, or initials from `name` | `size` |
| `divider` | `Divider(height: 1)` in `outlineVariant` | |
| `spacer` | `SizedBox.square` | `size` (default `md`) |
| `break` (block) | nothing | |

## JotlTheme

| Field | Default | Used for |
|---|---|---|
| `space` | `none` 0, `xs` 4, `sm` 8, `md` 16, `lg` 24, `xl` 32, `xxl` 48 | every spacing token (`gap`, `pad`, spacer `size`) |
| `flowGap` | 16 | gap between children of containers and forms (cards use 75 %) |
| `cardPadding` | 16 | default card padding |
| `minFlowItemWidth` | 160 | `grid.flow` `cols=N` collapse width (D8c) |
| `carouselItemFraction` | 0.85 | carousel item width cap (D10) |
| `maxContentWidth` | none | optional cap on the document width in `JotlView` |
