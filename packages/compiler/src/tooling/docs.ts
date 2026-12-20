import type { JotSymbol } from './symbols'
import type { JotFile } from '../v05/ast'
import { DiagnosticBag, type Span } from '../v05/diagnostics'
import { SourceText } from '../v05/source'
import { parseFile } from '../v05/parser'

/** Return comment ranges in the same coordinates as the source. Preserve
 * the parser's handling of quoted markers, fenced code and legacy CSS. */
export function blockComments(source: string, module = false): Span[] {
  if (!source.includes('%{')) return []
  const spans: Span[] = []
  const raw = module ? '>> script:\n' + source.replace(/^\uFEFF/, '') + '\n<< script' : source
  const src = new SourceText(raw, '0.6', (body, closer) => {
    spans.push({ ...body, endLine: closer.endLine, endColumn: closer.endColumn })
  })
  const diagnostics = new DiagnosticBag()
  parseFile(src, diagnostics)
  for (const error of diagnostics.items)
    if (error.code === 'unclosed-comment') {
      const eof = src.location(src.length)
      spans.push({ line: error.line, column: error.column + 2, endLine: eof.line, endColumn: eof.column + 1 })
    }
  return module ? spans.map((s) => ({ ...s, line: s.line - 1, endLine: s.endLine - 1 })) : spans
}

/** Prose is separate from types. A comment never changes the checked signature. */
export interface JotDoc {
  summary: string
  parameters: { name: string; text: string }[]
  returns?: string
  examples: string[]
  deprecated?: string
}

export const descriptions: Record<JotSymbol['kind'], string> = {
  state: 'Writable state. Actions and field bindings can update it.',
  derive: 'Read-only value recomputed from its dependencies.',
  let: 'Read-only binding.',
  prop: 'Read-only input.',
  store: 'Shared state and the actions that own it.',
  resource: 'Cached asynchronous data owned by a store.',
  event: 'A component reports a change to its parent.',
  component: 'A reusable Jot view with typed inputs and events.',
  action: 'Event handler called by a control.',
  fn: 'Pure function. It cannot change state.',
  record: 'Named record type.',
}

/** Only adjacent whole comment lines count. Positions come from the parser,
 * so a declaration-like string or a commented-out function creates no symbols. */
export class DocSource {
  private lines: string[]
  private blockEnds?: Set<number>
  constructor(
    source: string,
    private module = false,
  ) {
    this.lines = source.replace(/^\uFEFF/, '').split(/\r\n?|\n/)
  }

  // A line such as "%% Use %{ ... }%" can document a declaration, while
  // "%% text }%" inside a block cannot. Resolve the rare ambiguous case
  // using the same comment boundaries as the markup and script parser.
  private closesBlock(index: number): boolean {
    if (!this.blockEnds) {
      this.blockEnds = new Set(blockComments(this.lines.join('\n'), this.module).map((s) => s.endLine - 1))
    }
    return this.blockEnds.has(index)
  }

  // Store lifetimes often sit on their own line above export store.
  start(line: number, kind: JotSymbol['kind']): number {
    return kind === 'store' && /^\s*@(app|session|screen)\s*$/.test(this.lines[line - 2] ?? '') ? line - 1 : line
  }

  // The first documented directive describes a screen or component.
  screen(file: JotFile): JotDoc | undefined {
    const sites = [file.props, file.script, file.actions, file.document, ...file.meta].flatMap((node) =>
      node ? [node.span.line] : [],
    )
    for (const line of sites.sort((a, b) => a - b)) {
      const doc = this.before(line)
      if (doc) return doc
    }
  }

  before(line: number): JotDoc | undefined {
    const lines: string[] = []
    for (let i = line - 2; i >= 0; --i) {
      const match = /^[ \t]*%%(?:[ \t]?(.*))$/.exec(this.lines[i] ?? '')
      if (!match || (/\}%|%\}/.test(match[1]!) && this.closesBlock(i))) break
      lines.push(match[1]!)
    }
    if (!lines.length) return
    const result: JotDoc = { summary: '', parameters: [], examples: [] }
    let group = 'summary',
      name = '',
      text: string[] = []
    function finish() {
      const value = text.join('\n').trim()
      switch (group) {
        case 'summary':
          result.summary = value
          break
        case 'param':
        case 'field':
        case 'prop':
          if (name) result.parameters.push({ name, text: value })
          break
        case 'return':
        case 'returns':
          result.returns = value
          break
        case 'example':
          if (value) result.examples.push(value)
          break
        case 'deprecated':
          result.deprecated = value
          break
      }
    }
    for (const part of lines.reverse()) {
      const tag = /^@(param|field|prop|returns?|example|deprecated)\b[ \t]*(.*)/.exec(part)
      if (!tag) {
        text.push(part)
        continue
      }
      finish()
      group = tag[1]!
      let first = tag[2]!
      if (['param', 'field', 'prop'].includes(group)) {
        const param = /^([A-Za-z_]\w*)\b\s*(?:-\s*)?(.*)/.exec(first)
        name = param?.[1] ?? ''
        first = param?.[2] ?? first
      }
      text = [first]
    }
    finish()
    return result
  }
}

export function documentationFor(symbol: JotSymbol): string {
  return symbol.documentation?.summary || descriptions[symbol.kind]
}

/** Documentation comes from workspace sources. Keep links, HTML and command
 * URIs inert, including in editors that enable trusted Markdown. */
export function docText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/[\\`*_{}[\]()#+!|~]/g, '\\$&')
}

export function docCode(value: string, language = 'jot'): string {
  let fence = '```'
  while (value.includes(fence)) fence += '`'
  return fence + language + '\n' + value + '\n' + fence
}

export function docMarkdown(symbol: JotSymbol): string {
  const doc = symbol.documentation
  const output = [docText(documentationFor(symbol))]
  if (doc?.deprecated !== undefined) output.unshift('**Deprecated** ' + docText(doc.deprecated))
  for (const param of doc?.parameters ?? []) {
    if (param.text) output.push('`' + param.name + '` — ' + docText(param.text))
  }
  if (doc?.returns) output.push('**Returns** ' + docText(doc.returns))
  for (const example of doc?.examples ?? []) output.push(docCode(example))
  return output.join('\n\n')
}
