**JotData 0.1 · Final specification · December 18, 2026**

The core reader establishes the structure of a JD document and resolves its references. Applications may check what the data is allowed to contain. A file remains readable without a schema. Validation must preserve its values, names and order. The rules below define the format. The [reader and validation tests](https://chatgpt.com/space/page_987c3cfbd21c819198ba4d218fa814da) demonstrate those rules.

# A complete example

**effects.jd** defines two reusable objects.

```text
>> effects
  # Burn [duration: 5 damage: 15]
  # Knockback [strength: 2]
```

**spellbook.jd** imports those objects and selects a spell by its local label.

```text
>> import [effects: "./effects.jd"]
>> spellbook
  title: Elemental Magic

  > spells
    # Fireball [cost: 8 cooldown: 3]
      damage: 120
      > tags | Fire | Projectile | Ranged
      > onHit | &effects.Burn | &effects.Knockback

    # Water Jet [cost: 10 cooldown: 4]
      damage: 155

  selected: &spells["Water Jet"]
```

Both spells are objects in an ordered array. Changing their order keeps the selection on Water Jet. Changing its label without updating the reference is an error. The number 8 has the same meaning in the header as it would on a separate line.

# What the reader accepts

## Documents and blocks

Use UTF-8 text. LF, CRLF and CR separate lines. A raw Unicode line or paragraph separator inside a quoted key stays part of that key. Ignore blank lines. Start at the left edge and select two spaces per level or one tab per level, consistently within each file. A dedent returns to an existing level. Skipping a level or indenting under a scalar is an error. A structural marker at the beginning of a line must be followed by horizontal whitespace or the end of the line.

Exactly one data root follows any imports. `>>` starts an object document. `>` starts an array document. Either may have a display name. For example, `>> spellbook` places its fields directly at the root, so `&spells` works immediately. For `> spells`, the first item is `&[0]`. The display name creates no wrapper or lookup key. A root `|` accepts one value or link. Write `| "1 | 2"` for literal text. A second unquoted pipe at the scalar root is invalid.

## Objects and arrays

Write `key: value` for a named scalar or link. Use `# name` for a nested object and `> name` for a nested array. An object with no fields is empty. An array with no items is empty. A missing value after a colon is an error. Use `null` for an explicit null.

Inline groups such as `[cost: 8 cooldown: 3]` contain one or more whitespace-separated properties. They can follow an object header or an import directive. Inline and indented fields share one set of unique keys. A nested block and a scalar cannot use the same key. A comma between attributes, an extra bracket or a missing separator such as `[cost: 8cooldown:3]` is an error. Quote inline text containing whitespace, a comma, colon, bracket or pipe. Reference paths have their own bracket grammar.

Inside an array, `|` appends a scalar or reference, `#` appends an object, and an unnamed `>` appends an array. Only directly declared object items may carry labels. Items written on the array header precede subsequent indented items. Each pipe must be followed by horizontal whitespace and a value. Quoted pipes are literal. These two forms produce identical data.

```text
>>
  > tags | Fire | "Water | Ice"
```

```text
>>
  > tags
    | Fire
    | "Water | Ice"
```

The snippets above are alternatives. Writing both under the same object would repeat the key. Arrays can contain different value types. Nested arrays use the same marker with no field name.

```text
>> editor
  > brackets
    > | "[" | "]"
    > | "{" | "}"
```

## Labels, names and values

Within an array `# Fireball` gives an object a local label. A bare `#` or `# [stock: 3]` creates an anonymous object. Labels are case-sensitive strings, unique among siblings. They are independent of the object’s fields. `# 0176` and `# 176` are distinct. Repeated anonymous objects are valid.

Plain field keys start with an ASCII letter or underscore. Subsequent characters may also be digits or hyphens. A plain block name may be one or more runs of ASCII letters, digits, underscores or hyphens separated by single spaces. Use JSON-style double-quoted strings for arbitrary names. The key `"jotlang.trace.server"` is one key. Names are compared exactly after decoding escapes, without case folding or normalization.

Double-quoted values use JSON string escapes. Lowercase `true`, `false` and `null` are literals. Complete JSON decimal tokens are numbers. Other bare values such as `off` and `1.0.3` are text, subject to the punctuation and leading-zero rules. Bare text may contain spaces on a separate line. Quote empty or whitespace-sensitive text, literal double quotes and pipes, and strings beginning with `#`, `>`, `[`, `]` or `&`. There is no comment syntax in 0.1.

**Numbers.** A numeric token has an optional minus sign, an integer part, an optional decimal point with one or more following digits, and an optional `e` or `E` exponent with an optional sign and one or more digits. An unquoted token beginning with `0` followed by a digit, after any minus sign, is invalid even with a text suffix. Quote `"007"` or `"007Bond"`. This rule does not apply to labels.

Convert numbers to binary64 with nearest rounding and ties to even. Reject nonfinite results, a nonzero significand that rounds to zero, or an integer result outside ±9,007,199,254,740,991. For example, `1e16` and `1e-400` are out of range. Decimals can round. Store exact codes and precision-sensitive decimal text as quoted strings.

## Imports and references

Reserve the unquoted `>> import` directive before the root. Use `>> "import"` to name an ordinary document import. Each directive must supply at least one alias and path, inline or indented. Aliases follow the plain field-key grammar. They must be distinct and cannot hide a root object key or a root array label. An alias denotes the imported root regardless of its display name. Imports do not merge fields.

Paths resolve relative to the importing file in a host-supplied namespace. Begin with `./` and end in `.jd` with a nonempty basename. Separate path components with `/`. Use ASCII letters, digits, dots, underscores and hyphens only. Empty components and the components `.` and `..` after the initial prefix are errors. Load each path once per read. Unknown paths fail. The core performs no network requests.

Resolve `&` from the root of the declaring file or one of its aliases. Forward references are legal. Start with a plain key, a quoted bracket key or an index. Continue with `.key`, `["arbitrary key"]` or `[0]`. The plain-key rule also governs dot segments. String segments look up object fields or explicit array labels only. A field inside an anonymous item never creates a label. An index selects a position in an array only. Indices are unsigned decimal integers without leading zeros except `0`, at most 9,007,199,254,740,991.

For example, `&spells.Fireball` selects a label, `&spells[0]` selects a position, and `&spells["Water Jet"]` selects a label containing a space. `&items["0"]` and `&items[0]` can select different objects. Host-language properties such as array length do not participate in lookup.

Missing targets, a segment applied to the wrong value type, out-of-bounds positions, circular imports and loops of references that never reach a value fail. A link to null is valid. Two concrete objects may point to each other. Readers preserve shared identity. Tree export rejects a cycle unless the application supplies a projection that breaks it.

# Where validation belongs

**The core reader** rejects ambiguous syntax, duplicate names in one scope and broken references. It reports the source location. For a duplicate, it can also identify the earlier declaration.

```text
>> book
  # Fireball [cost: 8]
    cost: 10
```

Expected result — duplicate `cost` on line 3, first declared on line 2.

**An optional application check** evaluates required fields, value types, enums, ranges, target kinds and cross-field rules after reference resolution. It should return a path, an expected condition and the observed value. It must never silently coerce or replace a value.

Here is a shortened setting from the [JOTLANG editor manifest](https://github.com/gmango-ai/JOT-Language/blob/59e78897168d64f254babe047bd72240b87d450f/packages/vscode-extension/package.json).

```text
>> settings
  # "jotlang.trace.server"
    type: string
    > enum | off | messages | verbose
    default: off
```

Change `off` to `verbosee` on the last line. Both versions contain valid JD strings. Only the settings validator knows that the default must occur in the list. Similarly, a negative stock level may be illegal in one inventory and represent a backorder in another.

In 0.1, applications supply domain rules separately. A future shape format can use the same check step if several applications need to share rules. No reserved field named `schema`, `id`, `name`, `type` or `default` is needed.

# Evidence from the prototype

## Real project data

Six JSON files from [JOTLANG commit 59e78897](https://github.com/gmango-ai/JOT-Language/commit/59e78897168d64f254babe047bd72240b87d450f) were decoded, written as JD, parsed and projected back to JSON. All six matched their starting values, including array order. This covers 581 scalar values, 82 arrays and 428 objects. Source formatting and key ordering are outside the value contract.

- [Root package](https://github.com/gmango-ai/JOT-Language/blob/59e78897168d64f254babe047bd72240b87d450f/package.json)

- [Compiler package](https://github.com/gmango-ai/JOT-Language/blob/59e78897168d64f254babe047bd72240b87d450f/packages/compiler/package.json)

- [Language server package](https://github.com/gmango-ai/JOT-Language/blob/59e78897168d64f254babe047bd72240b87d450f/packages/lsp/package.json)

- [Editor extension](https://github.com/gmango-ai/JOT-Language/blob/59e78897168d64f254babe047bd72240b87d450f/packages/vscode-extension/package.json)

- [Language configuration](https://github.com/gmango-ai/JOT-Language/blob/59e78897168d64f254babe047bd72240b87d450f/packages/vscode-extension/language-configuration.json)

- [Syntax highlighting grammar](https://github.com/gmango-ai/JOT-Language/blob/59e78897168d64f254babe047bd72240b87d450f/packages/vscode-extension/syntaxes/jotlang.tmLanguage.json)

Changing the extension’s default to an unknown string and deleting the closing token from a bracket pair left both documents parseable. The two optional checks detected both mutations. The original files passed.

## Original study examples

The four fictional fixtures also matched their earlier JSON values after conversion to the new notation. They covered Suddsworks settings, Flow Basics, the 1,000-product market and the release board. For the board, a fixture-specific exporter mapped all 54 links back to the original IDs. The reader itself assigns no special meaning to `id`.

## Additional tests

The prototype passed 31 positive checks, 41 expected failures and 500 deterministic generated JSON round trips. Eight optional validation cases covered the real settings and bracket rules plus missing, null, negative and incorrectly typed inventory values.

**Independent audit.** The reviewer reproduced the original test results and found three additional failure modes. The revised reader rejects import aliases that hide a root label, rejects malformed inline delimiters and extra root pipes, and preserves U+2028 and U+2029 in quoted keys. Regression cases cover both the errors and their valid quoted forms. The independent reviewer retested the corrected version against all 31 positive cases, 41 expected failures, 500 generated round trips, six pinned JOTLANG files and eight optional checks. All passed. No release blockers remained.

# Scope of version 0.1

**Lossless interchange.** Plain JSON expansion copies shared targets and drops array labels. It can preserve the values while losing the links that gave them meaning. A label-preserving interchange format is still open. Keep the JD source when those distinctions matter.

**Implementation limits.** Exact decimal arithmetic, arbitrary precision, editor recovery, production resource budgets, MJD and a portable schema language remain outside 0.1. The prototype uses a host-supplied file map. No JOTLANG compiler changes are required.