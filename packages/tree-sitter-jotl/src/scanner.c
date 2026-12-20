// External scanner for the JOTL grammar.
//
// - NEWLINE: a line break plus any blank lines after it, as one token, and a
//   zero-width line end at the end of a file that does not end with one.
// - TRAILING_CLOSE: a `<` that ends a content line (D21: `> tag: text <`).
// - TEXT_LT: any other `<` in text, which is literal.
//
// Telling the two `<` apart needs to look past the `<` to the end of the line,
// which the generated lexer cannot do.

#include "tree_sitter/parser.h"

#include <stdbool.h>
#include <stdlib.h>

enum TokenType { NEWLINE, TRAILING_CLOSE, TEXT_LT, ERROR_SENTINEL };

typedef struct {
  // Set once the zero-width NEWLINE at the end of the file was produced, so
  // it is produced only once.
  bool eof_newline;
} Scanner;

void *tree_sitter_jotl_external_scanner_create(void) { return calloc(1, sizeof(Scanner)); }

void tree_sitter_jotl_external_scanner_destroy(void *payload) { free(payload); }

unsigned tree_sitter_jotl_external_scanner_serialize(void *payload, char *buffer) {
  Scanner *scanner = (Scanner *)payload;
  buffer[0] = (char)scanner->eof_newline;
  return 1;
}

void tree_sitter_jotl_external_scanner_deserialize(void *payload, const char *buffer, unsigned length) {
  Scanner *scanner = (Scanner *)payload;
  scanner->eof_newline = length > 0 && buffer[0];
}

static bool is_space(int32_t c) { return c == ' ' || c == '\t' || c == '\f'; }

static bool is_line_break(int32_t c) { return c == '\n' || c == '\r'; }

static bool scan_newline(TSLexer *lexer) {
  // The line break, then blank lines (only spaces) up to the next line with
  // something on it; the token ends after the last line break.
  for (;;) {
    if (lexer->lookahead == '\r') lexer->advance(lexer, false);
    if (lexer->lookahead == '\n') lexer->advance(lexer, false);
    lexer->mark_end(lexer);
    while (is_space(lexer->lookahead)) lexer->advance(lexer, false);
    if (!is_line_break(lexer->lookahead)) break;
  }
  lexer->result_symbol = NEWLINE;
  return true;
}

bool tree_sitter_jotl_external_scanner_scan(void *payload, TSLexer *lexer, const bool *valid_symbols) {
  Scanner *scanner = (Scanner *)payload;

  // Error recovery: every symbol is valid. Still split lines, which lets the
  // parser pick up again at the next line.
  if (valid_symbols[ERROR_SENTINEL]) {
    while (is_space(lexer->lookahead)) lexer->advance(lexer, true);
    if (is_line_break(lexer->lookahead)) return scan_newline(lexer);
    return false;
  }

  if (!valid_symbols[NEWLINE] && !valid_symbols[TRAILING_CLOSE] && !valid_symbols[TEXT_LT]) return false;

  while (is_space(lexer->lookahead)) lexer->advance(lexer, true);

  if ((valid_symbols[TRAILING_CLOSE] || valid_symbols[TEXT_LT]) && lexer->lookahead == '<') {
    lexer->advance(lexer, false);
    if (lexer->lookahead == '/') return false;  // `</` closes an inline element
    lexer->mark_end(lexer);
    while (is_space(lexer->lookahead)) lexer->advance(lexer, false);
    bool ends_line = lexer->eof(lexer) || is_line_break(lexer->lookahead) || lexer->lookahead == '%';
    if (ends_line && valid_symbols[TRAILING_CLOSE]) {
      lexer->result_symbol = TRAILING_CLOSE;
      return true;
    }
    if (valid_symbols[TEXT_LT]) {
      lexer->result_symbol = TEXT_LT;
      return true;
    }
    return false;
  }

  if (valid_symbols[NEWLINE]) {
    if (is_line_break(lexer->lookahead)) {
      scanner->eof_newline = false;
      return scan_newline(lexer);
    }
    if (lexer->eof(lexer) && !scanner->eof_newline) {
      scanner->eof_newline = true;
      lexer->mark_end(lexer);
      lexer->result_symbol = NEWLINE;
      return true;
    }
  }
  return false;
}
