# JotData 0.1 in JotKit

**JotData (JD)** is the structured data language in the Jot family. It is independent of the Jot markup edition, JotScript (`.jots`), Joss (Jot Style Sheet, `.joss`) and the IR version. **MJD** means Minified JotData. Its design is separate. No MJD reader or package format is implied here.

## A new project

```jd
>> jotkit
  edition: "0.6"
  profile: local
  strict: true
  # style
    # tokens [colors: require spacing: warn]
```

Both `jot init` and `jotlang init` write `jotkit.jd`. Existing `jotkit.json` projects work without conversion. A directory with both names is ambiguous, even if the values match. Keep a single manifest per directory. The nearest one governs a screen and prevents its parent from reading private modules. A broken manifest cannot fall back to a parent. Directory overrides still use `jot.config.json`. Service contracts still use JSON.

The manifest is a self-contained object. Keep the edition quoted. Use `#` for nested objects and `>` for arrays. Avoid links, import directives and labels on array items in a manifest. The project reader rejects these features so every setting has a single editable location and the JSON representation preserves all values. Application checks validate the result, including the profile, edition, strictness and style policy. Duplicate names fail in either format. This preview reads settings. The [package proposal](drafts/packages/README.md) separately defines package resolution and lock management.

## Other data files

```jd
>> guide
  > routes
    # East [km: 3]
    # West [km: 4]
  selected: &routes.East
  > tags | water | sunrise
```

The display name `guide` adds no wrapper. The selected route shares identity with the first object in the routes array. Use `&routes[0]` for position and `&routes["East"]` for its label. A label is independent of fields such as `name` or `id`. In an object, a header such as `# settings` creates a property. In an array it appends an object with a label. A bare `#` appends an anonymous object. At the root use `>>` for an object, `>` for an array or `|` for a single value.

Use two spaces per level or one tab, consistently within a file. Inline and stacked properties share a namespace. Use double quotes for punctuation-sensitive names, exact numeric strings and text like `"false"`. An unquoted `007` fails. JD 0.1 has no comments. The Jot, JotScript and Joss comment rules are separate.

The CLI can check data directly. Use `jot check routes.jd` or `jotlang check routes.jd`. Pass `--data routes.jd` in place of JSON to render a template. For example, `>> import [routes: "./routes.jd"]` before a data root makes `&routes.selected` available. File-backed data imports resolve below the entry directory through ordinary files only. They cannot traverse parent directories, symlinks or a nested JotKit project. Self-contained manifests use a stricter subset.

## Parser API

```js
import { parseJotData, parseJotManifest } from 'jotlang/jotdata'

const guide = parseJotData(source, { filename: 'guide.jd', files: { 'routes.jd': routes } })
const data = guide.project()
const settings = parseJotManifest(manifestText)
```

The [reader](../packages/compiler/src/jotdata.ts) performs no ambient I/O. A caller can supply a file map or a bounded loader. It rejects missing targets, duplicate keys or labels, invalid paths, import cycles and unresolved link loops. `root` preserves sharing and concrete cycles. `project()` expands shared values, drops array labels and rejects cycles. This is the conversion used for template inputs. Preserve the original source for editing. See the [reader tests](../packages/compiler/tests/jotdata.test.ts) for limits and failure cases.
