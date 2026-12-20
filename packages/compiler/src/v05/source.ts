import type { Span } from './diagnostics'

/** Edition is a property of one compilation. A document cannot switch it. */
export type Edition = '0.5' | '0.6'

/** Source text with line-start offsets, for turning offsets into 1-based positions. */
export class SourceText {
  readonly text: string
  private readonly lineStarts: number[]

  constructor(raw: string, readonly edition: Edition = '0.5',
              private readonly onBlockComment?: (body: Span, closer: Span) => void) {
    let text = raw.replace(/\r\n?/g, '\n')
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
    this.text = text
    this.lineStarts = [0]
    for (let i = 0; i < text.length; i += 1) {
      if (text.charCodeAt(i) === 10) this.lineStarts.push(i + 1)
    }
  }

  get length(): number {
    return this.text.length
  }

  get commentCloser(): string { return this.edition === '0.6' ? '}%' : '%}' }

  /** The caller already recognized %{ in a comment position. A comment is
   * opaque, non-nesting and bounded by its containing construct. The 0.6
   * preview accepts both spellings and formats the first matching closer. */
  blockCommentEnd(start: number, limit = this.length, observe = true): number {
    for (let i = start + 2; i + 1 < limit; i++) {
      if (this.text[i] === '%' && this.text[i+1] === '}' ||
          this.edition === '0.6' && this.text[i] === '}' && this.text[i+1] === '%') {
        if (observe) this.onBlockComment?.(this.span(start + 2, i), this.span(i, i + 2))
        return i
      }
    }
    return -1
  }

  location(offset: number): { line: number; column: number } {
    const o = Math.max(0, Math.min(offset, this.text.length))
    let lo = 0
    let hi = this.lineStarts.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if ((this.lineStarts[mid] ?? 0) <= o) lo = mid
      else hi = mid - 1
    }
    return { line: lo + 1, column: o - (this.lineStarts[lo] ?? 0) + 1 }
  }

  span(start: number, end: number = start + 1): Span {
    const a = this.location(start)
    const b = this.location(Math.max(end, start))
    return { line: a.line, column: a.column, endLine: b.line, endColumn: b.column }
  }

  /** Offset of the newline ending the line that contains `offset` (or the text length). */
  lineEnd(offset: number): number {
    const nl = this.text.indexOf('\n', offset)
    return nl < 0 ? this.text.length : nl
  }

  lineStart(offset: number): number {
    return this.text.lastIndexOf('\n', offset - 1) + 1
  }
}

export function isSpace(c: string | undefined): boolean {
  return c === ' ' || c === '\t'
}

export function isWs(c: string | undefined): boolean {
  return c === ' ' || c === '\t' || c === '\n'
}

export function isWordChar(c: string | undefined): boolean {
  return c !== undefined && /[A-Za-z0-9_]/.test(c)
}

export function isAsciiPunct(c: string | undefined): boolean {
  return c !== undefined && /[!-/:-@[-`{-~]/.test(c)
}

/**
 * Reads a quoted string starting at `start` (which holds the quote).
 * Escapes: \" \' \\ \n \t \uXXXX and backslash before ASCII punctuation (RULEBOOK §3.4).
 */
export function readString(
  text: string,
  start: number,
  limit: number,
): { value: string; end: number; closed: boolean } {
  const quote = text[start]
  let value = ''
  let i = start + 1
  while (i < limit) {
    const c = text[i]
    if (c === quote) return { value, end: i + 1, closed: true }
    if (c === '\\' && i + 1 < limit) {
      const n = text[i + 1] as string
      if (n === 'n') value += '\n'
      else if (n === 't') value += '\t'
      else if (n === 'u' && /^[0-9a-fA-F]{4}$/.test(text.slice(i + 2, i + 6))) {
        value += String.fromCharCode(parseInt(text.slice(i + 2, i + 6), 16))
        i += 6
        continue
      } else if (isAsciiPunct(n)) value += n
      else value += '\\' + n
      i += 2
      continue
    }
    value += c
    i += 1
  }
  return { value, end: limit, closed: false }
}

/** Index of the bracket matching the opener at `start` ("(" or "{"), skipping quoted strings; -1 if none. */
export function findMatching(text: string, start: number, limit: number): number {
  const open = text[start]
  const close = open === '(' ? ')' : open === '{' ? '}' : open === '[' ? ']' : ''
  let depth = 0
  let i = start
  while (i < limit) {
    const c = text[i]
    if (c === '"' || c === "'") {
      const r = readString(text, i, limit)
      if (!r.closed) return -1
      i = r.end
      continue
    }
    if (c === '\\') {
      i += 2
      continue
    }
    if (c === open) depth += 1
    else if (c === close) {
      depth -= 1
      if (depth === 0) return i
    }
    i += 1
  }
  return -1
}
