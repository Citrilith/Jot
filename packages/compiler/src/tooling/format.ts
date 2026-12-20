import type { AttrNode, ControlNode, ElementNode } from '../v05/ast'
import { type Diagnostic, type Span, DiagnosticBag } from '../v05/diagnostics'
import { parseFile } from '../v05/parser'
import { SourceText } from '../v05/source'
import { TAGS } from '../v06/vocab'
import { type SourceEdit, type Transform, SourceBuffer, byPosition, commentEdits, controlEdits, range, walk } from './source'

export interface FormatOptions {
  /** One indentation level. Set to false to keep existing indentation. */
  indent?: string | false
  configOnly?: boolean
}

interface Closed {
  node: ControlNode | ElementNode
  marker: Span
  named: boolean
  complex: boolean
}

function indentation(unit?: string | false) {
  if (unit === false) return false
  return unit && /^[ \t]{1,16}$/.test(unit) ? unit : '  '
}

/** A conservative markup formatter. It only edits whitespace at known tokens
 * and structural delimiters, including Jot block comment delimiters. */
export function formatJot(source: string, options: FormatOptions = {}): Transform {
  const buffer = new SourceBuffer(source)
  const unit = indentation(options.indent)
  const bag = new DiagnosticBag()
  const closed: Closed[] = []
  const edits: SourceEdit[] = []
  let previousMultiline = 0
  const file = parseFile(new SourceText(source, '0.6', commentEdits(buffer, edits)), bag, {
    configOnly: options.configOnly,
    onControl: controlEdits(buffer, edits),
    onClose(node, marker, named) {
      const complex = marker.line - node.span.line >= 10 || previousMultiline > node.span.line
      if (marker.line > node.span.line) previousMultiline = node.span.line
      if (node.kind === 'element' && node.closerVariant) {
        const variant = node.variants[0]?.name ?? TAGS[node.tag ?? '']?.defaultVariant
        if (node.closerVariant.name !== variant) bag.error('mismatched-closer', 'The named variant must match the open block.', marker)
      }
      closed.push({ node, marker, named, complex })
    },
  })
  if (bag.hasErrors()) return { source, edits: [], diagnostics: bag.items }
  const indented = new Set<number>()
  const depths = new Map<ElementNode | ControlNode, number>()
  function indent(span: Span, depth: number) {
    if (!unit || indented.has(span.line)) return
    const prefix = range(span.line, 1, span.column)
    const before = buffer.get(prefix)
    if (!/^[ \t]*$/.test(before)) return
    const after = unit.repeat(depth)
    if (before !== after) edits.push({ span: prefix, title: 'Indent markup', newText: after })
    indented.add(span.line)
  }
  function attributes(attrs: AttrNode[]) {
    for (const attr of attrs) {
      const end = (attr.breakpoint?.span ?? attr.keySpan).endColumn
      if (attr.keySpan.line !== attr.valueSpan.line || end >= attr.valueSpan.column) continue
      const gap = range(attr.keySpan.line, end, attr.valueSpan.column)
      const before = buffer.get(gap)
      if (before !== '=' && /^[ \t]*=[ \t]*$/.test(before)) {
        edits.push({ span: gap, title: 'Tighten assignment', newText: '=' })
      }
    }
  }
  for (const decl of [...file.meta, ...file.styles, file.props, file.actions, file.script]) {
    if (decl) attributes(decl.attrs)
  }
  walk(file, (node, depth) => {
    if (node.kind === 'element' || node.kind === 'for' || node.kind === 'if' || node.kind === 'boundary') depths.set(node, depth)
    if (node.kind === 'element' && !node.sugar) attributes(node.attrs)
    if (node.kind === 'if' || node.kind === 'boundary') for (const branch of node.branches) indent(branch.span, depth)
    if (node.kind === 'element' && node.flavor !== 'inline' || node.kind === 'for' ||
        node.kind === 'item' || node.kind === 'textline') indent(node.span, depth)
  })
  for (const { node, marker, named, complex } of closed) {
    const depth = depths.get(node)!
    const prefix = buffer.line(marker.line).slice(0, marker.column - 1)
    if (!prefix.trim()) indent(marker, depth)
    if (node.kind !== 'element' || !node.tag || named || !complex) continue
    // A named closer is only legal on its own line.
    const start = prefix.trim() ? prefix.trimEnd().length + 1 : marker.column
    const padding = unit ? unit.repeat(depth) : buffer.line(node.span.line).match(/^[ \t]*/)?.[0] ?? ''
    const newText = (prefix.trim() ? buffer.newline + padding : '') + '< ' + node.tag
    edits.push({ span: range(marker.line, start, marker.column + 1), title: 'Name closing tag', newText })
  }
  return { source: buffer.apply(edits), edits: edits.sort(byPosition), diagnostics: bag.items }
}

/** A quick fix must account for both delimiters and exactly one child. Refuse
 * ambiguous text, sibling markup and incomplete lines. Preserve the comment. */
export function splitNestedBlock(source: string, diagnostic: Pick<Diagnostic, 'code' | 'line' | 'column'>, indent?: string): SourceEdit | undefined {
  const { code, line, column } = diagnostic
  if (code !== 'structural-in-text' || line < 1 || column < 2) return
  const buffer = new SourceBuffer(source)
  const raw = buffer.line(line)
  const parent = raw.slice(0, column - 1).trimEnd()
  const rest = raw.slice(column - 1)
  if (!/^[ \t]*>(?!>)/.test(parent) || !parent.endsWith(':')) return
  const match = /^((?:!?>)(?!>).+?)[ \t]+<([ \t]*(?:%.*)?)$/.exec(rest)
  if (!match) return
  const child = match[1]!
  if (!child.startsWith('!>') && !/[ \t]<$/.test(child)) return
  if (/[ \t]<(?!\/|$)|[ \t]!?>/.test(child)) return
  const pad = parent.match(/^[ \t]*/)![0]
  const unit = indentation(indent) || '  '
  const newText = [parent, pad + unit + child, pad + '<' + match[2]].join(buffer.newline)
  const bag = new DiagnosticBag()
  const file = parseFile(new SourceText('>> document:\n' + newText + '\n<<', '0.6'), bag)
  const outer = file.document?.children[0]
  if (bag.hasErrors() || outer?.kind !== 'element' || outer.children.length !== 1) return
  const inner = outer.children[0]
  if (inner?.kind !== 'element' || !inner.tag || !Object.hasOwn(TAGS, inner.tag)) return
  if (outer.tag && TAGS[outer.tag]?.model !== 'block') return
  if (!TAGS[inner.tag]!.forms.includes(inner.flavor)) return
  return { span: range(line, 1, raw.length + 1), title: 'Move the nested block to its own line', newText }
}
