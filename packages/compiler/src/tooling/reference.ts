import { documentationFor, docCode, docText, type JotDoc } from './docs'
import type { JotSymbol, Outline } from './symbols'

export interface ApiItem {
  kind: JotSymbol['kind'] | 'field' | 'parameter'
  name: string
  signature: string
  summary: string
  line: number
  column: number
  exported?: boolean
  documentation?: JotDoc
  children: ApiItem[]
}

export interface ApiPage {
  file: string
  description: string
  symbols: ApiItem[]
}

/** Project paths are relative display names supplied by the host. Only
 * declaration information crosses the boundary, never state or function bodies. */
export function apiPage(file: string, info: Outline, includeImports = false): ApiPage {
  function item(s: JotSymbol, parent?: JotSymbol): ApiItem {
    const kind = parent?.kind === 'record' ? 'field' : parent?.parameters ? 'parameter' : s.kind
    const site = s.origin?.span ?? s.span
    return {
      name: s.name,
      kind,
      signature: s.detail,
      line: site.line,
      column: site.column,
      exported: s.exported,
      documentation: s.documentation,
      summary: kind === 'field' || kind === 'parameter' ? (s.documentation?.summary ?? '') : documentationFor(s),
      children: (s.members ?? []).map((m) => item(m, s)),
    }
  }
  return {
    file,
    description: info.documentation?.summary ?? '',
    symbols: info.symbols
      .filter(
        (s) =>
          includeImports ||
          !s.imported ||
          s.kind === 'prop' ||
          s.kind === 'event' ||
          (s.kind === 'action' && !s.origin),
      )
      .map((s) => item(s))
      .sort((a, b) => a.line - b.line || a.column - b.column),
  }
}

export function apiMarkdown(pages: ApiPage[]): string {
  const lines = ['# Jot API reference']
  function describe(entry: ApiItem, level: number) {
    const heading = '#'.repeat(level)
    lines.push(heading + ' ' + entry.kind + ' `' + entry.name + '`', docCode(entry.signature, 'jotscript'))
    if (entry.documentation?.deprecated != null)
      lines.push('**Deprecated** ' + docText(entry.documentation.deprecated))
    if (entry.summary) lines.push(docText(entry.summary))
    const fields = entry.children.filter((m) => ['parameter', 'field', 'prop'].includes(m.kind))
    if (fields.length)
      lines.push(
        fields.map((f) => '- `' + f.signature + '`' + (f.summary ? ' — ' + docText(f.summary) : '')).join('\n'),
      )
    if (entry.documentation?.returns) lines.push('**Returns** ' + docText(entry.documentation.returns))
    for (const value of entry.documentation?.examples ?? []) lines.push(docCode(value, 'jotscript'))
    for (const other of entry.children) if (!fields.includes(other)) describe(other, level + 1)
  }
  for (const page of pages) {
    lines.push('## ' + docText(page.file))
    if (page.description) lines.push(docText(page.description))
    for (const entry of page.symbols) describe(entry, 3)
  }
  return lines.join('\n\n') + '\n'
}
