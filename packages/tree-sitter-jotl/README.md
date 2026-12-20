# tree-sitter-jotl

A [Tree-sitter](https://tree-sitter.github.io/) grammar for JOTL v0.5 (`.jot`). The [Zed extension](../zed-extension) uses it for highlighting, the outline, brackets and indentation; any editor that uses Tree-sitter can too.

It follows the compiler's line structure (directives, blocks, void elements, items, control flow, fenced code) and parses text into inline elements, Markdown sigils, references, actions and expressions. It is lenient where an editor needs it to be: the compiler (`jotl check`) is the authority on what is valid.

```
grammar.js            the grammar
src/scanner.c         line breaks, and telling a closing `<` from a literal one
src/parser.c          generated; do not edit
queries/              highlights and injections (fenced code, `>> style` as CSS)
test/corpus/          parse trees
test/highlight/       highlighting checks
test/parse-files.mjs  every valid conformance case and example parses without errors
```

```bash
npm test -w tree-sitter-jotl          # tree-sitter test, then parse the repository's .jot files
npm run generate -w tree-sitter-jotl  # after editing grammar.js; commit src/ too
```

The parser is generated with `--abi 14`, which every current Tree-sitter runtime loads.
