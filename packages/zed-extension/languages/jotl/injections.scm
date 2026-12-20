; Fenced code in the language its fence names.
(fence
  (fence_language) @injection.language
  (fence_content) @injection.content)

; A `>> style` brace body is CSS.
((style_body) @injection.content
  (#set! injection.language "css"))
