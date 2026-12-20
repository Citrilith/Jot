# Joss · Jot Style Sheet · 0.6 preview

Use a presentation property for a quick change, a class for reuse, a part to style a control and a slot to replace its content. The type checker, compiler and preview share the same rules. Joss (Jot Style Sheet) is available in Jot 0.6. Use a local `>> style:` block or import a shared `.joss` file.

## Theme a whole screen

A single metadata line picks a palette. Leave it out to inherit the host default, normally Citrilith Luma.

```jot
>> meta [theme=juniper]
>> document:
  > card:
    > heading.2: Opal Cove <
    > text [color=muted]: 2.4 km · 45 minutes <
    > text [color=accent]: Coastal trail <
  < card
<< document
```

Choose `luma`, `ocean`, `juniper`, `sunset`, `iris` or `graphite`. These names are static. They affect surfaces, readable foregrounds, borders, pressed states, rings, overlays and elevation. Light and dark appearances use the same names. A literal color you supply remains literal.

The compiler writes `meta.theme` into the 0.6 document. A component inherits its screen’s palette. The host picks the appearance, so a single source works in either mode. Two live previews can use different palettes. Changing theme in the web editor keeps the same running model. The 0.5 projection reports an incompatible target for a named theme.

## Start with one line

```jot
>> document:
  > text [color=accent fontWeight=bold fontSize=lg fontSize^tablet=xl]: 2.4 km <
<< document
```

Try a width of 639 and then 640. With the default breakpoints, the text changes from `lg` to `xl`. Name the rule to use it twice.

```jot
>> style:
  .distance [color=accent fontWeight=bold fontSize=lg fontSize^tablet=xl]
<< style

>> document:
  > text [class="distance"]: 2.4 km <
  > text [class="distance" color=muted]: 5.8 km <
<< document
```

Both sizes change at the same width. The second line keeps its own color. Place the class before or after the inline properties. You get the same result. Ordinary Jot comments, quoted strings and multiline attribute lists work in a style block.

## Style one part of a control

```jot
>> style:
  .filter [bg=brand color=onBrand radius=xl]
  .caption [fontSize=lg color=accent]
<< style

>> document:
  > drawer [label="Filters" title="Walks" part.trigger="filter" part.title="caption"]:
    > text: Choose a distance. <
  < drawer
<< document
```

A style on `part.trigger` changes the button that opens the drawer. It leaves the rest of the panel alone. Remove the part assignment to go back to the host theme. For a different label or custom content, add a `slot.trigger` inside the drawer. The drawer keeps its keyboard and focus behavior.

| Control | Public styling parts |
| --- | --- |
| `drawer`, `dialog` | `trigger`, `title`, `panel`, `dismiss` |
| `popover` | `trigger`, `title`, `panel` |
| `disclosure` alone or inside an accordion | `trigger`, `content` |
| `breadcrumbs` | `separator` |
| `tabs` | `tablist`, `tab` |
| `pagination` | `previous`, `number`, `next` |
| `button` with a tooltip | `tooltip`, `help` (the separate button shown by `tooltip.help`) |
| `carousel` | `previous`, `next` |
| `toast` | `notice`, `dismiss` |
| Draggable element with `drag` | `handle` |

Styles are scoped to the directly owned part. A drawer containing another drawer does not style the nested trigger. To change an ordinary child, style it directly. Only declared parts can be reached from outside a component.

## Use a component in more than one place

In the Weekend Walks starter, `trails/TrailCard.jot` gives its distance a public name. The class stays private.

```jot
> text [part="distance" class="value"]: &walk.distance <
```

A wrapper, `trails/Featured.jot`, gives the distance extra emphasis. It explicitly forwards that part as `mileage` and the surrounding card as `panel`.

```jot
> TrailCard [walk=&walk featured part.distance="featured" forward.distance="mileage" forward.surface="panel"]: <
```

The screen can style the first route without knowing the card's internal class names or nesting.

```jot
> Featured [walk=$walk part.mileage="highlight" part.panel="outline"]: <
```

**Try it.** Change `color=accent` to `color=success` in `.highlight`. Choose another route. Its distance becomes the emphasized one. Undo the choice. Remove `forward.distance="mileage"` from the wrapper and the caller gets an `unknown-part` diagnostic. This makes accidental breaking changes visible at the call site.

To create this project with the native CLI, run the following commands. The full build needs Cargo and the `wasm32-unknown-unknown` target for this multi-file project.

```sh
./jot init walks --example trails
./jot dev walks/main.jot --target web
```

## Share only what you import

A `.joss` file contains named rules without the surrounding directive. Save the following as `guide.joss`.

```joss
.caption [color=muted fontSize=sm fontWeight=semibold]
.panel [bg=surface radius=lg pad=md pad^tablet=lg]
```

Opt in from each screen or component that needs those names.

```jot
>> style [from="./guide.joss"]
>> style:
  .compact [pad=sm gap=xs]
<< style

>> document:
  > card [class="panel compact"]:
    > text [class="caption"]: Day one <
  < card
<< document
```

The short form `>> style:` and explicit `>> style [type=joss]:` accept the same named rules. Earlier `.jotstyle` imports and `[type=jot]` blocks remain supported. The compiler opens the exact filename, so renaming a stylesheet requires updating each import. Check a file on its own with `jotlang check guide.joss`. In a compiler integration use `checkStyle(source, { filename, style })` from `jotlang/v06` for source diagnostics.

Imports must use a relative path within the project. The files are compiled as data. They cannot execute a script, fetch a URL or import further styles. A duplicate name is an error. The browser editor is self-contained and accepts inline properties and local style blocks. Use the project CLI for separate files.

## How overrides work

The unit of precedence is **one property at one minimum width**. The base declaration has its own entry. Two assignments to the same entry in one list are an error, even when one spells the default threshold `^tablet` and the other spells it `^640px`.

1. Start with the host theme.
2. Read local classes from left to right. The last listed class setting an entry wins.
3. Apply supplied part classes from the immediate parent outward through explicit forwards. At a conflict the outermost parent wins.
4. Apply the element's inline properties last.
5. For each property use the applicable width override with the greatest minimum, falling back to its base value.

For example, `class="panel compact" pad=xs` above gives `xs` below tablet and `lg` at tablet. To change the second value too, add `pad^tablet=sm`. Moving an inline value into a class lets a parent override it on a public part.

## Values and policy

| Property | Theme names | Custom values |
| --- | --- | --- |
| `color`, `bg`, `borderColor` | `primary`, `muted`, `accent`, `brand`, `onBrand`, `surface`, `canvas`, `line`, `success`, `warning`, `danger` | Quoted six-digit RGB, such as `"#175395"` |
| `pad`, `gap`, `radius` | `none`, `xs`, `sm`, `md`, `lg`, `xl`, `xxl` | Nonnegative lengths such as `6px`, `1.5rem` or `0` |
| `fontSize` | `xs` through `xxl` | Positive lengths such as `18px` or `1.125rem` |
| `fontWeight` | `regular`, `medium`, `semibold`, `bold`, `heavy` | Named weights only |

These declarations use static tokens and literals. Existing template references for layout lengths retain their data checks under the default policy. A property only has an effect where the element supports it. For example, `gap` spaces children in a layout. A corner radius is visible on a background or border. A 1rem length normalizes to 16 logical units. Text still follows the host's user preferences. Pair a custom fill with a readable foreground. Use `brand` and `onBrand` together for a filled action.

Set policies by category in `jotkit.jd`. These work independently of `strict`.

```jd
>> jotkit
  edition: "0.6"
  profile: local
  # style
    # tokens
      colors: require
      spacing: warn
      radius: allow
      typography: allow
```

A project using `jotkit.json` can express the same policies. Keep one manifest per directory.

```json
{
  "edition": "0.6",
  "profile": "local",
  "style": {
    "tokens": {
      "colors": "require",
      "spacing": "warn",
      "radius": "allow",
      "typography": "allow"
    }
  }
}
```

`allow` is the default. `warn` compiles a valid literal and reports a warning. `require` rejects the literal even when its value matches a token. All policies reject an unknown token, the wrong value type and unsupported style properties. A named style cannot set a binding, action, identity or accessibility label.

## Host contract and limits

The compiler resolves names and part forwarding at build time. Inline and extracted styles become ordinary `attrs` and sorted `responsive` values in the 0.6 view. Local controls additionally use `parts`, keyed by public name. Each entry contains its own `attrs` and optional `responsive` map. Class names and imports stay out of the rendered model.

The browser host resolves the current viewport, including a gallery preview's own width. The Rust server emits scoped rules and media queries for supported read-only pages. SwiftUI uses semantic colors, Dynamic Type, system focus and a native presentation for each control. Native pickers and sheets can adapt or limit the styling of their platform chrome. Avoid relying on identical pixel sizes. The legacy 0.5 CSS and Flutter paths keep their own behavior. An incompatible 0.5 projection fails explicitly.

The current vocabulary covers the properties in this guide. User-defined tokens, state selectors, animation rules, custom font families and an editor extraction command are future design work. This preview does not evaluate CSS inside Joss.
