import type { ElementNode, InlineNode, Literal } from './ast'
import { parseAttrList } from './attributes'
import type { DiagnosticBag } from './diagnostics'
import { literalSource, parseAction } from './literals'
import { SourceText, findMatching, isAsciiPunct, isSpace, isWordChar, readString } from './source'

const TAG = /[A-Za-z][\w-]*/y
const VARIANT = /[\w-]+/y
const PATH = /[A-Za-z_]\w*(?:\.(?:[A-Za-z_]\w*|\d+))*/y

type Mode = 'full' | 'restricted'

/**
 * Parses one line of inline content between `start` and `end` (RULEBOOK §5, §9).
 * `full` mode recognises inline elements, Markdown sigils, link shorthand,
 * references and expressions; `restricted` mode (inside `**`, `_` and link text)
 * recognises only escapes, references and expressions.
 */
export function parseInline(src: SourceText, start: number, end: number, diags: DiagnosticBag): InlineNode[] {
  const p = new InlineParser(src, diags)
  const { nodes } = p.run(start, end, 'full', false)
  return normalizeInline(nodes)
}

class InlineParser {
  constructor(
    private readonly src: SourceText,
    private readonly diags: DiagnosticBag,
  ) {}

  run(start: number, end: number, mode: Mode, stopAtCloser: boolean): { nodes: InlineNode[]; i: number } {
    const text = this.src.text
    const nodes: InlineNode[] = []
    let buf = ''
    let bufStart = start
    const flush = (at: number) => {
      if (buf) nodes.push({ kind: 'text', value: buf, span: this.src.span(bufStart, at) })
      buf = ''
    }
    const literal = (s: string, at: number) => {
      if (!buf) bufStart = at
      buf += s
    }

    let i = start
    while (i < end) {
      const c = text[i] as string

      if (c === '\\' && i + 1 < end && isAsciiPunct(text[i + 1])) {
        literal(text[i + 1] as string, i)
        i += 2
        continue
      }

      if (mode === 'full' && c === '<' && text[i + 1] === '/') {
        if (stopAtCloser) {
          flush(i)
          return { nodes, i }
        }
        flush(i)
        this.diags.error('unexpected-closer', '`</` has no inline element to close.', this.src.span(i, i + 2), 'Escape it as `\\</` to show it as text.')
        i += 2
        continue
      }

      if (mode === 'full' && c === '/' && text[i + 1] === '>') {
        const r = this.inlineElement(i, end)
        if (r) {
          flush(i)
          nodes.push(r.node)
          i = r.i
          continue
        }
        literal('/>', i)
        i += 2
        continue
      }

      if (mode === 'full' && c === '*' && text[i + 1] === '*') {
        const r = this.emphasis(i, end, '**', 'strong')
        if (r) {
          flush(i)
          nodes.push(r.node)
          i = r.i
          continue
        }
        literal('**', i)
        i += 2
        continue
      }

      if (mode === 'full' && c === '_') {
        const r = this.emphasis(i, end, '_', 'em')
        if (r) {
          flush(i)
          nodes.push(r.node)
          i = r.i
          continue
        }
        literal('_', i)
        i += 1
        continue
      }

      if (mode === 'full' && c === '`') {
        const close = text.indexOf('`', i + 1)
        if (close > i + 1 && close < end) {
          flush(i)
          nodes.push(this.element('code', 'code', i, close + 1, [
            { kind: 'text', value: text.slice(i + 1, close), span: this.src.span(i + 1, close) },
          ]))
          i = close + 1
          continue
        }
        literal('`', i)
        i += 1
        continue
      }

      if (mode === 'full' && c === '#' && (text[i + 1] === '"' || text[i + 1] === "'")) {
        const r = this.linkShorthand(i, end)
        if (r) {
          flush(i)
          nodes.push(r.node)
          i = r.i
          continue
        }
        literal('#', i)
        i += 1
        continue
      }

      if ((c === '&' || c === '$' || c === '@') && !isWordChar(text[i - 1]) && /[A-Za-z_]/.test(text[i + 1] ?? '')) {
        const r = this.reference(i, end)
        if (r) {
          flush(i)
          nodes.push(r.node)
          i = r.i
          continue
        }
      }

      if (c === '{') {
        const close = findMatching(text, i, end)
        if (close < 0) {
          this.diags.error('unclosed-inline', 'The expression `{` is not closed with `}`.', this.src.span(i), 'Escape a literal brace as `\\{`.')
          literal('{', i)
          i += 1
          continue
        }
        flush(i)
        nodes.push({ kind: 'expr', source: text.slice(i + 1, close).trim(), span: this.src.span(i, close + 1) })
        i = close + 1
        continue
      }

      literal(c, i)
      i += 1
    }
    flush(i)
    return { nodes, i }
  }

  private element(tag: string, sugar: ElementNode['sugar'], start: number, end: number, content: InlineNode[]): ElementNode {
    const span = this.src.span(start, end)
    const el: ElementNode = { kind: 'element', flavor: 'inline', tag, variants: [], attrs: [], children: [], content, span, tagSpan: span }
    if (sugar) el.sugar = sugar
    return el
  }

  /** `/> tag[.variant] [attrs]: content </` */
  private inlineElement(start: number, end: number): { node: ElementNode; i: number } | null {
    const text = this.src.text
    let j = start + 2
    while (isSpace(text[j])) j += 1
    TAG.lastIndex = j
    const tm = TAG.exec(text)
    if (!tm || tm.index !== j || j >= end) {
      this.diags.error('invalid-syntax', 'Expected a tag name after `/>`.', this.src.span(start, start + 2), 'Write `/> tag: content </`, or escape a literal `/>` as `\\/>`.')
      return null
    }
    const tag = tm[0]
    const tagSpan = this.src.span(j, j + tag.length)
    const tagEnd = j + tag.length
    j = tagEnd
    const variants: ElementNode['variants'] = []
    while (text[j] === '.' && j < end) {
      VARIANT.lastIndex = j + 1
      const vm = VARIANT.exec(text)
      if (!vm || vm.index !== j + 1) break
      variants.push({ name: vm[0], span: this.src.span(j + 1, j + 1 + vm[0].length) })
      j += 1 + vm[0].length
    }
    while (isSpace(text[j])) j += 1
    let attrs: ElementNode['attrs'] = []
    if (text[j] === '[' && j < end) {
      const r = parseAttrList(this.src, j, end, this.diags)
      attrs = r.attrs
      j = r.end
      while (isSpace(text[j])) j += 1
    }
    if (text[j] === ':' && j < end) j += 1
    else {
      this.diags.error('missing-colon', `\`/> ${tag}\` needs \`:\` before its content.`, this.src.span(start, j), `Write \`/> ${tag}: … </\`, or \`/> ${tag}: </\` when it is empty.`)
    }
    const inner = this.run(j, end, 'full', true)
    let i = inner.i
    if (text[i] === '<' && text[i + 1] === '/' && i < end) i += 2
    else {
      this.diags.error('unclosed-inline', `\`/> ${tag}\` is not closed with \`</\` on the same line.`, this.src.span(start, tagEnd), 'Inline elements cannot span lines; add `</` before the end of the line.')
    }
    const el: ElementNode = {
      kind: 'element',
      flavor: 'inline',
      tag,
      variants,
      attrs,
      children: [],
      content: trimEdges(inner.nodes),
      span: this.src.span(start, i),
      tagSpan,
    }
    return { node: el, i }
  }

  /** `**…**` and `_…_` with the flanking rules of D19. */
  private emphasis(start: number, end: number, mark: '**' | '_', tag: 'strong' | 'em'): { node: ElementNode; i: number } | null {
    const text = this.src.text
    const n = mark.length
    const first = text[start + n]
    if (first === undefined || start + n >= end || /\s/.test(first)) return null
    if (mark === '_' && (isAlnum(text[start - 1]) || first === '_')) return null
    let k = start + n + 1
    while (k < end) {
      if (text[k] === '\\') {
        k += 2
        continue
      }
      if (text.startsWith(mark, k) && !/\s/.test(text[k - 1] ?? ' ')) {
        if (mark === '**' || !isAlnum(k + 1 < end ? text[k + 1] : undefined)) {
          const inner = this.run(start + n, k, 'restricted', false)
          return { node: this.element(tag, tag, start, k + n, inner.nodes), i: k + n }
        }
      }
      k += 1
    }
    return null
  }

  /** `#'text'[url=… title=…]` (RULEBOOK §9.3). */
  private linkShorthand(start: number, end: number): { node: ElementNode; i: number } | null {
    const text = this.src.text
    const r = readString(text, start + 1, end)
    if (!r.closed) return null
    let j = r.end
    while (isSpace(text[j])) j += 1
    if (text[j] !== '[' || j >= end) return null
    const attrs = parseAttrList(this.src, j, end, this.diags)
    const inner = this.run(start + 2, r.end - 1, 'restricted', false)
    const el = this.element('link', 'link', start, attrs.end, trimEdges(inner.nodes))
    el.attrs = attrs.attrs
    return { node: el, i: attrs.end }
  }

  /** `&path`, `$path`, `@action` or `@action(args)` (RULEBOOK §9.4). */
  private reference(start: number, end: number): { node: InlineNode; i: number } | null {
    const text = this.src.text
    const sigil = text[start] as '&' | '$' | '@'
    PATH.lastIndex = start + 1
    const m = PATH.exec(text)
    if (!m || m.index !== start + 1) return null
    // The path may not run past the end of this content run (e.g. `_&name_`).
    let path = m[0].slice(0, Math.max(0, end - start - 1)).replace(/\.+$/, '')
    if (!/^[A-Za-z_]/.test(path)) return null
    let i = start + 1 + path.length
    if (sigil !== '@') {
      return { node: { kind: 'ref', sigil, path, span: this.src.span(start, i) }, i }
    }
    let raw = text.slice(start, i)
    if (text[i] === '(') {
      const close = findMatching(text, i, end)
      if (close < 0) {
        this.diags.error('unclosed-inline', `The arguments of \`${raw}\` are not closed with \`)\`.`, this.src.span(start, i + 1))
        return { node: { kind: 'action', name: path, args: [], span: this.src.span(start, end) }, i: end }
      }
      raw = text.slice(start, close + 1)
      i = close + 1
    }
    const lit = parseAction(raw)
    if (lit.type !== 'action') {
      this.diags.error('invalid-value', `\`${raw}\` is not a valid action reference. ${(lit as Extract<Literal, { type: 'invalid' }>).reason}`, this.src.span(start, i))
      return { node: { kind: 'action', name: path, args: [], span: this.src.span(start, i) }, i }
    }
    return { node: { kind: 'action', name: lit.name, args: lit.args, span: this.src.span(start, i) }, i }
  }
}

function isAlnum(c: string | undefined): boolean {
  return c !== undefined && /[\p{L}\p{N}]/u.test(c)
}

/** Trims whitespace at the outer edges of a content run. */
function trimEdges(nodes: InlineNode[]): InlineNode[] {
  const out = [...nodes]
  const first = out[0]
  if (first?.kind === 'text') {
    const v = first.value.replace(/^\s+/, '')
    if (v) out[0] = { ...first, value: v }
    else out.shift()
  }
  const last = out[out.length - 1]
  if (last?.kind === 'text') {
    const v = last.value.replace(/\s+$/, '')
    if (v) out[out.length - 1] = { ...last, value: v }
    else out.pop()
  }
  return out
}

/** Merges adjacent text nodes, collapses whitespace runs (D19) and drops spaces around line breaks. */
export function normalizeInline(nodes: InlineNode[]): InlineNode[] {
  const out: InlineNode[] = []
  for (const n of nodes) {
    const prev = out[out.length - 1]
    if (n.kind === 'text' && prev?.kind === 'text') {
      out[out.length - 1] = { ...prev, value: prev.value + n.value, span: { ...prev.span, endLine: n.span.endLine, endColumn: n.span.endColumn } }
    } else out.push(n)
  }
  const collapsed = out.map((n) => (n.kind === 'text' ? { ...n, value: n.value.replace(/\s+/g, ' ') } : n))
  // A line break swallows the spaces around it, so the next line does not start with one.
  for (let i = 0; i < collapsed.length; i += 1) {
    const n = collapsed[i] as InlineNode
    if (n.kind !== 'element' || n.tag !== 'break') continue
    const before = collapsed[i - 1]
    if (before?.kind === 'text') collapsed[i - 1] = { ...before, value: before.value.replace(/\s+$/, '') }
    const after = collapsed[i + 1]
    if (after?.kind === 'text') collapsed[i + 1] = { ...after, value: after.value.replace(/^\s+/, '') }
  }
  return trimEdges(collapsed.filter((n) => n.kind !== 'text' || n.value !== ''))
}

/** Source form of an inline reference node, shown by renderers while references are unresolved (D22). */
export function inlineSource(n: InlineNode): string {
  switch (n.kind) {
    case 'ref':
      return n.sigil + n.path
    case 'action':
      return '@' + n.name + (n.args.length ? `(${n.args.map(literalSource).join(', ')})` : '')
    case 'expr':
      return `{${n.source}}`
    case 'text':
      return n.value
    case 'element':
      return ''
  }
}
