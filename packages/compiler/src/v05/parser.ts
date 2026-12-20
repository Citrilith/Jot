import type {
  AttrNode,
  BlockChild,
  BoundaryArm,
  BoundaryNode,
  ConfigEntry,
  ConfigNode,
  ConfigSection,
  ControlNode,
  DeclarationBlock,
  ElementNode,
  Flavor,
  IfNode,
  JotFile,
} from './ast'
import { parseAttrList } from './attributes'
import type { DiagnosticBag, Span } from './diagnostics'
import { parseExpr, splitPath } from './expr'
import { parseInline } from './inline'
import { SourceText, findMatching, isSpace, readString } from './source'

const NAME = /[A-Za-z][\w-]*/y
const VARIANT = /[\w-]+/y
const CLOSER = /^<\s*(?:([A-Za-z][\w-]*)(?:\.([\w-]+))?)?\s*(?:%.*)?$/
const DIRECTIVE_CLOSER = /^<<\s*(?:([A-Za-z][\w-]*))?\s*(?:%.*)?$/

export const KNOWN_DIRECTIVES = ['meta', 'style', 'config', 'document'] as const
export const RESERVED_DIRECTIVES = ['script', 'import', 'export', 'component', 'props'] as const

interface Frame {
  /** The open block; `null` for the document root and for control flow. */
  node: ElementNode | null
  children: BlockChild[]
  /** Set for an open `~ for` or `~ if`. */
  control?: ControlNode
}

const CONTROL_KEYWORD = /^\s*(for|if|else\s+if|else|async|while|each|elif|end)(?=[\s(:]|$)/
const FOR_HEAD = /^\s*([&$])([A-Za-z_]\w*(?:\.(?:[A-Za-z_]\w*|\d+))*)\s+as\s+\$([A-Za-z_]\w*)(?:\s*,\s*\$([A-Za-z_]\w*))?\s*$/

export interface ParseOptions {
  /** Parsing `jotl.config.jot`: only `>> config:` is allowed and no document is required (D15). */
  configOnly?: boolean
  /** Observe matched delimiters for editor tooling without changing the AST. */
  onClose?(node: ElementNode | ControlNode, marker: Span, named: boolean): void
  /** Report only structural control prefixes, never text, fences or embedded languages. */
  onControl?(marker: Span, closing: boolean): void
  /** Certain post-marker comments were always single-line in 0.5. */
  onLegacyLineComment?(marker: Span): void
}

/** Parses a v0.5 `.jot` file into an AST (RULEBOOK §2–§9). Never throws; problems go to `diags`. */
export function parseFile(src: SourceText, diags: DiagnosticBag, options: ParseOptions = {}): JotFile {
  const file = new Parser(src, diags, options).file(options.configOnly === true)
  if (options.configOnly) {
    for (const d of file.directives) {
      if (d.name !== 'config') {
        diags.error('invalid-config', `\`jotl.config.jot\` may contain only \`>> config:\`, not \`>> ${d.name}\`.`, d.span)
      }
    }
  }
  return file
}

class Parser {
  private i = 0
  private readonly text: string

  constructor(
    private readonly src: SourceText,
    private readonly diags: DiagnosticBag,
    private readonly options: ParseOptions,
  ) {
    this.text = src.text
  }

  // ── top level ────────────────────────────────────────────────────────

  file(configOnly: boolean): JotFile {
    const file: JotFile = { meta: [], styles: [], directives: [] }
    let reportedStray = false
    while (this.i < this.text.length) {
      this.skipSpaces()
      const lineEnd = this.src.lineEnd(this.i)
      const rest = this.text.slice(this.i, lineEnd)
      if (rest.trim() === '') {
        this.i = lineEnd + 1
        continue
      }
      if (rest.startsWith('%{')) {
        this.skipBlockComment()
        continue
      }
      if (rest.startsWith('%')) {
        this.i = lineEnd + 1
        continue
      }
      if (rest.startsWith('>>')) {
        reportedStray = false
        this.directive(file)
        continue
      }
      if (!reportedStray) {
        if (rest.startsWith('<<')) {
          this.diags.error('unexpected-closer', '`<<` has no directive to close.', this.src.span(this.i, this.i + 2))
        } else {
          this.diags.error(
            'unexpected-content',
            'Content must be inside a directive.',
            this.src.span(this.i, lineEnd),
            'Put markup inside `>> document:` … `<<`.',
          )
          reportedStray = true
        }
      }
      this.i = lineEnd + 1
    }
    if (!file.document && !configOnly) {
      this.diags.error('missing-document', 'The file has no `>> document:` directive.', this.src.span(0, 0), 'Add `>> document:` … `<<` around the markup.')
    }
    return file
  }

  private directive(file: JotFile): void {
    const start = this.i
    let j = start + 2
    while (isSpace(this.text[j])) j += 1
    const name = this.match(NAME, j)
    if (!name) {
      this.diags.error('invalid-syntax', 'Expected a directive name after `>>`.', this.src.span(start, start + 2), 'Directives are `meta`, `style`, `config` and `document`.')
      this.i = this.src.lineEnd(start) + 1
      return
    }
    const nameSpan = this.src.span(j, j + name.length)
    file.directives.push({ name, span: nameSpan })
    j += name.length

    const known = (KNOWN_DIRECTIVES as readonly string[]).includes(name)
      || (this.src.edition === '0.6' && ['props', 'actions', 'script'].includes(name))
    if (!known) {
      if ((RESERVED_DIRECTIVES as readonly string[]).includes(name)) {
        this.diags.error('unsupported-directive', `\`>> ${name}\` is not part of JOTL v0.5.`, nameSpan, name === 'script' ? 'Client-side script is not supported; data and actions come from the host app (see RULEBOOK §17).' : 'Imports and components are planned (RULEBOOK §19).')
      } else {
        this.diags.error('unknown-directive', `Unknown directive \`>> ${name}\`.`, nameSpan, 'Directives are `meta`, `style`, `config` and `document`.')
      }
      this.skipUnknownDirective(j)
      return
    }

    while (isSpace(this.text[j])) j += 1
    let attrs: AttrNode[] = []
    if (this.text[j] === '[') {
      const r = parseAttrList(this.src, j, this.text.length, this.diags)
      attrs = r.attrs
      j = r.end
      while (isSpace(this.text[j])) j += 1
    }
    const hasColon = this.text[j] === ':'
    if (hasColon) j += 1
    const span = this.src.span(start, j)

    switch (name) {
      case 'props':
      case 'actions':
      case 'script': {
        this.expectLineEnd(j)
        const block: DeclarationBlock = { span, attrs }
        if (hasColon) {
          const offset = this.i
          this.i = this.directiveEnd()
          block.body = { source: this.text.slice(offset, this.i), offset }
          this.directiveCloser(name, span)
        }
        if (file[name]) this.diags.error('duplicate-directive', `A file may have only one \`>> ${name}\`.`, nameSpan)
        else file[name] = block
        return
      }
      case 'meta': {
        if (hasColon) this.diags.error('invalid-syntax', '`>> meta` takes attributes only.', span, 'Write `>> meta [title="…"]`.')
        this.expectLineEnd(j)
        file.meta.push({ attrs, span })
        return
      }
      case 'style': {
        if (!hasColon) {
          this.expectLineEnd(j)
          file.styles.push({ attrs, span })
          return
        }
        const node: JotFile['styles'][number] = { attrs, span }
        const css = this.styleBody(j, node)
        if (css !== undefined) node.css = css
        file.styles.push(node)
        return
      }
      case 'config':
      case 'document': {
        if (attrs.length) this.diags.error('unknown-attribute', `\`>> ${name}\` takes no attributes.`, attrs[0]!.span)
        if (!hasColon) this.diags.error('missing-colon', `\`>> ${name}\` needs \`:\`.`, span, `Write \`>> ${name}:\`.`)
        this.expectLineEnd(j)
        const duplicate = name === 'config' ? file.config !== undefined : file.document !== undefined
        if (duplicate) this.diags.error('duplicate-directive', `A file may have only one \`>> ${name}:\`.`, nameSpan)
        if (name === 'config') {
          const cfg = this.configBody(span)
          if (!duplicate) file.config = cfg
        } else {
          const children = this.documentBody(span)
          if (!duplicate) file.document = { children, span }
        }
        return
      }
    }
  }

  /** Consumes a `<<` line that closes `name`; reports a missing or mismatched closer. */
  private directiveCloser(name: string, opener: Span): void {
    if (this.i >= this.text.length) {
      this.diags.error('unclosed-directive', `\`>> ${name}:\` is not closed with \`<<\`.`, opener, `Add \`<< ${name}\` after its content.`)
      return
    }
    this.skipSpaces()
    const lineEnd = this.src.lineEnd(this.i)
    const line = this.text.slice(this.i, lineEnd)
    if (!line.startsWith('<<')) {
      // Another directive started first.
      this.diags.error('unclosed-directive', `\`>> ${name}:\` is not closed with \`<<\`.`, opener, `Add \`<< ${name}\` before the next directive.`)
      return
    }
    const m = DIRECTIVE_CLOSER.exec(line.trimEnd())
    if (!m) {
      this.diags.error('invalid-syntax', `Unexpected text after \`<<\`.`, this.src.span(this.i, lineEnd), `Write \`<<\` or \`<< ${name}\`.`)
    } else if (m[1] && m[1] !== name) {
      this.diags.error('mismatched-closer', `\`<< ${m[1]}\` closes \`>> ${name}:\`.`, this.src.span(this.i, this.i + line.trimEnd().length), `Write \`<< ${name}\`.`)
    }
    this.afterMarker(this.i, lineEnd)
  }

  private skipUnknownDirective(from: number): void {
    let j = from
    const lineEnd = this.src.lineEnd(from)
    // Skip a possible attribute list or name (`>> component Counter [x]:`).
    const colon = this.findColonOnLine(j, lineEnd)
    if (colon < 0) {
      this.i = lineEnd + 1
      return
    }
    j = colon + 1
    while (isSpace(this.text[j])) j += 1
    const rest = this.text.slice(j, lineEnd).trim()
    if (rest.startsWith('{')) {
      const close = this.braceEnd(j)
      this.i = close < 0 ? this.text.length : close + 1
      this.consumeOptionalDirectiveCloser()
      return
    }
    if (rest !== '' && !rest.startsWith('%')) {
      this.i = lineEnd + 1
      return
    }
    // Body until the matching `<<` line, counting nested `>> x:` openers.
    let depth = 0
    let p = lineEnd + 1
    while (p < this.text.length) {
      const le = this.src.lineEnd(p)
      const line = this.text.slice(p, le).trim()
      if (line.startsWith('<<')) {
        if (depth === 0) {
          this.i = le + 1
          return
        }
        depth -= 1
      } else if (line.startsWith('>>') && /:\s*(%.*)?$/.test(line)) depth += 1
      p = le + 1
    }
    this.i = this.text.length
  }

  private findColonOnLine(from: number, lineEnd: number): number {
    let j = from
    while (j < lineEnd) {
      const c = this.text[j]
      if (c === '"' || c === "'") {
        j = readString(this.text, j, lineEnd).end
        continue
      }
      if (c === ':') return j
      if (c === '%') return -1
      j += 1
    }
    return -1
  }

  // ── style and config bodies ─────────────────────────────────────────

  private styleBody(afterColon: number, node: JotFile['styles'][number]): string | undefined {
    let j = afterColon
    while (j < this.text.length && /\s/.test(this.text[j] as string)) j += 1
    if (this.text[j] === '{') {
      const close = this.braceEnd(j)
      if (close < 0) {
        this.diags.error('unclosed-directive', 'The style body is not closed with `}`.', this.src.span(j))
        this.i = this.text.length
        return undefined
      }
      const css = dedent(this.text.slice(j + 1, close))
      this.i = close + 1
      this.consumeOptionalDirectiveCloser()
      return css
    }
    // A directive marker inside a JotStyle comment is literal.
    this.expectLineEnd(afterColon)
    const start = this.i
    if (this.src.edition === '0.6') {
      const style = { css: node.attrs.some(a => a.key === 'ref' || a.key === 'type' && 'value' in a.value && a.value.value === 'css') }
      this.i = this.directiveEnd('style', style)
      if (!style.css) node.range = { start, end: this.i }
    }
    while (this.i < this.text.length) {
      const lineStart = this.i
      this.skipSpaces()
      if (this.text.startsWith('<<', this.i) || this.text.startsWith('>>', this.i)) {
        const css = dedent(this.text.slice(start, lineStart))
        this.directiveCloser('style', this.src.span(afterColon))
        return css
      }
      this.i = this.src.lineEnd(this.i) + 1
    }
    this.diags.error('unclosed-directive', '`>> style:` is not closed with `<<`.', this.src.span(afterColon))
    return dedent(this.text.slice(start))
  }

  /** After a `{…}` body: an optional `<<`/`<< name` on the same or the next non-blank line. */
  private consumeOptionalDirectiveCloser(): void {
    let j = this.i
    while (isSpace(this.text[j])) j += 1
    if (this.text.startsWith('<<', j)) {
      this.afterMarker(j, this.src.lineEnd(j))
      return
    }
    this.expectLineEnd(j)
    let p = this.i
    while (p < this.text.length) {
      const le = this.src.lineEnd(p)
      const line = this.text.slice(p, le).trim()
      if (line === '' || (line.startsWith('%') && !line.startsWith('%{'))) {
        p = le + 1
        continue
      }
      if (DIRECTIVE_CLOSER.test(line)) this.afterMarker(p, le)
      return
    }
  }

  private braceEnd(open: number): number {
    let depth = 0
    let j = open
    while (j < this.text.length) {
      const c = this.text[j]
      if (c === '"' || c === "'") {
        const r = readString(this.text, j, this.text.length)
        j = r.end
        continue
      }
      if (c === '{') depth += 1
      else if (c === '}') {
        depth -= 1
        if (depth === 0) return j
      }
      j += 1
    }
    return -1
  }

  /** Line that closes (or interrupts) the current directive. */
  private directiveEnd(language: 'script' | 'style' | 'config' = 'script', style?: { css: boolean }): number {
    let p = this.i
    let brackets = 0
    while (p < this.text.length) {
      let le = this.src.lineEnd(p)
      const line = this.text.slice(p, le).trimStart()
      if (line.startsWith('<<') || line.startsWith('>>')) return p
      // Do not mistake a line in a block comment for the end of the
      // enclosing language. Skip strings and line comments first.
      if (this.src.edition === '0.6') for (let j = p; j < le; j++) {
        const c = this.text[j]
        if (c === '"' || c === "'" && language !== 'script') {
          const quote = c
          while (++j < le && this.text[j] !== quote) if (this.text[j] === '\\') j++
        } else if (style && c === '/' && this.text[j+1] === '*') {
          // An ordinary CSS comment may itself contain Jot-looking markers.
          const end = this.text.indexOf('*/', j + 2)
          if (end < 0) return this.text.length
          j = end + 1
          le = this.src.lineEnd(j)
        } else if (style && c === '[') brackets++
        else if (style && c === ']') brackets = Math.max(0, brackets - 1)
        // Infer legacy CSS from a rule body, never a brace in a quoted
        // string, comment or JotStyle property. Includes CSS keyframes.
        else if (style && c === '{' && !brackets) style.css = true
        else if (c === '/' && this.text[j+1] === '/' && language === 'script') break
        else if (c === '%' && !style?.css) {
          if (this.text[j+1] !== '{') break
          const end = this.src.blockCommentEnd(j, this.text.length, language !== 'config')
          if (end < 0) {
            this.diags.error('unclosed-comment', 'Close the block comment with `}%`.', this.src.span(j, j+2))
            return this.text.length
          }
          j = end + 1
          le = this.src.lineEnd(j)
        }
      }
      p = le + 1
    }
    return this.text.length
  }

  /** `>> config:` body: `section { key: value … }` (RULEBOOK §16). */
  private configBody(opener: Span): ConfigNode {
    const sections: ConfigSection[] = []
    const bodyStart = this.i
    const end = this.directiveEnd('config')

    let j = bodyStart
    const skip = () => {
      while (j < end) {
        const c = this.text[j]
        if (c === ' ' || c === '\t' || c === '\n' || c === ',' || c === ';') j += 1
        else if (c === '%') {
          if (this.text[j + 1] === '{') {
            const close = this.src.blockCommentEnd(j, end)
            j = close < 0 || close > end ? end : close + 2
          } else j = Math.min(this.src.lineEnd(j), end)
        } else break
      }
    }
    while (true) {
      skip()
      if (j >= end) break
      const name = this.match(NAME, j)
      if (!name) {
        const le = Math.min(this.src.lineEnd(j), end)
        this.diags.error('invalid-config', `Unexpected \`${this.text.slice(j, le).trim()}\` in \`>> config:\`.`, this.src.span(j, le), 'Config holds sections such as `breakpoints { tablet: 768px }`.')
        j = le
        continue
      }
      const nameStart = j
      j += name.length
      while (isSpace(this.text[j])) j += 1
      if (this.text[j] !== '{') {
        this.diags.error('invalid-config', `Expected \`{\` after \`${name}\`.`, this.src.span(nameStart, j), `Write \`${name} { … }\`.`)
        j = Math.min(this.src.lineEnd(j), end)
        continue
      }
      j += 1
      const entries: ConfigEntry[] = []
      let closed = false
      while (true) {
        skip()
        if (j >= end) break
        if (this.text[j] === '}') {
          j += 1
          closed = true
          break
        }
        const entryStart = j
        const key = this.match(NAME, j)
        if (!key) {
          const stop = this.configValueEnd(j, end)
          this.diags.error('invalid-config', `Unexpected \`${this.text.slice(j, stop).trim()}\` in \`${name}\`.`, this.src.span(j, Math.max(stop, j + 1)), 'Entries are written `name: value`.')
          j = Math.max(stop, j + 1)
          continue
        }
        j += key.length
        while (isSpace(this.text[j])) j += 1
        if (this.text[j] !== ':') {
          this.diags.error('invalid-config', `Expected \`:\` after \`${key}\`.`, this.src.span(entryStart, j), `Write \`${key}: value\`.`)
          j = this.configValueEnd(j, end)
          continue
        }
        j += 1
        while (isSpace(this.text[j])) j += 1
        const valueStart = j
        const stop = this.configValueEnd(j, end)
        const value = this.text.slice(valueStart, stop).trim()
        entries.push({ key, value, span: this.src.span(entryStart, stop), valueSpan: this.src.span(valueStart, Math.max(stop, valueStart + 1)) })
        j = stop
      }
      if (!closed) this.diags.error('invalid-config', `\`${name} {\` is not closed with \`}\`.`, this.src.span(nameStart, nameStart + name.length))
      sections.push({ name, span: this.src.span(nameStart, nameStart + name.length), entries })
    }
    this.i = end
    this.directiveCloser('config', opener)
    return { sections, span: opener }
  }

  private configValueEnd(from: number, end: number): number {
    let j = from
    while (j < end) {
      const c = this.text[j]
      if (c === '\n' || c === '}' || c === ',' || c === ';' || c === '%') break
      j += 1
    }
    return j
  }

  // ── document body ───────────────────────────────────────────────────

  private documentBody(opener: Span): BlockChild[] {
    const root: Frame = { node: null, children: [] }
    const stack: Frame[] = [root]
    const top = () => stack[stack.length - 1] as Frame

    const closeTop = (at: Span) => {
      const k = nearestElement(stack)
      if (k === 0) {
        this.diags.error('unexpected-closer', '`<` has no open block to close.', at)
        return
      }
      const node = stack[k]?.node
      if (node) this.options.onClose?.(node, at, false)
      this.closeElementAt(stack, k)
    }

    while (this.i < this.text.length) {
      const lineStart = this.i
      this.skipSpaces()
      const lineEnd = this.src.lineEnd(this.i)
      const line = this.text.slice(this.i, lineEnd)
      const trimmed = line.trimEnd()

      if (trimmed === '') {
        top().children.push({ kind: 'blank', span: this.src.span(lineStart, lineEnd) })
        this.i = lineEnd + 1
        continue
      }
      if (line.startsWith('%{')) {
        this.skipBlockComment()
        continue
      }
      if (line.startsWith('%')) {
        this.i = lineEnd + 1
        continue
      }
      if (line.startsWith('<<') || line.startsWith('>>')) {
        // End of the document (or a directive that interrupts it).
        for (let k = stack.length - 1; k > 0; k -= 1) this.reportUnclosed(stack[k] as Frame)
        if (line.startsWith('>>')) {
          this.diags.error('unclosed-directive', '`>> document:` is not closed with `<<`.', opener, 'Add `<< document` after the markup.')
          return root.children
        }
        this.directiveCloser('document', opener)
        return root.children
      }
      if (line.startsWith('```')) {
        top().children.push(this.fence(lineStart))
        continue
      }
      if (line.startsWith('!>')) {
        const el = this.opener('void')
        if (el) top().children.push(el)
        continue
      }
      if (line.startsWith('>')) {
        const r = this.blockOpener()
        if (r) {
          top().children.push(r.node)
          if (r.open) stack.push({ node: r.node, children: r.node.children })
        }
        continue
      }
      const cm = CLOSER.exec(trimmed)
      if (cm) {
        const span = this.src.span(this.i, this.i + trimmed.length)
        const name = cm[1]
        const nearest = nearestElement(stack)
        if (nearest === 0) {
          this.diags.error('unexpected-closer', `\`${trimmed.replace(/\s*%.*$/, '')}\` has no open block to close.`, span)
        } else if (!name) {
          this.options.onClose?.(stack[nearest]!.node!, span, false)
          this.closeElementAt(stack, nearest)
        } else {
          let k = stack.length - 1
          while (k > 0 && (stack[k] as Frame).node?.tag !== name) k -= 1
          if (k === 0) {
            const open = (stack[nearest] as Frame).node as ElementNode
            this.diags.error('mismatched-closer', `\`< ${name}\` does not match the open \`${describe(open)}\`.`, span, open.tag ? `Write \`< ${open.tag}\`.` : 'Write `<`.')
            this.closeElementAt(stack, nearest)
          } else {
            const node = (stack[k] as Frame).node as ElementNode
            if (cm[2]) node.closerVariant = { name: cm[2], span }
            this.options.onClose?.(node, span, true)
            this.closeElementAt(stack, k)
          }
        }
        this.afterMarker(this.i, lineEnd)
        continue
      }
      if (line.startsWith('- ') || trimmed === '-') {
        const contentStart = this.i + 1
        const closer = this.trailingCloser(contentStart, lineEnd)
        const contentEnd = closer >= 0 ? closer : lineEnd
        const content = parseInline(this.src, contentStart, contentEnd, this.diags)
        top().children.push({ kind: 'item', content, span: this.src.span(this.i, contentEnd) })
        if (closer >= 0) {
          this.diags.error('unexpected-closer', 'An item line cannot close its list.', this.src.span(closer), 'Put `<` on its own line, or escape a literal `<` as `\\<`.')
          closeTop(this.src.span(closer))
        }
        this.i = lineEnd + 1
        continue
      }
      if (line.startsWith('~') || this.src.edition === '0.6' && line.startsWith('<~')) {
        this.control(stack, trimmed, lineEnd)
        continue
      }
      // A text line.
      const closer = this.trailingCloser(this.i, lineEnd)
      const contentEnd = closer >= 0 ? closer : lineEnd
      if (this.text.slice(this.i, contentEnd).trim() !== '') {
        const content = parseInline(this.src, this.i, contentEnd, this.diags)
        top().children.push({ kind: 'textline', content, span: this.src.span(this.i, contentEnd) })
      }
      if (closer >= 0) {
        closeTop(this.src.span(closer))
        this.afterMarker(closer, lineEnd)
      } else this.i = lineEnd + 1
    }
    for (let k = stack.length - 1; k > 0; k -= 1) this.reportUnclosed(stack[k] as Frame)
    this.diags.error('unclosed-directive', '`>> document:` is not closed with `<<`.', opener, 'Add `<< document` after the markup.')
    return root.children
  }

  private get controlOpen() { return this.src.edition === '0.6' ? '~>' : '~' }
  private get controlClose() { return this.src.edition === '0.6' ? '<~' : '~<' }

  private reportUnclosed(frame: Frame): void {
    if (frame.control) {
      const what = '`' + this.controlOpen + ' ' + frame.control.kind + '`'
      this.diags.error('unclosed-control', `${what} is not closed with \`${this.controlClose}\`.`, frame.control.span, `Add \`${this.controlClose}\` after its content.`)
      return
    }
    const node = frame.node as ElementNode
    this.diags.error('unclosed-block', `\`${describe(node)}\` is not closed.`, node.span, node.tag ? `Add \`<\` or \`< ${node.tag}\` after its content.` : 'Add `<` after its content.')
  }

  /** Closes the block at stack index `k`, reporting anything still open above it. */
  private closeElementAt(stack: Frame[], k: number): void {
    for (let m = stack.length - 1; m > k; m -= 1) this.reportUnclosed(stack[m] as Frame)
    stack.length = k
  }

  // ── control flow (RULEBOOK §18) ─────────────────────────────────────

  private control(stack: Frame[], line: string, lineEnd: number): void {
    const start = this.i
    const lineSpan = this.src.span(start, start + line.length)
    const top = stack[stack.length - 1] as Frame

    const modern = this.src.edition === '0.6'
    const closing = line.startsWith('~<') || modern && line.startsWith('<~')
    if (closing && /^\s*(%.*)?$/.test(line.slice(2))) {
      this.options.onControl?.(this.src.span(start, start + 2), true)
      const k = nearestControl(stack)
      if (k < 0) {
        this.diags.error('unexpected-closer', modern ? '`<~` has no open `~> for`, `~> if` or `~> boundary` to close.' : '`~<` has no open `~ for` or `~ if` to close.', lineSpan)
      } else {
        for (let m = stack.length - 1; m > k; m -= 1) this.reportUnclosed(stack[m] as Frame)
        this.options.onClose?.(stack[k]!.control!, lineSpan, false)
        stack.length = k
      }
      this.afterMarker(start, lineEnd)
      return
    }
    if (closing) {
      this.diags.error('invalid-syntax', `Unexpected text after \`${line.slice(0, 2)}\`.`, lineSpan, `Write \`${this.controlClose}\` on its own line.`)
      this.i = lineEnd + 1
      return
    }

    // Both editions use the actual prefix width when reporting source positions.
    // 0.6 also reads the earlier preview spelling for existing projects.
    const open = this.controlOpen
    const width = modern && line.startsWith('~>') ? 2 : 1
    const header = line.slice(width)
    this.options.onControl?.(this.src.span(start, start + width + /^[ \t]*/.exec(header)![0].length), false)
    if (modern && /^\s*(boundary|loading|refreshing|catch)\b/.test(header)) {
      this.boundary(stack, header, lineSpan)
      this.afterMarker(start, lineEnd)
      return
    }
    const m = CONTROL_KEYWORD.exec(header)
    const keyword = m ? (m[1] as string).replace(/\s+/, ' ') : undefined
    if (!keyword || !['for', 'if', 'else if', 'else'].includes(keyword)) {
      const word = /^\s*(\S*)/.exec(header)?.[1] ?? ''
      if (keyword === 'async') this.diags.error('not-yet-supported', `\`${open} async\` is not specified yet.`, lineSpan, modern ? 'Use `~> boundary:` in a compiled local screen.' : 'Load data on the server before rendering (RULEBOOK §18).')
      else this.diags.error('invalid-syntax', `Unknown control flow \`${open} ${word}\`.`, lineSpan,
        modern ? 'Use `~> if (…):`, `~> for (…):` or `~> boundary:` and close with `<~`.' :
          'Control flow is `~ for (…):`, `~ if (…):`, `~ else if (…):`, `~ else:` and `~<`.')
      // A header that ends with `:` opens a body; keep its `~<` matched.
      if (/:\s*(?:%.*)?$/.test(line)) this.openPlaceholder(stack, 'if', lineSpan)
      this.i = lineEnd + 1
      return
    }
    let j = start + width + (m as RegExpExecArray)[0].length
    while (isSpace(this.text[j])) j += 1

    // The else arm continues the current conditional.
    if (keyword === 'else') {
      const ok = this.text[j] === ':'
      if (!ok) {
        const condition = this.text[j] === '('
        this.diags.error(condition ? 'invalid-syntax' : 'missing-colon',
          condition ? `\`${open} else\` takes no condition.` : `\`${open} else\` needs \`:\`.`, lineSpan,
          condition ? `Write \`${open} else if (…):\`.` : `Write \`${open} else:\`.`)
      }
      this.branch(stack, null, lineSpan)
      this.expectLineEnd(ok ? j + 1 : lineEnd)
      return
    }

    // `~ for (…):`, `~ if (…):`, `~ else if (…):`
    if (this.text[j] !== '(') {
      const example = keyword === 'for' ? `${open} for (&items as $item):` : `${open} ${keyword} (&condition):`
      this.diags.error('invalid-syntax', `\`${open} ${keyword}\` needs its ${keyword === 'for' ? 'list' : 'condition'} in parentheses.`, lineSpan, `Write \`${example}\`.`)
      this.openPlaceholder(stack, keyword, lineSpan)
      this.i = lineEnd + 1
      return
    }
    const close = findMatching(this.text, j, lineEnd)
    if (close < 0) {
      this.diags.error('invalid-syntax', 'The `(` is not closed with `)`.', this.src.span(j), 'Close it on the same line.')
      this.openPlaceholder(stack, keyword, lineSpan)
      this.i = lineEnd + 1
      return
    }
    const inner = this.text.slice(j + 1, close)
    const innerSpan = this.src.span(j + 1, Math.max(close, j + 2))
    let k = close + 1
    while (isSpace(this.text[k])) k += 1
    const hasColon = this.text[k] === ':'
    if (!hasColon) this.diags.error('missing-colon', `\`${open} ${keyword} (…)\` needs \`:\`.`, lineSpan, `Write \`${open} ${keyword} (${inner.trim()}):\`.`)

    if (keyword === 'for') {
      const f = FOR_HEAD.exec(inner)
      if (!f) {
        const hint = modern ? 'Use `~> for (&items as $item):` or `~> for (&items as $item, $index):`.'
          : /\bin\b/.test(inner) ? 'Write `~ for (&items as $item):`; JOTL uses `as`, not `in`.' : 'Write `~ for (&items as $item):`, or `~ for (&items as $item, $index):`.'
        this.diags.error('invalid-syntax', `\`${inner.trim()}\` is not a loop header.`, innerSpan, hint)
        this.openPlaceholder(stack, keyword, lineSpan)
      } else {
        const node: ControlNode = {
          kind: 'for',
          list: { kind: 'ref', sigil: f[1] as '&' | '$', path: splitPath(f[2] as string) },
          item: f[3] as string,
          children: [],
          span: lineSpan,
        }
        if (f[4]) {
          if (f[4] === f[3]) this.diags.error('invalid-syntax', `The item and the index are both named \`$${f[3]}\`.`, innerSpan)
          node.index = f[4]
        }
        top.children.push(node)
        stack.push({ node: null, children: node.children, control: node })
      }
    } else {
      const r = parseExpr(inner, this.src.edition)
      if (!r.ok) this.diags.error('invalid-expression', r.message, innerSpan, r.hint)
      const cond = r.ok ? r.expr : { kind: 'lit' as const, value: false }
      if (keyword === 'if') {
        const node: IfNode = { kind: 'if', branches: [{ cond, children: [], span: lineSpan }], span: lineSpan }
        top.children.push(node)
        stack.push({ node: null, children: (node.branches[0] as IfNode['branches'][number]).children, control: node })
      } else {
        this.branch(stack, cond, lineSpan)
      }
    }
    this.expectLineEnd(hasColon ? k + 1 : lineEnd)
  }

  private boundary(stack: Frame[], line: string, span: Span): void {
    const m = /^\s*(boundary|loading|refreshing|catch\s*\(\s*([A-Za-z_]\w*)\s*:\s*([A-Za-z_]\w*)\s*\))\s*:\s*(?:%.*)?$/.exec(line)
    if (!m) {
      this.diags.error('invalid-syntax', 'A boundary needs a colon. A catch also needs a name and error type.', span,
        'Use `~> boundary:`, `~> loading:`, `~> refreshing:` or `~> catch (error: ApiError):`.')
      return
    }
    const children: BlockChild[] = []
    if (m[1] === 'boundary') {
      const node: BoundaryNode = { kind: 'boundary', branches: [{kind: 'body', children, span}], span }
      stack[stack.length - 1]!.children.push(node)
      stack.push({ node: null, control: node, children })
      return
    }
    const frame = stack[stack.length-1]!
    if (frame.control?.kind !== 'boundary') {
      this.diags.error('unexpected-closer', 'Only an open `~> boundary` can have this arm.', span)
      return
    }
    const { branches } = frame.control
    const arm: BoundaryArm = m[2] ? { kind: 'catch', name: m[2], type: m[3]!, children, span }
      : { kind: m[1] as 'loading' | 'refreshing', children, span }
    const prior = branches[branches.length - 1]!
    if (arm.kind === 'loading' && prior.kind !== 'body' ||
        arm.kind === 'refreshing' && prior.kind !== 'body' && prior.kind !== 'loading') {
      this.diags.error('invalid-syntax', 'Use loading and refreshing at most once, in that order, before any catch arms.', span)
    }
    if (arm.kind === 'catch' && branches.some(b => b.kind === 'catch' && b.type === arm.type)) {
      this.diags.error('invalid-syntax', 'This error type already has a catch arm.', span)
    }
    branches.push(arm)
    frame.children = children
  }

  /** Starts an `~ else if` / `~ else` branch of the nearest open `~ if`. */
  private branch(stack: Frame[], cond: IfNode['branches'][number]['cond'], span: Span): void {
    const open = this.controlOpen
    const word = `\`${open} ${cond === null ? 'else' : 'else if'}\``
    const k = nearestControl(stack)
    const frame = k < 0 ? undefined : (stack[k] as Frame)
    if (!frame || frame.control?.kind !== 'if') {
      this.diags.error('unexpected-closer', `${word} has no \`${open} if\` to continue.`, span, frame
        ? `Close the \`${open} ${frame.control?.kind ?? 'for'}\` with \`${this.controlClose}\` first.`
        : `Start with \`${open} if (…):\`.`)
      this.openPlaceholder(stack, 'if', span) // so the branch's `~<` still matches
      return
    }
    const node = frame.control
    const last = node.branches[node.branches.length - 1] as IfNode['branches'][number]
    if (last.cond === null) {
      this.diags.error('invalid-syntax', `${word} cannot follow \`${open} else\`.`, span, `\`${open} else:\` must be the last branch.`)
    }
    for (let m = stack.length - 1; m > k; m -= 1) this.reportUnclosed(stack[m] as Frame)
    stack.length = k + 1
    const b = { cond, children: [] as BlockChild[], span }
    node.branches.push(b)
    frame.children = b.children
  }

  /** Keeps the structure after a malformed header so its `~<` still matches. */
  private openPlaceholder(stack: Frame[], keyword: string, span: Span): void {
    if (keyword === 'else if') return // continues the open `~ if`
    const node: ControlNode =
      keyword === 'for'
        ? { kind: 'for', list: { kind: 'ref', sigil: '&', path: ['_'] }, item: '_', children: [], span }
        : { kind: 'if', branches: [{ cond: { kind: 'lit', value: false }, children: [], span }], span }
    const children = node.kind === 'for' ? node.children : (node.branches[0] as IfNode['branches'][number]).children
    stack.push({ node: null, children, control: node })
  }

  /** `> tag.variant [attrs]: content`; returns whether the block stays open on later lines. */
  private blockOpener(): { node: ElementNode; open: boolean } | null {
    const node = this.opener('block')
    if (!node) return null
    // `this.i` is just after `:` (or where it should have been).
    const lineEnd = this.src.lineEnd(this.i)
    let k = this.i
    while (isSpace(this.text[k])) k += 1
    if (k >= lineEnd || this.text[k] === '%') {
      this.afterMarker(k, lineEnd)
      return { node, open: true }
    }
    const closer = this.trailingCloser(k, lineEnd)
    const contentEnd = closer >= 0 ? closer : lineEnd
    const content = this.text.slice(k, contentEnd).trimEnd()
    if (content !== '') {
      if (/^(>>|<<|!>|>)/.test(content)) {
        this.diags.error(
          'structural-in-text',
          'Blocks cannot start on the same line as their parent.',
          this.src.span(k, contentEnd),
          'Put the child on its own line, or escape a literal `>` as `\\>` (D29).',
        )
      } else {
        node.children.push({ kind: 'textline', content: parseInline(this.src, k, contentEnd, this.diags), span: this.src.span(k, contentEnd) })
      }
    }
    if (closer >= 0) {
      this.options.onClose?.(node, this.src.span(closer), false)
      this.afterMarker(closer, lineEnd)
    } else this.i = lineEnd + 1
    return { node, open: closer < 0 }
  }

  /**
   * Parses `> tag…` or `!> tag…` up to and including `:` (block) or the end of
   * the attribute list (void). Leaves `this.i` after the colon for blocks and
   * on the next line for voids.
   */
  private opener(flavor: Flavor): ElementNode | null {
    const start = this.i
    const sigilLen = flavor === 'void' ? 2 : 1
    let j = start + sigilLen
    while (isSpace(this.text[j])) j += 1
    let tag: string | null = null
    let tagSpan = this.src.span(start, start + sigilLen)
    if (!(flavor === 'block' && (this.text[j] === '[' || this.text[j] === ':'))) {
      const name = this.match(NAME, j)
      if (!name) {
        const lineEnd = this.src.lineEnd(start)
        this.diags.error(
          'invalid-syntax',
          `Expected a tag name after \`${flavor === 'void' ? '!>' : '>'}\`.`,
          this.src.span(start, lineEnd),
          'Escape a literal `>` at the start of a line as `\\>`.',
        )
        this.i = lineEnd + 1
        return null
      }
      tag = name
      tagSpan = this.src.span(j, j + name.length)
      j += name.length
    }
    const variants: ElementNode['variants'] = []
    while (this.text[j] === '.') {
      const v = this.match(VARIANT, j + 1)
      if (!v) {
        this.diags.error('invalid-syntax', 'Expected a variant name after `.`.', this.src.span(j), `Write \`${tag ?? ''}.name\`.`)
        j += 1
        break
      }
      variants.push({ name: v, span: this.src.span(j + 1, j + 1 + v.length) })
      j += 1 + v.length
    }
    while (isSpace(this.text[j])) j += 1
    let attrs: AttrNode[] = []
    let attrsClosed = true
    if (this.text[j] === '[') {
      const r = parseAttrList(this.src, j, this.text.length, this.diags)
      attrs = r.attrs
      attrsClosed = r.closed
      j = r.end
      while (isSpace(this.text[j])) j += 1
    }
    const node: ElementNode = {
      kind: 'element',
      flavor,
      tag,
      variants,
      attrs,
      children: [],
      content: [],
      span: this.src.span(start, j),
      tagSpan,
    }
    const label = describe(node)
    if (flavor === 'void') {
      if (this.text[j] === ':') {
        this.diags.error('unexpected-content', `Void elements have no content.`, this.src.span(start, this.src.lineEnd(j)), `Write \`!> ${label}\` alone, or \`> ${label}: … <\` if the tag takes content.`)
        this.i = this.src.lineEnd(j) + 1
        return node
      }
      this.expectLineEnd(j)
      return node
    }
    if (this.text[j] === ':') {
      j += 1
      node.span = this.src.span(start, j)
    } else if (attrsClosed) {
      this.diags.error('missing-colon', `\`> ${label}\` needs \`:\` before its content.`, this.src.span(start, j), `Write \`> ${label}: … <\`, or \`> ${label}:\` with the content on the next lines.`)
    }
    this.i = j
    return node
  }

  /** Offset of a trailing closer `<` (whitespace before it; only a comment after it), or -1 (D21). */
  private trailingCloser(from: number, lineEnd: number): number {
    for (let p = from; p < lineEnd; p += 1) {
      const c = this.text[p]
      if (c === '\\') {
        p += 1
        continue
      }
      if (c !== '<') continue
      if (p !== from && !/\s/.test(this.text[p - 1] as string)) continue
      const next = this.text[p + 1]
      if (next === '/' || next === '<') continue
      if (/^\s*(%.*)?$/.test(this.text.slice(p + 1, lineEnd))) return p
    }
    return -1
  }

  private fence(lineStart: number): BlockChild {
    const indent = this.i - lineStart
    const openEnd = this.src.lineEnd(this.i)
    const info = this.text.slice(this.i + 3, openEnd).trim()
    const span = this.src.span(this.i, openEnd)
    if (info !== '' && !/^[\w+#.-]+$/.test(info)) {
      this.diags.error('invalid-syntax', `\`${info}\` is not a language name.`, span, 'Write ```` ```js ```` or ```` ``` ```` with nothing after it.')
    }
    const lines: string[] = []
    let p = openEnd + 1
    let closed = false
    while (p <= this.text.length) {
      const le = this.src.lineEnd(p)
      const line = this.text.slice(p, le)
      if (line.trim() === '```') {
        closed = true
        p = le + 1
        break
      }
      let strip = 0
      while (strip < indent && isSpace(line[strip])) strip += 1
      lines.push(line.slice(strip))
      if (le >= this.text.length) {
        p = le + 1
        break
      }
      p = le + 1
    }
    if (!closed) {
      this.diags.error('unclosed-fence', 'The fenced code block is not closed with ```` ``` ````.', span, 'Add ```` ``` ```` on its own line after the code.')
      // Recover: end the code at the first line indented less than the fence, or at a directive
      // closer, so the rest of the document is still parsed.
      let q = openEnd + 1
      let kept = 0
      while (q < this.text.length) {
        const le = this.src.lineEnd(q)
        const line = this.text.slice(q, le)
        const lineIndent = line.length - line.trimStart().length
        if ((line.trim() !== '' && lineIndent < indent) || /^\s*<<(\s+[\w-]+)?\s*(%.*)?$/.test(line)) break
        kept += 1
        q = le + 1
      }
      if (q < this.text.length) {
        lines.length = kept
        p = q
      }
    }
    this.i = Math.min(p, this.text.length)
    const node: BlockChild = { kind: 'codeblock', code: lines.join('\n'), span }
    if (info) node.lang = info
    return node
  }

  // ── helpers ─────────────────────────────────────────────────────────

  private skipSpaces(): void {
    while (isSpace(this.text[this.i])) this.i += 1
  }

  private match(re: RegExp, at: number): string | null {
    re.lastIndex = at
    const m = re.exec(this.text)
    return m && m.index === at ? m[0] : null
  }

  /** Requires the rest of the line from `from` to be blank or a comment; moves to the next line. */
  private expectLineEnd(from: number): void {
    const lineEnd = this.src.lineEnd(from)
    const rest = this.text.slice(from, lineEnd).trim()
    if (rest !== '' && !rest.startsWith('%')) {
      const at = from + this.text.slice(from, lineEnd).indexOf(rest)
      this.diags.error('unexpected-content', `Unexpected \`${rest}\`.`, this.src.span(at, lineEnd), 'Nothing but a comment may follow here.')
    }
    if (rest.startsWith('%{')) {
      this.i = from + this.text.slice(from, lineEnd).indexOf('%{')
      this.skipBlockComment()
      return
    }
    this.i = lineEnd + 1
  }

  /** A structural closer or an empty header can end in a block comment.
   * A later %{ in an ordinary line comment is just comment text. */
  private afterMarker(from: number, lineEnd: number) {
    const at = this.text.slice(from, lineEnd).indexOf('%')
    if (at >= 0 && this.text[from + at + 1] === '{') {
      if (this.src.edition === '0.6') {
        this.i = from + at
        this.skipBlockComment()
        return
      }
      this.options.onLegacyLineComment?.(this.src.span(from + at, from + at + 2))
    }
    this.i = lineEnd + 1
  }

  private skipBlockComment(): void {
    const start = this.i
    const close = this.src.blockCommentEnd(start)
    if (close < 0) {
      this.diags.error('unclosed-comment', `The block comment is not closed with \`${this.src.commentCloser}\`.`, this.src.span(start, start + 2))
      this.i = this.text.length
      return
    }
    this.i = close + 2
    const lineEnd = this.src.lineEnd(this.i)
    if (this.text.slice(this.i, lineEnd).trim() === '') this.i = lineEnd + 1
  }
}

/** Index of the innermost open block on the stack (0 when only the root is open). */
function nearestElement(stack: Frame[]): number {
  for (let k = stack.length - 1; k > 0; k -= 1) if ((stack[k] as Frame).node) return k
  return 0
}

/** Index of the innermost open `~ for` / `~ if`, or -1. */
function nearestControl(stack: Frame[]): number {
  for (let k = stack.length - 1; k > 0; k -= 1) if ((stack[k] as Frame).control) return k
  return -1
}

function describe(node: ElementNode): string {
  const tag = node.tag ?? '[…]'
  const v = node.variants[0]
  return v ? `${tag}.${v.name}` : tag
}

function dedent(s: string): string {
  const lines = s.replace(/^\n/, '').replace(/\s+$/, '').split('\n')
  const indents = lines.filter((l) => l.trim() !== '').map((l) => /^[ \t]*/.exec(l)?.[0].length ?? 0)
  const min = indents.length ? Math.min(...indents) : 0
  return lines.map((l) => l.slice(min)).join('\n')
}
