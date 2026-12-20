; JOTL v0.5 highlighting. Capture names follow Zed's theme keys; most
; editors that use tree-sitter queries understand the same names.

(comment) @comment

; ── Directives ────────────────────────────────────────────────────────────

[">>" "<<"] @keyword
(directive_name) @keyword
(style_body) @embedded

(config_section name: (section_name) @property)
(config_entry key: (property_name) @property)

; ── Elements ──────────────────────────────────────────────────────────────

[">" "<" "!>" "/>" "</"] @punctuation.special
(close) @punctuation.special
(block_open ":" @punctuation.special)
(inline_element ":" @punctuation.special)

(tag_name) @tag
(variant) @type
(tag "." @punctuation.delimiter)

(item_marker) @punctuation.list_marker

; The text of a heading reads as a title.
(block
  (block_open (tag name: (tag_name) @tag))
  (text) @title
  (#eq? @tag "heading"))

; ── Attributes ────────────────────────────────────────────────────────────

(attribute_name) @attribute
(namespace) @attribute
(attribute_key "." @punctuation.delimiter)
(attribute_key "^" @operator)
(attribute_key breakpoint: (_) @constant)
(attribute "=" @operator)

(string) @string
(escape) @string.escape
[(number) (dimension) (range)] @number
(boolean) @boolean
(null) @constant
(identifier) @constant

; ── References, actions and expressions (§9.4, §17) ───────────────────────

(data_ref) @variable.special
(variable) @variable

((action_name) @function.builtin
  (#any-of? @function.builtin "@navigate" "@back" "@reload" "@open" "@post"))
((action_name) @function
  (#not-any-of? @function "@navigate" "@back" "@reload" "@open" "@post"))

(operator) @operator
(expression ["{" "}"] @punctuation.special)
["(" ")" "[" "]"] @punctuation.bracket
["," ] @punctuation.delimiter

; ── Control flow (§18) ────────────────────────────────────────────────────

(control_keyword) @keyword
(control_end "~<" @keyword)
"as" @keyword
(for_statement ":" @punctuation.special)
(if_statement ":" @punctuation.special)
(else_if_clause ":" @punctuation.special)
(else_clause ":" @punctuation.special)

; ── Text (§9) ─────────────────────────────────────────────────────────────

(strong) @emphasis.strong
(emphasis) @emphasis
(code_span) @text.literal
(link_text) @link_text

(fence_delimiter) @punctuation.special
(fence_language) @label
(fence_content) @text.literal
