/**
 * @file Tree-sitter grammar for JOTL v0.5 (spec/RULEBOOK.md).
 *
 * It follows the compiler's line structure: directives (`>>` … `<<`), blocks
 * (`>` … `<`), void elements (`!>`), items (`-`), control flow (`~`), fenced
 * code and text with inline elements (`/>` … `</`), Markdown sigils and
 * references. It is meant for editors (highlighting, outline, indentation);
 * the compiler stays the authority on what is valid.
 */

/// <reference types="tree-sitter-cli/dsl" />
// @ts-check

const NAME = /[A-Za-z_][A-Za-z0-9_-]*/
const PATH = /[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)*/

// Text is split into words and single punctuation characters, so references,
// inline elements and Markdown sigils can start anywhere a word can.
// A word is runs of letters and digits, which may carry `&`, `$` or `@`
// inside (`R&D`, `ada@example.com`: D19), and other punctuation.
const WORD = new RegExp(String.raw`(([A-Za-z0-9]|[^\x00-\x7F])([A-Za-z0-9_]|[^\x00-\x7F])*([&$@]+([A-Za-z0-9_]|[^\x00-\x7F])+)*|[!"%'()+,\-.:;=?\]^|}~])+`)

module.exports = grammar({
  name: 'jotl',

  externals: ($) => [$._newline, $._trailing_close, $._text_lt, $._error_sentinel],

  extras: () => [/[ \t\f﻿]/],

  word: ($) => $._name,

  rules: {
    document: ($) => seq(optional($._newline), repeat(choice($.directive, $.config_directive, $._comment_line))),

    // ── Directives ──────────────────────────────────────────────────────────

    directive: ($) =>
      seq(
        '>>',
        field('name', alias($._name, $.directive_name)),
        optional($.attributes),
        choice(
          $._line_end,
          seq(':', $._line_end, repeat($._child), $.directive_end),
          seq(':', $.style_body, $._line_end, optional($.directive_end)),
        ),
      ),

    config_directive: ($) =>
      seq(
        '>>',
        field('name', alias('config', $.directive_name)),
        optional($.attributes),
        ':',
        $._line_end,
        repeat(choice($.config_section, $._comment_line)),
        $.directive_end,
      ),

    directive_end: ($) => seq('<<', optional(field('name', alias($._name, $.directive_name))), $._line_end),

    style_body: () => /\{[^}]*\}/,

    config_section: ($) =>
      seq(field('name', alias($._name, $.section_name)), '{', $._line_end, repeat(choice($.config_entry, $._comment_line)), '}', $._line_end),

    config_entry: ($) => seq(field('key', alias($._name, $.property_name)), ':', field('value', $._value), $._line_end),

    // ── Block children ──────────────────────────────────────────────────────

    _child: ($) => choice($.block, $.void_element, $.item, $.for_statement, $.if_statement, $.fence, $.text_line, $._comment_line),

    block: ($) =>
      seq(
        $.block_open,
        choice(
          // `> tag:` (perhaps with a comment), then children
          seq(optional($.comment), $._newline, repeat($._child), $._block_end),
          // `> tag: first line of content`, then children
          seq(alias($._head_text, $.text), $._newline, repeat($._child), $._block_end),
          // `> tag: content <` and `> tag: <`
          seq(optional(alias($._head_text, $.text)), alias($._trailing_close, $.close), $._line_end),
        ),
      ),

    block_open: ($) => seq('>', optional($.tag), optional($.attributes), ':'),

    _block_end: ($) => choice($.closer, alias($._closing_text_line, $.text_line)),

    // `<`, `< tag` or `< tag.variant` on its own line.
    closer: ($) => seq('<', optional($.tag), $._line_end),

    // A content line that ends with whitespace and `<` closes its block (D21).
    _closing_text_line: ($) => seq($.text, alias($._trailing_close, $.close), $._line_end),

    tag: ($) => seq(field('name', alias($._name, $.tag_name)), optional(seq(token.immediate('.'), field('variant', $.variant)))),

    variant: () => token.immediate(/[A-Za-z0-9_][A-Za-z0-9_-]*/),

    void_element: ($) => seq('!>', optional($.tag), optional($.attributes), $._line_end),

    item: ($) => seq(alias(/-[ \t]/, $.item_marker), optional(alias($._item_text, $.text)), $._newline),

    text_line: ($) => seq($.text, $._newline),

    fence: ($) =>
      seq(
        alias($._fence_delimiter, $.fence_delimiter),
        optional(alias(token.immediate(/[^\s`][^\n]*/), $.fence_language)),
        $._newline,
        optional(alias(repeat1(seq(/[^\n]+/, $._newline)), $.fence_content)),
        alias($._fence_delimiter, $.fence_delimiter),
        $._line_end,
      ),

    _fence_delimiter: () => token(prec(1, '```')),

    // ── Control flow (§18) ──────────────────────────────────────────────────

    for_statement: ($) =>
      seq(
        alias(token(seq('~', /[ \t]*/, 'for')), $.control_keyword),
        '(',
        field('list', choice($.data_ref, $.variable)),
        'as',
        field('item', $.variable),
        optional(seq(',', field('index', $.variable))),
        ')',
        ':',
        $._line_end,
        repeat($._child),
        $.control_end,
      ),

    if_statement: ($) =>
      seq(
        alias(token(seq('~', /[ \t]*/, 'if')), $.control_keyword),
        $.condition,
        ':',
        $._line_end,
        repeat($._child),
        repeat($.else_if_clause),
        optional($.else_clause),
        $.control_end,
      ),

    else_if_clause: ($) =>
      seq(alias(token(seq('~', /[ \t]*/, 'else', /[ \t]+/, 'if')), $.control_keyword), $.condition, ':', $._line_end, repeat($._child)),

    else_clause: ($) => seq(alias(token(seq('~', /[ \t]*/, 'else')), $.control_keyword), ':', $._line_end, repeat($._child)),

    control_end: ($) => seq('~<', $._line_end),

    condition: ($) => seq('(', repeat($._expression_part), ')'),

    // ── Attributes (§12) ────────────────────────────────────────────────────

    attributes: ($) => seq('[', repeat(choice($.attribute, $.comment, $._newline)), ']'),

    attribute: ($) => seq(field('key', $.attribute_key), optional(seq('=', field('value', $._value)))),

    attribute_key: ($) =>
      seq(
        optional(seq(alias($._name, $.namespace), token.immediate('.'))),
        alias($._name, $.attribute_name),
        optional(seq(token.immediate('^'), field('breakpoint', choice(alias($._name, $.breakpoint), $.dimension)))),
      ),

    _value: ($) =>
      choice($.string, $.number, $.dimension, $.range, $.boolean, $.null, alias($._name, $.identifier), $.data_ref, $.variable, $.action, $.expression, alias($._value_word, $.identifier)),

    number: () => /-?\d+(\.\d+)?/,
    dimension: () => /-?\d+(\.\d+)?(px|rem|ms|s)/,
    range: () => /-?\d+(\.\d+)?(px|rem)?->-?\d+(\.\d+)?(px|rem)?/,
    boolean: () => choice('true', 'false'),
    null: () => 'null',

    string: () => choice(/"([^"\\]|\\(.|\n))*"/, /'([^'\\]|\\(.|\n))*'/),

    // ── Text (§9) ───────────────────────────────────────────────────────────

    // A text line cannot start with `<`: on its own line that is a closer.
    text: ($) => seq($._inline, repeat(choice($._inline, $._text_lt))),

    // After an opener's `:` it can.
    _head_text: ($) => seq(choice($._inline, $._text_lt), repeat(choice($._inline, $._text_lt))),

    _item_text: ($) => repeat1(choice($._inline, $._text_lt)),

    _inline: ($) =>
      choice(
        $._word,
        $._punctuation,
        $.escape,
        $.data_ref,
        $.variable,
        $.action,
        $.expression,
        $.inline_element,
        $.strong,
        $.emphasis,
        $.code_span,
        $.link,
      ),

    inline_element: ($) => seq('/>', optional($.tag), optional($.attributes), ':', repeat(choice($._inline, $._text_lt)), '</'),

    strong: () => /\*\*[^\s*]([^\n*]*[^\s*])?\*\*/,
    emphasis: () => /_[^\s_]([^\n_]*[^\s_])?_/,
    code_span: () => /`[^`\n]+`/,
    escape: () => /\\[!-\/:-@\[-`{-~]/,

    link: ($) => seq(alias(token(seq('#', choice(/"([^"\\\n]|\\.)*"/, /'([^'\\\n]|\\.)*'/))), $.link_text), optional($.attributes)),

    // ── References (§9.4, §17) ─────────────────────────────────────────────

    data_ref: () => token(seq('&', PATH)),
    variable: () => token(seq('$', PATH)),

    action: ($) => seq(field('name', $.action_name), optional($.arguments)),
    action_name: () => token(seq('@', /[A-Za-z_][A-Za-z0-9_]*/)),
    arguments: ($) => seq(token.immediate('('), optional(seq($._argument, repeat(seq(',', $._argument)))), ')'),
    _argument: ($) => choice($.string, $.number, $.boolean, $.null, $.data_ref, $.variable, $.expression, alias($._name, $.identifier)),

    expression: ($) => seq('{', repeat($._expression_part), '}'),

    _expression_part: ($) =>
      choice($.string, $.number, $.boolean, $.null, $.data_ref, $.variable, alias($._name, $.identifier), $.operator, seq('(', repeat($._expression_part), ')')),

    // `==`, `!=`, `<`, `&&`, `||`, `!`, `? :` (D36); other operator characters
    // are accepted so a half-typed expression still highlights.
    operator: () => /[=!<>&|?:+\-*\/%.,]+/,

    // ── Comments and lines ──────────────────────────────────────────────────

    comment: () => token(choice(/%[^\n]*/, /%\{([^%]|%+[^%}])*%+\}/)),

    _comment_line: ($) => seq($.comment, $._newline),

    // After an opener's `:`, an attribute list, a closer or a void element,
    // a comment may end the line (D17); after text, `%` is literal.
    _line_end: ($) => seq(optional($.comment), $._newline),

    _name: () => NAME,
    _value_word: () => /[^\s\]\["'%=&$@{}]+/,
    _word: () => WORD,
    _punctuation: () => /[&$@\\`*#>\/_\[]/,
  },
})
