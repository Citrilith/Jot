; Directives, blocks that span lines, and loops.
(directive
  ">>" @context
  name: (directive_name) @name) @item

(config_directive
  ">>" @context
  name: (directive_name) @name) @item

(block
  (block_open
    ">" @context
    (tag) @name)
  (closer)) @item

(for_statement
  (control_keyword) @context
  list: (_) @name) @item
