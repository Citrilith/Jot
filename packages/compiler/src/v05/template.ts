/**
 * Templates: a `.jot` document rendered with data on the server (RULEBOOK §17–§18, D33–D37).
 *
 * `compileTemplate` parses and checks a document once; `render(data)` expands
 * `~ for` / `~ if`, replaces `&data` and `$local` references and `{…}`
 * expressions with values, and builds plain IR. Values from the data become
 * text nodes or attribute values; they are never parsed as markup.
 */
import type { AttrNode, BlockChild, ElementNode, InlineNode, JotFile, Literal, MetaNode } from './ast'
import { readBreakpoints } from './config'
import { type Diagnostic, DiagnosticBag, type Span, sortDiagnostics } from './diagnostics'
import { type Expr, type Scope, evaluate, kindOf, lookup, parseExpr, refsOf, splitPath, condition } from './expr'
import { type IRDocument, buildIR } from './ir'
import { parseFile } from './parser'
import { type Edition, SourceText } from './source'
import { DEFAULT_BREAKPOINTS } from './vocab'

export interface TemplateOptions {
  /** Contents of the project's `jotl.config.jot`, if any. */
  projectConfig?: string
  /** Path shown in diagnostics that come from the project config. */
  projectConfigPath?: string
}

export interface RenderResult {
  /** `null` when any error was reported. */
  ir: IRDocument | null
  diagnostics: Diagnostic[]
}

export interface JotlTemplate {
  /** Problems found without data. Any error here makes every `render` fail. */
  readonly diagnostics: Diagnostic[]
  /** `true` when `diagnostics` has no errors. */
  readonly ok: boolean
  /** Expands the template with `data` and builds IR. */
  render(data: unknown): RenderResult
}

/** Parses and checks a template once, for rendering many times. */
export function compileTemplate(source: string, options: TemplateOptions = {}): JotlTemplate {
  const base: Diagnostic[] = []
  let breakpoints: Record<string, number> = { ...DEFAULT_BREAKPOINTS }
  if (options.projectConfig !== undefined) {
    const bag = new DiagnosticBag(options.projectConfigPath ?? 'jotl.config.jot')
    const cfg = parseFile(new SourceText(options.projectConfig), bag, { configOnly: true })
    const bps = cfg.config ? readBreakpoints(cfg.config, bag) : undefined
    if (bps) breakpoints = bps
    base.push(...bag.items)
  }
  const parseDiags = new DiagnosticBag()
  const file = parseFile(new SourceText(source), parseDiags)
  if (file.config) {
    const bps = readBreakpoints(file.config, parseDiags)
    if (bps) breakpoints = bps
  }
  base.push(...parseDiags.items)

  // Static check: every loop body once, every branch, references left in place.
  // It runs after parse errors too (the parser recovers), like `compileToIR`.
  const check = new DiagnosticBag()
  const expanded = new Expander(check, 'static', undefined).file(file)
  buildIR(expanded, check, breakpoints, 'template')
  base.push(...check.items)
  const diagnostics = dedupe(sortDiagnostics(base))
  const ok = !diagnostics.some((d) => d.severity === 'error')

  return {
    diagnostics,
    ok,
    render(data: unknown): RenderResult {
      if (!ok) return { ir: null, diagnostics }
      const bag = new DiagnosticBag()
      const expanded = new Expander(bag, 'render', data).file(file)
      const ir = bag.hasErrors() ? null : buildIR(expanded, bag, breakpoints, 'rendered')
      const all = dedupe(sortDiagnostics([...diagnostics, ...bag.items]))
      return { ir: all.some((d) => d.severity === 'error') ? null : ir, diagnostics: all }
    },
  }
}

export function dedupe(list: Diagnostic[]): Diagnostic[] {
  const seen = new Set<string>()
  return list.filter((d) => {
    const key = `${d.file ?? ''}|${d.line}:${d.column}-${d.endLine}:${d.endColumn}|${d.code}|${d.message}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** Stands in for loop variables during the static check. */
const SYMBOLIC = Symbol('symbolic')

type Locals = Map<string, unknown>

/** A value ready to place in the document, or `undefined` after an error was reported. */
type Placed = { ok: true; value: unknown } | { ok: false }

export interface ExpansionRules {
  edition: Edition
  /** Called once per rendered iteration, before sibling reconciliation. */
  row?(loop: Extract<BlockChild, { kind: 'for' }>, item: unknown, rendered: BlockChild[]): void
  enter?(el: ElementNode): void
  prepare?(el: ElementNode): void
  empty?(body: BlockChild[], read: (a: AttrNode) => Literal | null | undefined): void
}

export class Expander {
  private readonly exprs = new Map<string, ReturnType<typeof parseExpr>>()

  constructor(
    private readonly diags: DiagnosticBag,
    private readonly mode: 'static' | 'render',
    private readonly data: unknown,
    private readonly rules: ExpansionRules = { edition: '0.5' },
  ) {}

  file(file: JotFile): JotFile {
    const locals: Locals = new Map()
    const out: JotFile = { ...file, meta: file.meta.map((m) => this.meta(m, locals)) }
    if (file.document) out.document = { ...file.document, children: this.children(file.document.children, locals) }
    return out
  }

  private meta(m: MetaNode, locals: Locals): MetaNode {
    return { ...m, attrs: this.attrs(m.attrs, locals) }
  }

  // ── blocks ──────────────────────────────────────────────────────────

  private children(nodes: BlockChild[], locals: Locals): BlockChild[] {
    const out: BlockChild[] = []
    for (const n of nodes) {
      switch (n.kind) {
        case 'blank':
        case 'codeblock':
          out.push(n)
          break
        case 'textline':
          out.push({ ...n, content: this.inline(n.content, locals) })
          break
        case 'item':
          out.push({ ...n, content: this.inline(n.content, locals) })
          break
        case 'element':
          out.push(this.element(n, locals))
          break
        case 'for': {
          const declared = (name: string, span: Span) => {
            if (locals.has(name)) this.diags.error('shadowed-variable', `\`$${name}\` is already a loop variable here.`, span, 'Choose another name for the inner loop.')
          }
          declared(n.item, n.span)
          if (n.index) declared(n.index, n.span)
          const list = this.ref(n.list, n.span, locals)
          if (!list.ok) break
          const bind = (item: unknown, index: unknown): Locals => {
            const inner = new Map(locals)
            inner.set(n.item, item)
            if (n.index) inner.set(n.index, index)
            return inner
          }
          if (this.mode === 'static' || list.value === SYMBOLIC) {
            out.push(...this.children(n.children, bind(SYMBOLIC, SYMBOLIC)))
            break
          }
          if (list.value === null || list.value === undefined || (Array.isArray(list.value) && list.value.length === 0)) {
            this.rules.empty?.(n.children, a => this.literal(a.value, a.valueSpan, locals))
            break
          }
          if (!Array.isArray(list.value)) {
            this.diags.error('invalid-value', `\`${refText(n.list)}\` is ${kindOf(list.value)}, not a list.`, n.span, `\`${this.rules.edition === '0.6' ? '~>' : '~'} for\` repeats its body for each item of a list.`)
            break
          }
          list.value.forEach((item, i) => {
            const row = this.children(n.children, bind(item, i))
            this.rules.row?.(n, item, row)
            out.push(...row)
          })
          break
        }
        case 'boundary':
          this.diags.error('profile-mismatch', 'Resource boundaries require a compiled local screen.', n.span)
          break
        case 'if': {
          let chosen = false
          for (const b of n.branches) {
            if (this.mode === 'static') {
              if (b.cond) this.expr(b.cond, b.span, locals)
              out.push(...this.children(b.children, locals))
              continue
            }
            if (chosen) break
            if (b.cond === null) {
              chosen = true
            } else {
              const v = this.expr(b.cond, b.span, locals)
              if (!v.ok) break
              const test = condition(v.value, this.rules.edition)
              if (!test.ok) {
                this.diags.error('invalid-condition', test.message, b.span, test.hint)
                break
              }
              chosen = test.value
            }
            if (chosen) out.push(...this.children(b.children, locals))
          }
          break
        }
      }
    }
    return out
  }

  private element(el: ElementNode, locals: Locals): ElementNode {
    this.rules.enter?.(el)
    const expanded = {
      ...el,
      attrs: this.attrs(el.attrs, locals),
      children: this.children(el.children, locals),
      content: this.inline(el.content, locals),
    }
    this.rules.prepare?.(expanded)
    return expanded
  }

  // ── inline content ──────────────────────────────────────────────────

  private inline(nodes: InlineNode[], locals: Locals): InlineNode[] {
    const out: InlineNode[] = []
    for (const n of nodes) {
      switch (n.kind) {
        case 'text':
          out.push(n)
          break
        case 'element':
          out.push(this.element(n, locals))
          break
        case 'ref': {
          const v = this.ref({ kind: 'ref', sigil: n.sigil, path: splitPath(n.path) }, n.span, locals)
          const text = v.ok ? this.text(v.value, `${n.sigil}${n.path}`, n.span) : undefined
          if (text === SYMBOLIC_TEXT) out.push(n)
          else if (text !== undefined) out.push({ kind: 'text', value: text, span: n.span })
          break
        }
        case 'expr': {
          const parsed = this.parse(n.source, n.span)
          if (!parsed) break
          const v = this.expr(parsed, n.span, locals)
          const text = v.ok ? this.text(v.value, `{${n.source}}`, n.span) : undefined
          if (text === SYMBOLIC_TEXT) out.push(n)
          else if (text !== undefined) out.push({ kind: 'text', value: text, span: n.span })
          break
        }
        case 'action': {
          const args = this.args(n.args, n.span, locals)
          if (args) out.push({ ...n, args })
          break
        }
      }
    }
    return mergeText(out)
  }

  /** A value shown as text (D33): `null` is empty; lists and objects are errors. */
  private text(value: unknown, shown: string, span: Span): string | typeof SYMBOLIC_TEXT | undefined {
    if (value === SYMBOLIC) return SYMBOLIC_TEXT
    if (value === null || value === undefined) return ''
    if (typeof value === 'string') return value
    if (typeof value === 'number' || typeof value === 'boolean') return String(value)
    this.diags.error('invalid-value', `\`${shown}\` is ${kindOf(value)} and cannot be shown as text.`, span, Array.isArray(value) ? `Repeat its items with \`${this.rules.edition === '0.6' ? '~>' : '~'} for\`.` : 'Reference one of its fields, as in `&product.name`.')
    return undefined
  }

  // ── attributes ──────────────────────────────────────────────────────

  private attrs(attrs: AttrNode[], locals: Locals): AttrNode[] {
    const out: AttrNode[] = []
    for (const a of attrs) {
      const value = this.literal(a.value, a.valueSpan, locals)
      if (value === undefined) continue // error reported
      if (value === null) {
        if (a.key === 'key' && this.rules.edition === '0.6') {
          this.diags.error('invalid-key', 'An explicit key cannot be null.', a.valueSpan)
        }
        continue // a null value leaves other attributes out (D33)
      }
      out.push(value === a.value ? a : { ...a, value })
    }
    return out
  }

  /** The literal to use in place of `lit`; `null` drops the attribute, `undefined` means an error was reported. */
  private literal(lit: Literal, span: Span, locals: Locals): Literal | null | undefined {
    switch (lit.type) {
      case 'ref': {
        const v = this.ref({ kind: 'ref', sigil: lit.sigil, path: splitPath(lit.path) }, span, locals)
        return v.ok ? toLiteral(v.value, lit, this.rules.edition) : undefined
      }
      case 'expr': {
        const parsed = this.parse(lit.source, span)
        if (!parsed) return undefined
        const v = this.expr(parsed, span, locals)
        return v.ok ? toLiteral(v.value, lit, this.rules.edition) : undefined
      }
      case 'action': {
        const args = this.args(lit.args, span, locals)
        return args ? (args === lit.args ? lit : { ...lit, args }) : undefined
      }
      default:
        return lit
    }
  }

  private args(args: Literal[], span: Span, locals: Locals): Literal[] | undefined {
    let changed = false
    const out: Literal[] = []
    for (const arg of args) {
      const v = this.literal(arg, span, locals)
      if (v === undefined) return undefined
      const next = v ?? { type: 'json' as const, value: null }
      if (next !== arg) changed = true
      out.push(next)
    }
    return changed ? out : args
  }

  // ── references and expressions ──────────────────────────────────────

  private ref(r: Extract<Expr, { kind: 'ref' }>, span: Span, locals: Locals): Placed {
    if (r.sigil === '$') {
      const head = r.path[0] as string
      if (!locals.has(head)) {
        this.diags.error('unknown-variable', `\`$${head}\` is not a loop variable here.`, span, `Loop variables are declared by \`${this.rules.edition === '0.6' ? '~>' : '~'} for (&list as $name):\` and used inside that loop. Use \`&\` for data.`)
        return { ok: false }
      }
      if (locals.get(head) === SYMBOLIC) return { ok: true, value: SYMBOLIC }
    }
    if (this.mode === 'static') return { ok: true, value: SYMBOLIC }
    const scope: Scope = { data: this.data, locals }
    const v = lookup(scope, r.sigil, r.path, this.rules.edition)
    if (!v.ok) {
      this.diags.error('unresolved-reference', v.message, span, v.hint) // the variable exists; a field of it does not
      return { ok: false }
    }
    return { ok: true, value: v.value }
  }

  private parse(source: string, span: Span): Expr | undefined {
    let r = this.exprs.get(source)
    if (!r) {
      r = parseExpr(source, this.rules.edition)
      this.exprs.set(source, r)
    }
    if (!r.ok) {
      this.diags.error('invalid-expression', r.message, span, r.hint)
      return undefined
    }
    return r.expr
  }

  private expr(e: Expr, span: Span, locals: Locals): Placed {
    // Scope checks come first, in both modes, so a misspelt `$name` is reported without data.
    for (const r of refsOf(e)) {
      if (r.sigil === '$' && !locals.has(r.path[0] as string)) {
        this.diags.error('unknown-variable', `\`$${r.path[0]}\` is not a loop variable here.`, span, `Loop variables are declared by \`${this.rules.edition === '0.6' ? '~>' : '~'} for (&list as $name):\` and used inside that loop. Use \`&\` for data.`)
        return { ok: false }
      }
    }
    if (this.mode === 'static' || refsOf(e).some((r) => r.sigil === '$' && locals.get(r.path[0] as string) === SYMBOLIC)) {
      return { ok: true, value: SYMBOLIC }
    }
    const v = evaluate(e, { data: this.data, locals }, this.rules.edition)
    if (!v.ok) {
      const missing = v.message.includes('is not in the data') || v.message.includes('cannot be read')
      this.diags.error(missing ? 'unresolved-reference' : 'invalid-expression', v.message, span, v.hint)
      return { ok: false }
    }
    return { ok: true, value: v.value }
  }
}

const SYMBOLIC_TEXT = Symbol('symbolic-text')

function refText(r: Extract<Expr, { kind: 'ref' }>): string {
  return `${r.sigil}${r.path.join('.')}`
}

/** A data value as an attribute or argument literal; `null` for a null value (D33). */
function toLiteral(value: unknown, original: Literal, edition: Edition): Literal | null {
  if (value === SYMBOLIC) return original
  if (value === null || value === undefined) return null
  if (typeof value === 'boolean') return { type: 'boolean', value }
  if (typeof value === 'number') return Number.isFinite(value) ? { type: 'number', value, raw: String(value) } : null
  if (typeof value === 'string') return { type: 'string', value, fromData: true }
  // The 0.6 boundary has already validated and frozen a snapshot.
  return { type: 'json', value: edition === '0.6' ? value : JSON.parse(JSON.stringify(value)) as unknown }
}

/** Joins neighbouring text nodes, so `{$i}. $item.title` becomes one string. */
function mergeText(nodes: InlineNode[]): InlineNode[] {
  const out: InlineNode[] = []
  for (const n of nodes) {
    const last = out[out.length - 1]
    if (n.kind === 'text' && last?.kind === 'text') {
      out[out.length - 1] = { kind: 'text', value: last.value + n.value, span: { ...last.span, endLine: n.span.endLine, endColumn: n.span.endColumn } }
    } else out.push(n)
  }
  return out
}
