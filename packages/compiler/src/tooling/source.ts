import type { BlockChild, ElementNode, InlineNode, JotFile } from '../v05/ast'
import type { Diagnostic, Span } from '../v05/diagnostics'

export interface SourceEdit {
  span: Span
  newText: string
  title: string
}

export interface Transform {
  source: string
  edits: SourceEdit[]
  diagnostics: Diagnostic[]
}

/** Parser positions are UTF-16, one based, excluding the initial BOM. Keep the
 * original string so applying an edit preserves even mixed line endings. */
export class SourceBuffer {
  readonly starts: number[]
  readonly newline: string

  constructor(readonly source: string) {
    this.starts = [source.charCodeAt(0) === 0xfeff ? 1 : 0]
    for (const m of source.matchAll(/\r\n|\r|\n/g)) this.starts.push(m.index! + m[0].length)
    this.newline = source.match(/\r\n|\r|\n/)?.[0] ?? '\n'
  }

  at(line: number, column: number) { return this.starts[line - 1]! + column - 1 }
  get(span: Span) {
    return this.source.slice(this.at(span.line, span.column), this.at(span.endLine, span.endColumn))
  }
  line(n: number) { return this.source.slice(this.starts[n - 1], this.starts[n]).replace(/[\r\n]+$/, '') }

  apply(edits: readonly SourceEdit[]) {
    const parts: string[] = []
    let offset = 0
    for (const { span: s, newText } of [...edits].sort(byPosition)) {
      const start = this.at(s.line, s.column), end = this.at(s.endLine, s.endColumn)
      if (!(start >= offset && end >= start && end <= this.source.length)) throw new Error('Invalid or overlapping Jot edits.')
      parts.push(this.source.slice(offset, start), newText)
      offset = end
    }
    return parts.join('') + this.source.slice(offset)
  }
}

/** Leave the body untouched. A separating space prevents the last literal
 * percent in the body from swallowing the new close as a legacy marker. */
export function commentEdits(buffer: SourceBuffer, edits: SourceEdit[], conflict?: (body: Span) => void) {
  return (body: Span, closer: Span) => {
    if (buffer.get(closer) !== '%}') return
    const text = buffer.get(body)
    if (text.includes('}%')) {
      conflict?.(body)
      return
    }
    edits.push({ span: closer, newText: text.endsWith('%') ? ' }%' : '}%', title: 'Mirror the block comment closer' })
  }
}

/** The parser supplies only a matched control marker and any header padding. */
export function controlEdits(buffer: SourceBuffer, edits: SourceEdit[]) {
  return (span: Span, closing: boolean) => {
    const newText = closing ? '<~' : '~> '
    if (buffer.get(span) !== newText) edits.push({ span, newText, title: 'Use 0.6 control markers' })
  }
}

export function byPosition(a: SourceEdit, b: SourceEdit) {
  return a.span.line - b.span.line || a.span.column - b.span.column || a.span.endColumn - b.span.endColumn
}

export function range(line: number, column: number, endColumn: number): Span {
  return { line, column, endLine: line, endColumn }
}

export type Child = BlockChild | InlineNode

/** Visits markup nodes, including items, branches and nested inline elements.
 * Text, code, comments, scripts and styles are never scanned as markup. */
export function walk(file: JotFile, visit: (node: Child, depth: number, form?: ElementNode) => void) {
  function children(nodes: Child[], depth: number, form?: ElementNode) {
    for (const child of nodes) {
      visit(child, depth, form)
      switch (child.kind) {
        case 'element': {
          const scope = child.tag === 'form' ? child : form
          children(child.children, depth + 1, scope)
          children(child.content, depth, scope)
          break
        }
        case 'item':
        case 'textline': children(child.content, depth, form); break
        case 'for': children(child.children, depth + 1, form); break
        case 'boundary':
        case 'if': for (const branch of child.branches) children(branch.children, depth + 1, form); break
      }
    }
  }
  if (file.document) children(file.document.children, 1)
}
