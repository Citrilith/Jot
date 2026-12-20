/**
 * Validates a parsed file against the vocabulary and builds the JOTL IR (spec/IR.md).
 * Errors are reported to the diagnostic bag; the caller discards the IR when any error exists.
 */
import type { AttrNode, BlockChild, ControlNode, ElementNode, InlineNode, JotFile, Literal } from './ast'
import type { DiagnosticBag, Span } from './diagnostics'
import {
  type Result,
  parseAreas,
  parseFill,
  parseFlowCols,
  parseFlowRows,
  parseOptions,
  parsePlacement,
  parseRatio,
  parseSpan,
  parseTracks,
} from './layout'
import { normalizeInline } from './inline'
import { REM_PX, classifyToken } from './literals'
import {
  ALL_EVENTS,
  ARIA_ATTRS,
  type AttrSpec,
  BARE_TAG,
  BUILTIN_ACTIONS,
  GLOBAL_ATTRS,
  type BuiltinAction,
  LEGACY_TAGS,
  POSITIONS,
  SPACE_TOKENS,
  TAGS,
  TBD_TAGS,
  type TagSpec,
  closest,
  legacyAttrHint,
} from './vocab'

export const IR_VERSION = '0.5'

export type IRValue = string | number | boolean | null | IRValue[] | { [key: string]: IRValue }

export interface IRRef {
  ref: string
  sigil: '&' | '$'
}

export interface IRAction {
  action: string
  args?: IRValue[]
}

export interface IRExpr {
  expr: string
}

export type IRSpan = string | IRNode | IRRef | IRAction | IRExpr

export interface IRBreakpointValue {
  min: number
  value: IRValue
}

export interface IRNode {
  tag: string
  variant?: string
  attrs?: Record<string, IRValue>
  responsive?: Record<string, IRBreakpointValue[]>
  /** 0.6 local controls only. Each exposed piece has its own presentation values. */
  parts?: Record<string, Pick<IRNode, 'attrs' | 'responsive'>>
  on?: Record<string, IRAction>
  data?: Record<string, string | number | boolean>
  aria?: Record<string, IRValue>
  children?: IRNode[]
  content?: IRSpan[]
}

export interface IRDocument {
  jotl: typeof IR_VERSION
  meta?: Record<string, string | number | boolean>
  breakpoints: Record<string, number>
  styles?: { css?: string; ref?: string }[]
  children: IRNode[]
}

interface GridInfo {
  maxCols: number
  areaNames: Set<string> | null
}

interface Ctx {
  tag: string
  spec: TagSpec
  variant?: string
  grid?: GridInfo
}

const ROOT: Ctx = { tag: 'document', spec: BARE_TAG }

/**
 * - `plain`: no data. References stay unresolved (D22) and `~` control flow is an error.
 * - `template`: the static check of a template (D37). Loops were expanded once and every
 *   `~ if` branch kept, so references may appear in any attribute; their values are checked
 *   when the template is rendered.
 * - `rendered`: the template was expanded with data; no references remain.
 */
export type BuildMode = 'plain' | 'template' | 'rendered'

/** Source-specific vocabulary and validation. The wire version is assigned after building. */
export interface BuildRules {
  tags: Record<string, TagSpec>
  globals: Record<string, AttrSpec>
  aria?: Record<string, AttrSpec>
  builtins: Record<string, BuiltinAction>
  checkAction?(action: Extract<Literal, { type: 'action' }>, span: Span): void
  checkNode?(source: ElementNode, node: IRNode): void
  /** An optional local target can resolve imported component tags in its own lexical scope. */
  component?(source: ElementNode, parent: string, allowed?: readonly string[]): IRNode | undefined
  options?(value: unknown, span: Span): IRValue | undefined
  /** A local backend retains control flow and live bindings until native code generation. */
  control?(node: ControlNode, build: (children: BlockChild[]) => IRNode[]): IRNode
  binding?(attr: AttrNode): IRValue | undefined
}

const LEGACY_RULES: BuildRules = { tags: TAGS, globals: GLOBAL_ATTRS, builtins: BUILTIN_ACTIONS }
export type DocumentBody = Omit<IRDocument, 'jotl'>

export function buildDocument(file: JotFile, diags: DiagnosticBag, breakpoints: Record<string, number>, mode: BuildMode, rules: BuildRules): DocumentBody {
  return new Builder(diags, breakpoints, mode, rules).document(file)
}

export function buildIR(file: JotFile, diags: DiagnosticBag, breakpoints: Record<string, number>, mode: BuildMode = 'plain'): IRDocument {
  return { jotl: IR_VERSION, ...buildDocument(file, diags, breakpoints, mode, LEGACY_RULES) }
}

/** Only vocabulary entries and own data properties participate in lookup. */
function own<T>(table: Record<string, T> | undefined, key: string): T | undefined {
  return table && Object.hasOwn(table, key) ? table[key] : undefined
}

/** Attribute kinds whose values are text; data strings are used as they are (D33). */
const TEXT_KINDS = new Set(['string', 'scalar', 'any', 'options', 'tracks', 'areas', 'flow-cols', 'flow-rows', 'fill', 'ratio', 'action', 'bind'])

class Builder {
  constructor(
    private readonly diags: DiagnosticBag,
    private readonly breakpoints: Record<string, number>,
    private readonly mode: BuildMode,
    private readonly rules: BuildRules,
  ) {}

  /** `~` control flow in a document compiled without data. */
  private needsData(node: ControlNode): void {
    const what = '`~ ' + node.kind + '`'
    this.diags.error('needs-data', `${what} needs data to render.`, node.span, 'Render the document with data: `compileTemplate(source).render(data)`, or `jotl compile --data data.json` (D37).')
  }

  /** Built-in actions (D38): reserved names with checked arguments. */
  private checkAction(lit: Extract<Literal, { type: 'action' }>, span: Span): boolean {
    this.rules.checkAction?.(lit, span)
    const spec = own(this.rules.builtins, lit.name)
    if (!spec) return true
    const n = lit.args.length
    if (n < spec.min || n > spec.max) {
      const count = spec.min === spec.max ? `${spec.min}` : spec.max === Infinity ? `at least ${spec.min}` : `${spec.min} to ${spec.max}`
      const plural = spec.min === 1 && spec.max !== 0 && spec.max !== 2 && (spec.max === 1 || spec.max === Infinity) ? '' : 's'
      this.diags.error('invalid-action', `\`@${lit.name}\` takes ${count} argument${plural}.`, span, `Write \`${spec.example}\`.`)
      return false
    }
    const first = lit.args[0]
    if (spec.first && first && first.type !== 'ref' && first.type !== 'expr') {
      if (first.type !== 'string') {
        this.diags.error('invalid-action', `The first argument of \`@${lit.name}\` is a quoted ${spec.first === 'path' ? 'path' : 'URL'}.`, span, `Write \`${spec.example}\`.`)
        return false
      }
      const problem = spec.first === 'path' ? pathProblem(first.value) : urlProblem(first.value)
      if (problem) {
        this.diags.error('invalid-action', problem.message, span, problem.hint)
        return false
      }
    }
    return true
  }

  document(file: JotFile): DocumentBody {
    let meta: IRDocument['meta']
    let styles: IRDocument['styles']

    for (const m of file.meta) {
      for (const a of m.attrs) {
        if (a.breakpoint) {
          this.diags.error('not-responsive', '`>> meta` values cannot vary by breakpoint.', a.keySpan)
          continue
        }
        if (this.mode === 'template' && (a.value.type === 'ref' || a.value.type === 'expr')) continue // checked when rendered
        const v = primitive(a.value)
        if (v === undefined) {
          this.diags.error('invalid-value', `\`${a.key}\` must be text, a number or true/false.`, a.valueSpan)
          continue
        }
        ;(meta ??= {})[a.key] = v
      }
    }

    for (const s of file.styles) {
      const style: { css?: string; ref?: string } = {}
      for (const a of s.attrs) {
        if (a.key === 'type') {
          const v = primitive(a.value)
          if (v !== 'css') this.diags.error('invalid-value', '`>> style` supports only `type=css`.', a.valueSpan)
        } else if (a.key === 'ref') {
          if (a.value.type === 'string') style.ref = a.value.value
          else this.diags.error('invalid-value', '`ref` is a quoted path.', a.valueSpan)
        } else {
          this.diags.error('unknown-attribute', `\`>> style\` has no attribute \`${a.key}\`.`, a.keySpan, 'Use `type=css` and `ref="file.css"`.')
        }
      }
      if (s.css !== undefined) style.css = s.css
      ;(styles ??= []).push(style)
    }

    const doc = {} as DocumentBody
    if (meta) doc.meta = meta
    doc.breakpoints = { ...this.breakpoints }
    if (styles) doc.styles = styles
    doc.children = file.document ? this.blockChildren(file.document.children, ROOT) : []
    return doc
  }

  // ── children by content model ───────────────────────────────────────

  private blockChildren(children: BlockChild[], ctx: Ctx): IRNode[] {
    const out: IRNode[] = []
    let para: { lines: InlineNode[][]; span: Span } | null = null
    const flush = () => {
      if (!para) return
      if (ctx.spec.children) {
        this.diags.error('invalid-child', `\`${ctx.tag}\` cannot hold text directly.`, para.span, `\`${ctx.tag}\` holds only ${list(ctx.spec.children)}.`)
      } else {
        out.push({ tag: 'text', variant: 'body', content: this.spans(joinLines(para.lines), ctx) })
      }
      para = null
    }
    for (const child of children) {
      switch (child.kind) {
        case 'blank':
          flush()
          break
        case 'textline':
          if (para) para.lines.push(child.content)
          else para = { lines: [child.content], span: child.span }
          break
        case 'item':
          flush()
          this.diags.error('item-not-allowed', `\`-\` items cannot go directly in \`${ctx.tag}\`.`, child.span, 'Items belong in `list`, `links`, `headers` or `entry`; escape a literal dash as `\\-`.')
          break
        case 'codeblock': {
          flush()
          if (ctx.spec.children) {
            this.diags.error('invalid-child', `\`${ctx.tag}\` cannot hold a code block.`, child.span, `\`${ctx.tag}\` holds only ${list(ctx.spec.children)}.`)
            break
          }
          const node: IRNode = { tag: 'codeblock', content: [child.code] }
          if (child.lang) node.attrs = { lang: child.lang }
          out.push(node)
          break
        }
        case 'element': {
          flush()
          const node = this.element(child, ctx)
          if (node) out.push(node)
          break
        }
        case 'for':
        case 'boundary':
        case 'if':
          flush()
          if (this.rules.control) out.push(this.rules.control(child, nodes => this.blockChildren(nodes, ctx)))
          else this.needsData(child)
          break
      }
    }
    flush()
    return out
  }

  private inlineFromLines(children: BlockChild[], ctx: Ctx): IRSpan[] {
    const lines: InlineNode[][] = []
    for (const child of children) {
      switch (child.kind) {
        case 'blank':
          break
        case 'textline':
          lines.push(child.content)
          break
        case 'item':
          this.diags.error('item-not-allowed', `\`-\` items cannot go in \`${ctx.tag}\`, which holds text.`, child.span, 'Use `> list:` for items, or escape a literal dash as `\\-`.')
          break
        case 'codeblock':
          this.diags.error('block-in-inline', `\`${ctx.tag}\` holds text, not code blocks.`, child.span, 'Use inline code (`` `…` ``) or move the code block out.')
          break
        case 'element':
          this.diags.error(
            'block-in-inline',
            `\`${ctx.tag}\` holds text; \`${child.tag ?? '[…]'}\` cannot go inside it.`,
            child.span,
            'Use inline elements (`/> tag: … </`) inside text, or move the block out.',
          )
          break
        case 'for':
        case 'boundary':
        case 'if':
          this.needsData(child)
          break
      }
    }
    return this.spans(joinLines(lines), ctx)
  }

  private items(children: BlockChild[], ctx: Ctx): IRNode[] {
    const out: IRNode[] = []
    for (const child of children) {
      if (child.kind === 'blank') continue
      if (child.kind === 'item') {
        const item: IRNode = { tag: 'item', content: this.spans(child.content, ctx) }
        if (child.rowKey !== undefined) item.attrs = { key: child.rowKey }
        out.push(item)
        continue
      }
      if (child.kind === 'for' || child.kind === 'if' || child.kind === 'boundary') {
        this.needsData(child)
        continue
      }
      this.diags.error(
        'invalid-child',
        `\`${ctx.tag}\` holds only \`-\` items.`,
        child.span,
        child.kind === 'textline' ? 'Start the line with `- `.' : `Move it out of \`${ctx.tag}\`.`,
      )
    }
    return out
  }

  private spans(nodes: InlineNode[], ctx: Ctx): IRSpan[] {
    const out: IRSpan[] = []
    for (const n of nodes) {
      switch (n.kind) {
        case 'text':
          out.push(n.value)
          break
        case 'ref':
          out.push({ ref: n.path, sigil: n.sigil })
          break
        case 'action': {
          this.checkAction({ type: 'action', name: n.name, args: n.args, raw: '' }, n.span)
          const a: IRAction = { action: n.name }
          if (n.args.length) a.args = n.args.map(literalValue)
          out.push(a)
          break
        }
        case 'expr':
          out.push({ expr: n.source })
          break
        case 'element': {
          const node = this.element(n, ctx)
          if (node) out.push(node)
          break
        }
      }
    }
    return out
  }

  // ── elements ────────────────────────────────────────────────────────

  private element(el: ElementNode, parent: Ctx): IRNode | null {
    const component = this.rules.component?.(el, parent.tag, parent.spec.children)
    if (component) return component
    const resolved = this.resolveTag(el)
    if (!resolved) return null
    const { tag, spec } = resolved

    if (!spec.forms.includes(el.flavor)) {
      this.wrongFlavor(el, tag, spec)
      return null
    }
    if (spec.parents && !spec.parents.includes(parent.tag)) {
      this.diags.error('invalid-child', `\`${tag}\` must be directly inside ${list(spec.parents)}.`, el.tagSpan)
    }
    if (parent.spec.children && !parent.spec.children.includes(tag)) {
      this.diags.error('invalid-child', `\`${parent.tag}\` cannot hold \`${tag}\`.`, el.tagSpan, `\`${parent.tag}\` holds only ${list(parent.spec.children)}.`)
    }

    const variant = this.variant(el, tag, spec)
    const node: IRNode = { tag }
    if (variant) node.variant = variant

    this.attributes(el, tag, spec, variant, parent, node)
    const ctx: Ctx = { tag, spec }
    if (variant) ctx.variant = variant
    if (tag === 'grid' && variant === 'fixed') ctx.grid = this.gridInfo(el, node)

    if (el.flavor === 'inline') {
      if (spec.model === 'none') {
        if (el.content.length) this.diags.error('invalid-child', `\`${tag}\` takes no content.`, el.span, `Write \`/> ${tag} [ … ]: </\`.`)
      } else {
        const content = this.spans(el.content, ctx)
        if (content.length) node.content = content
      }
    } else if (el.flavor === 'block') {
      if (spec.model === 'inline') {
        const content = this.inlineFromLines(el.children, ctx)
        if (content.length) node.content = content
      } else if (spec.model === 'items') {
        const items = this.items(el.children, ctx)
        if (items.length) node.children = items
      } else {
        const kids = this.blockChildren(el.children, ctx)
        if (kids.length) node.children = kids
      }
    }

    if (tag === 'table') this.checkTable(el)
    this.rules.checkNode?.(el, node)

    // Bare tags with no attributes and one child are elided (RULEBOOK §4.7).
    if (tag === 'bare' && !node.attrs && !node.responsive && !node.on && !node.data && !node.aria && node.children?.length === 1) {
      return node.children[0] as IRNode
    }
    return node
  }

  private resolveTag(el: ElementNode): { tag: string; spec: TagSpec } | null {
    if (el.tag === null) return { tag: 'bare', spec: BARE_TAG }
    const tag = el.tag
    if (/^[A-Z]/.test(tag)) {
      this.diags.error('component-unsupported', `\`${tag}\` looks like a component; components are not part of JOTL v0.5.`, el.tagSpan, 'Components are planned (RULEBOOK §19). Tag names are lowercase.')
      return null
    }
    if ((TBD_TAGS as readonly string[]).includes(tag) && !own(this.rules.tags, tag)) {
      this.diags.error('not-yet-specified', `\`${tag}\` is not specified yet.`, el.tagSpan, 'The v0.5 draft lists it as TBD (RULEBOOK §13.9).')
      return null
    }
    const legacy = own(LEGACY_TAGS, tag)
    const spec = own(this.rules.tags, tag)
    if (legacy && !spec) {
      this.diags.error('legacy-syntax', `\`${tag}\` is not a JOTL v0.5 tag.`, el.tagSpan, legacy)
      return null
    }
    if (!spec) {
      const guess = closest(tag, Object.keys(this.rules.tags))
      this.diags.error('unknown-tag', `Unknown tag \`${tag}\`.`, el.tagSpan, guess ? `Did you mean \`${guess}\`?` : undefined)
      return null
    }
    return { tag, spec }
  }

  private wrongFlavor(el: ElementNode, tag: string, spec: TagSpec): void {
    const forms = spec.forms
    let hint: string
    if (forms.includes('void') && el.flavor === 'block') hint = `\`${tag}\` has no content; write \`!> ${tag} [ … ]\`.`
    else if (forms.includes('block')) hint = `Write \`> ${tag}: … <\`.`
    else if (forms.includes('inline')) hint = `\`${tag}\` goes inside text: \`/> ${tag}: … </\`.`
    else hint = `Write \`!> ${tag} [ … ]\`.`
    const as = el.flavor === 'block' ? 'a block' : el.flavor === 'inline' ? 'an inline element' : 'a void element'
    this.diags.error('wrong-flavor', `\`${tag}\` cannot be written as ${as}.`, el.span, hint)
  }

  private variant(el: ElementNode, tag: string, spec: TagSpec): string | undefined {
    if (el.variants.length > 1) {
      const second = el.variants[1] as { name: string; span: Span }
      const first = (el.variants[0] as { name: string }).name
      const hint =
        tag === 'button' && ['sm', 'md', 'lg'].includes(second.name)
          ? `Write \`> button.${first} [size=${second.name}]:\` (D6).`
          : 'A tag takes one variant; use attributes for configuration (D6).'
      this.diags.error('too-many-variants', `\`${tag}\` has more than one variant.`, second.span, hint)
    }
    const v = el.variants[0]
    let variant = spec.defaultVariant
    if (v) {
      if (!spec.variants) {
        this.diags.error('unknown-variant', `\`${tag}\` has no variants.`, v.span)
      } else if (!spec.variants.includes(v.name)) {
        const guess = closest(v.name, spec.variants)
        this.diags.error('unknown-variant', `\`${tag}\` has no variant \`${v.name}\`.`, v.span, guess ? `Did you mean \`${tag}.${guess}\`?` : `Variants: ${spec.variants.map((x) => `\`${x}\``).join(', ')}.`)
      } else variant = v.name
    }
    if (el.closerVariant && el.closerVariant.name !== variant) {
      this.diags.error('mismatched-closer', `The closer names \`${tag}.${el.closerVariant.name}\` but the block is \`${variant ? `${tag}.${variant}` : tag}\`.`, el.closerVariant.span, variant ? `Write \`< ${tag}.${variant}\` or \`< ${tag}\`.` : `Write \`< ${tag}\`.`)
    }
    return variant
  }

  // ── attributes ──────────────────────────────────────────────────────

  private attributes(el: ElementNode, tag: string, spec: TagSpec, variant: string | undefined, parent: Ctx, node: IRNode): void {
    const seen = new Set<string>()
    const childAttrs: Record<string, AttrSpec> = {
      ...(parent.spec.childAttrs ?? {}),
      ...((parent.variant && parent.spec.variantChildAttrs?.[parent.variant]) || {}),
    }
    for (const a of el.attrs) {
      const id = a.key + (a.breakpoint ? `^${a.breakpoint.raw}` : '')
      if (seen.has(id)) {
        this.diags.error('duplicate-attribute', `\`${id}\` is set twice.`, a.keySpan)
        continue
      }
      seen.add(id)

      // Edition-specific vocabulary may declare a dotted attribute such
      // as tooltip.title. All other namespaces keep their dedicated checks.
      if (a.ns !== undefined && !own(spec.attrs, a.key)) {
        this.namespaced(a, tag, spec, node)
        continue
      }

      const attrSpec = own(this.rules.globals, a.key) ?? own(spec.attrs, a.key) ??
        (variant ? own(spec.variantAttrs?.[variant], a.key) : undefined) ?? own(childAttrs, a.key)
      if (!attrSpec) {
        this.unknownAttribute(a, tag, spec, variant, childAttrs)
        continue
      }
      if (attrSpec.kind === 'unsupported') {
        this.diags.error('not-yet-supported', `\`${a.key}\` is not supported yet.`, a.keySpan, 'Item placement in `grid.flow` is deferred (D8e); items flow in source order.')
        continue
      }
      if (a.breakpoint && attrSpec.responsive === false) {
        this.diags.error('not-responsive', `\`${a.key}\` cannot vary by breakpoint.`, a.breakpoint.span)
        continue
      }
      const value = this.value(a, attrSpec, parent)
      if (value === undefined) continue
      if (a.breakpoint) {
        const min = this.breakpoint(a.breakpoint)
        if (min === undefined) continue
        ;((node.responsive ??= {})[a.key] ??= []).push({ min, value })
      } else {
        ;(node.attrs ??= {})[a.key] = value
      }
    }
    if (node.responsive) {
      for (const [key, list] of Object.entries(node.responsive)) {
        list.sort((x, y) => x.min - y.min)
        for (let i = 1; i < list.length; i += 1) {
          if ((list[i] as IRBreakpointValue).min === (list[i - 1] as IRBreakpointValue).min) {
            const a = el.attrs.find((x) => x.key === key && x.breakpoint) as AttrNode
            this.diags.error('duplicate-attribute', `Two overrides of \`${key}\` start at the same width.`, a.keySpan)
          }
        }
      }
    }
    for (const alternatives of spec.required ?? []) {
      if (!alternatives.some((k) => node.attrs?.[k] !== undefined || node.responsive?.[k] !== undefined)) {
        const names = alternatives.map((k) => `\`${k}\``).join(' or ')
        this.diags.error('missing-attribute', `\`${tag}\` needs ${names}.`, el.tagSpan, `Add \`[${alternatives[0]}="…"]\`.`)
      }
    }
  }

  private namespaced(a: AttrNode, tag: string, spec: TagSpec, node: IRNode): void {
    if (a.breakpoint) {
      this.diags.error('not-responsive', `\`${a.ns}.*\` attributes cannot vary by breakpoint.`, a.breakpoint.span)
      return
    }
    if (a.ns === 'data') {
      if (a.name.includes('.')) {
        this.diags.error('unknown-attribute', `\`${a.key}\` has more than one dot.`, a.keySpan, 'Write `data.name`.')
        return
      }
      if (a.value.type === 'invalid') return // already reported by the attribute lexer
      if (this.mode === 'template' && (a.value.type === 'ref' || a.value.type === 'expr')) return // checked when rendered
      const v = primitive(a.value)
      if (v === undefined) {
        this.diags.error('invalid-value', '`data.*` values are text, numbers or true/false.', a.valueSpan, 'References and actions are not allowed in `data.*`.')
        return
      }
      ;(node.data ??= {})[a.name] = v
      return
    }
    if (a.ns === 'aria') {
      const aria = this.rules.aria ?? ARIA_ATTRS
      const s = own(aria, a.name)
      if (!s) {
        const guess = closest(a.name, Object.keys(aria))
        this.diags.error('unknown-attribute', `Unknown accessibility attribute \`${a.key}\`.`, a.keySpan, guess ? `Did you mean \`aria.${guess}\`?` : `Use ${list(Object.keys(aria).map((k) => `aria.${k}`))}.`)
        return
      }
      const v = s.kind === 'enum' && a.value.type === 'boolean' && s.values?.includes(String(a.value.value))
        ? a.value.value : this.value(a, s, ROOT)
      if (v !== undefined) (node.aria ??= {})[a.name] = v
      return
    }
    if (a.ns === 'on') {
      if (!(ALL_EVENTS as readonly string[]).includes(a.name) && !spec.events?.includes(a.name)) {
        const guess = closest(a.name, ALL_EVENTS)
        this.diags.error('unknown-attribute', `Unknown event \`${a.key}\`.`, a.keySpan, guess ? `Did you mean \`on.${guess}\`?` : `Events: ${list(ALL_EVENTS.map((e) => `on.${e}`))}.`)
        return
      }
      const allowed = ['press', ...(spec.events ?? [])]
      if (!allowed.includes(a.name)) {
        const owner = a.name === 'submit' ? '`form`' : '`field`'
        this.diags.error('unknown-attribute', `\`${tag}\` has no \`${a.key}\` event.`, a.keySpan, `\`${a.key}\` belongs to ${owner}.`)
        return
      }
      if (a.value.type === 'invalid') return
      if (a.value.type !== 'action') {
        this.diags.error('invalid-value', `\`${a.key}\` takes an action such as \`@save\`.`, a.valueSpan, `Write \`${a.key}=@${a.name === 'press' ? 'handlePress' : 'handle'}\`.`)
        return
      }
      if (!this.checkAction(a.value, a.valueSpan)) return
      ;(node.on ??= {})[a.name] = actionValue(a.value)
      return
    }
    const hint = legacyAttrHint(a.key)
    this.diags.error('unknown-attribute', `Unknown attribute namespace \`${a.ns}\`.`, a.keySpan, hint ?? 'Namespaces are `on`, `data` and `aria`.')
  }

  private unknownAttribute(a: AttrNode, tag: string, spec: TagSpec, variant: string | undefined, childAttrs: Record<string, AttrSpec>): void {
    const legacy = legacyAttrHint(a.key)
    if (legacy) {
      this.diags.error('legacy-syntax', `\`${a.key}\` is not a JOTL v0.5 attribute.`, a.keySpan, legacy)
      return
    }
    // Belongs to another variant of the same tag?
    for (const [v, attrs] of Object.entries(spec.variantAttrs ?? {})) {
      if (v !== variant && attrs[a.key]) {
        this.diags.error('unknown-attribute', `\`${a.key}\` belongs to \`${tag}.${v}\`.`, a.keySpan)
        return
      }
    }
    // A placement attribute used outside its parent?
    const placementOwners: Record<string, string> = {
      col: '`grid.fixed`',
      row: '`grid.fixed`',
      area: '`grid.fixed`',
      span: '`grid`',
      place: '`grid.flow`',
      grow: '`flex`',
      pin: '`stack`',
    }
    const owner = placementOwners[a.key]
    if (owner) {
      this.diags.error('unknown-attribute', `\`${a.key}\` only applies to children of ${owner}.`, a.keySpan)
      return
    }
    const candidates = [
      ...Object.keys(this.rules.globals),
      ...Object.keys(spec.attrs),
      ...Object.keys((variant && spec.variantAttrs?.[variant]) || {}),
      ...Object.keys(childAttrs),
    ]
    const guess = closest(a.key, candidates)
    this.diags.error('unknown-attribute', `\`${tag}\` has no attribute \`${a.key}\`.`, a.keySpan, guess ? `Did you mean \`${guess}\`?` : candidates.length ? `Attributes: ${list(candidates)}.` : undefined)
  }

  private breakpoint(bp: { raw: string; span: Span }): number | undefined {
    const px = /^(\d+(?:\.\d+)?)px$/.exec(bp.raw)
    if (px) return Number(px[1])
    const known = this.breakpoints[bp.raw]
    if (known !== undefined) return known
    const unit = /^(\d+(?:\.\d+)?)(r?em|vw|vh|%|pt|cm|mm|in)$/.exec(bp.raw)
    if (unit) {
      const n = Number(unit[1])
      const hint = unit[2] === 'em' || unit[2] === 'rem' ? `Write \`^${n * REM_PX}px\` (1${unit[2]} = ${REM_PX}px).` : 'Write a pixel width such as `^768px`.'
      this.diags.error('invalid-value', `Breakpoint widths are in px, not \`${unit[2]}\`.`, bp.span, hint)
      return undefined
    }
    const names = Object.keys(this.breakpoints)
    const guess = closest(bp.raw, names)
    const hint =
      bp.raw === 'mobile'
        ? 'The base value is the mobile value; there is no `mobile` breakpoint (D5).'
        : guess
          ? `Did you mean \`${guess}\`?`
          : names.length
            ? `Breakpoints: ${list(names)}, or a pixel width such as \`768px\`.`
            : 'Use a pixel width such as `768px`.'
    this.diags.error('unknown-breakpoint', `Unknown breakpoint \`${bp.raw}\`.`, bp.span, hint)
    return undefined
  }

  // ── values ──────────────────────────────────────────────────────────

  private value(a: AttrNode, spec: AttrSpec, parent: Ctx): IRValue | undefined {
    let lit = a.value
    if (lit.type === 'invalid') return undefined // already reported by the attribute lexer
    if (spec.kind === 'bind' && this.rules.binding) return this.rules.binding(a)
    if (spec.kind === 'bind' && this.mode !== 'plain') {
      this.diags.error('not-yet-supported', '`bind` is not supported when rendering with data.', a.keySpan, 'Set the initial value with `value=&path`; a form posts its field values with `@post` (D39).')
      return undefined
    }
    if (this.mode === 'template' && (lit.type === 'ref' || lit.type === 'expr')) {
      return lit.type === 'ref' ? { ref: lit.path, sigil: lit.sigil } : { expr: lit.source } // checked when rendered
    }
    if (lit.type === 'json') {
      if (spec.kind === 'options' && this.rules.options) return this.rules.options(lit.value, a.valueSpan)
      this.diags.error('invalid-value', `\`${a.key}\` cannot be ${Array.isArray(lit.value) ? 'a list' : 'an object'}.`, a.valueSpan, 'Reference a text, number or true/false value from the data.')
      return undefined
    }
    // A text value from the data, for an attribute that takes a length, number, duration…: read it as a token.
    if (lit.type === 'string' && lit.fromData && !TEXT_KINDS.has(spec.kind)) {
      const t = classifyToken(lit.value.trim())
      if (t.type === 'number' || t.type === 'length' || t.type === 'duration' || t.type === 'range' || t.type === 'ident') lit = t
    }
    const fail = (message: string, hint?: string, code = 'invalid-value'): undefined => {
      this.diags.error(code, message, a.valueSpan, hint)
      return undefined
    }
    const from = <T extends IRValue>(r: Result<T>): T | undefined => (r.ok ? r.value : fail(r.message, r.hint, r.code))
    const key = a.key

    if (spec.kind === 'bind') {
      if (lit.type === 'ref' && lit.sigil === '&') return { ref: lit.path, sigil: '&' }
      return fail('`bind` takes a `&` reference.', 'Write `bind=&name`.')
    }
    if (lit.type === 'ref' || lit.type === 'expr') {
      if (['string', 'scalar', 'boolean', 'number', 'integer', 'any'].includes(spec.kind)) {
        return lit.type === 'ref' ? { ref: lit.path, sigil: lit.sigil } : { expr: lit.source }
      }
      return fail(`\`${key}\` cannot take a reference in v0.5.`, 'References are carried only in text-like attributes until data binding is specified (D22).')
    }

    switch (spec.kind) {
      case 'string':
        if (lit.type === 'string' || lit.type === 'ident') return lit.value
        if (lit.type === 'number' || lit.type === 'length' || lit.type === 'duration') return lit.raw
        return fail(`\`${key}\` takes text.`, `Write \`${key}="…"\`.`)
      case 'scalar':
        if (lit.type === 'string' || lit.type === 'ident') return lit.value
        if (lit.type === 'number') return lit.value
        return fail(`\`${key}\` takes text or a number.`)
      case 'any': {
        const v = primitive(lit)
        return v === undefined ? fail(`\`${key}\` takes text, a number or true/false.`) : v
      }
      case 'boolean':
        if (lit.type === 'boolean') return lit.value
        return fail(`\`${key}\` is \`true\` or \`false\`.`, `Write \`${key}\` alone for true.`)
      case 'number':
      case 'integer': {
        if (lit.type !== 'number') return fail(`\`${key}\` takes a number.`)
        if (spec.kind === 'integer' && !Number.isInteger(lit.value)) return fail(`\`${key}\` takes a whole number.`)
        if (spec.min !== undefined && lit.value < spec.min) return fail(`\`${key}\` must be at least ${spec.min}.`)
        return lit.value
      }
      case 'enum': {
        const values = spec.values ?? []
        if ((lit.type === 'ident' || lit.type === 'string') && values.includes(lit.value)) return lit.value
        const raw = lit.type === 'ident' || lit.type === 'string' ? lit.value : literalText(lit)
        const guess = closest(raw, values)
        return fail(`\`${raw}\` is not a valid \`${key}\`.`, guess ? `Did you mean \`${guess}\`? Values: ${list(values)}.` : `Values: ${list(values)}.`)
      }
      case 'position':
      case 'pin': {
        const values: string[] = [...POSITIONS, ...(spec.kind === 'pin' ? ['fill'] : [])]
        if ((lit.type === 'ident' || lit.type === 'string') && values.includes(lit.value)) return lit.value
        return fail(`\`${literalText(lit)}\` is not a valid \`${key}\`.`, `Values: ${list(values)}.`)
      }
      case 'space': {
        if ((lit.type === 'ident' || lit.type === 'string') && (SPACE_TOKENS as readonly string[]).includes(lit.value)) return lit.value
        if (lit.type === 'length' && lit.px >= 0) return lit.px
        if (lit.type === 'number' && lit.value === 0) return 0
        return fail(`\`${literalText(lit)}\` is not a spacing value.`, `Use ${list(SPACE_TOKENS)} or a length such as \`12px\`.`)
      }
      case 'length':
        if (lit.type === 'length' && lit.px >= 0) return lit.px
        if (lit.type === 'number' && lit.value === 0) return 0
        return fail(`\`${key}\` takes a length.`, lit.type === 'number' ? `Write \`${lit.raw}px\`.` : 'Write a length such as `200px` or `12rem`.')
      case 'size':
        if ((lit.type === 'ident' || lit.type === 'string') && ['sm', 'md', 'lg'].includes(lit.value)) return lit.value
        if (lit.type === 'length' && lit.px > 0) return lit.px
        return fail(`\`${key}\` is \`sm\`, \`md\`, \`lg\` or a length.`)
      case 'duration':
        if (lit.type === 'duration') return lit.ms
        return fail(`\`${key}\` takes a duration.`, lit.type === 'number' ? `Write \`${lit.raw}s\` or \`${lit.raw}ms\`.` : 'Write a duration such as `5s`.')
      case 'ratio':
        return from(parseRatio(lit))
      case 'action':
        if (lit.type === 'action') return this.checkAction(lit, a.valueSpan) ? (actionValue(lit) as unknown as IRValue) : undefined
        return fail(`\`${key}\` takes an action such as \`@save\`.`)
      case 'options':
        return from(parseOptions(lit))
      case 'tracks':
        return from(parseTracks(lit) as Result<IRValue>)
      case 'areas':
        return from(parseAreas(lit))
      case 'flow-cols':
        return from(parseFlowCols(lit) as Result<IRValue>)
      case 'flow-rows':
        return from(parseFlowRows(lit) as Result<IRValue>)
      case 'fill':
        return from(parseFill(lit) as Result<IRValue>)
      case 'span':
        return from(parseSpan(lit))
      case 'placement': {
        const r = parsePlacement(lit)
        if (!r.ok) return fail(r.message, r.hint)
        if (parent.grid && r.value.end > parent.grid.maxCols && key === 'col') {
          this.diags.error('placement-out-of-range', `\`${key}=${literalText(lit)}\` is outside the grid's ${parent.grid.maxCols} column${parent.grid.maxCols === 1 ? '' : 's'}.`, a.valueSpan)
          return undefined
        }
        return r.value as unknown as IRValue
      }
      case 'unsupported':
        return undefined
    }
  }

  // ── structural checks ───────────────────────────────────────────────

  /** Grid shape checks at every breakpoint (D8f); returns what children are checked against. */
  private gridInfo(el: ElementNode, node: IRNode): GridInfo {
    const at = (key: string, min: number): IRValue | undefined => {
      let v = node.attrs?.[key]
      for (const o of node.responsive?.[key] ?? []) if (o.min <= min) v = o.value
      return v
    }
    const mins = new Set<number>([0])
    for (const key of ['cols', 'rows', 'areas']) for (const o of node.responsive?.[key] ?? []) mins.add(o.min)
    let maxCols = 0
    let areaNames: Set<string> | null = null
    const areasAttr = el.attrs.find((a) => a.key === 'areas') ?? el.attrs.find((a) => a.key === 'cols') ?? el.attrs[0]
    const span = areasAttr?.valueSpan ?? el.tagSpan
    for (const min of [...mins].sort((a, b) => a - b)) {
      const cols = at('cols', min) as IRValue[] | undefined
      const rows = at('rows', min) as IRValue[] | undefined
      const areas = at('areas', min) as (string | null)[][] | undefined
      const where = min === 0 ? '' : ` from ${min}px`
      if (areas) {
        const w = (areas[0] ?? []).length
        if (cols && cols.length !== w) this.diags.error('invalid-areas', `\`areas\` has ${w} column${w === 1 ? '' : 's'} but \`cols\` has ${cols.length}${where}.`, span)
        if (rows && rows.length !== areas.length) this.diags.error('invalid-areas', `\`areas\` has ${areas.length} row${areas.length === 1 ? '' : 's'} but \`rows\` has ${rows.length}${where}.`, span)
        areaNames ??= new Set()
        for (const row of areas) for (const cell of row) if (cell) areaNames.add(cell)
      }
      maxCols = Math.max(maxCols, cols ? cols.length : areas ? (areas[0] ?? []).length : 1)
    }
    // Check `area=` on children here, where the area names are known.
    for (const child of el.children) {
      if (child.kind !== 'element') continue
      for (const a of child.attrs) {
        if (a.key !== 'area' || a.ns) continue
        const name = a.value.type === 'string' || a.value.type === 'ident' ? a.value.value : null
        if (name === null) continue
        if (!areaNames) this.diags.error('unknown-area', `The grid has no \`areas\`, so \`area=${name}\` cannot be placed.`, a.valueSpan, 'Add `areas="…"` to the grid, or use `col=`/`row=`.')
        else if (!areaNames.has(name)) {
          const guess = closest(name, areaNames)
          this.diags.error('unknown-area', `The grid has no area \`${name}\`.`, a.valueSpan, guess ? `Did you mean \`${guess}\`?` : `Areas: ${list([...areaNames])}.`)
        }
      }
    }
    return { maxCols, areaNames }
  }

  private checkTable(el: ElementNode): void {
    let expected: number | null = null
    let index = 0
    for (const child of el.children) {
      if (child.kind !== 'element') continue
      const cells = child.children.filter((c) => c.kind === 'item').length
      if (child.tag === 'headers') {
        if (index > 0) this.diags.error('invalid-child', '`headers` must be the first row of the table, and only one is allowed.', child.tagSpan)
        expected = cells
      } else if (child.tag === 'entry') {
        if (expected === null) expected = cells
        else if (cells !== expected) this.diags.error('cell-count', `This row has ${cells} cell${cells === 1 ? '' : 's'}; the table has ${expected}.`, child.tagSpan)
      }
      index += 1
    }
  }
}

function joinLines(lines: InlineNode[][]): InlineNode[] {
  const out: InlineNode[] = []
  lines.forEach((line, i) => {
    if (i > 0 && line.length) {
      const span = (line[0] as InlineNode).span
      out.push({ kind: 'text', value: ' ', span })
    }
    out.push(...line)
  })
  return normalizeInline(out)
}

function primitive(lit: Literal): string | number | boolean | undefined {
  switch (lit.type) {
    case 'string':
    case 'ident':
      return lit.value
    case 'number':
      return lit.value
    case 'boolean':
      return lit.value
    case 'length':
    case 'duration':
      return lit.raw
    default:
      return undefined
  }
}

export function literalValue(lit: Literal): IRValue {
  switch (lit.type) {
    case 'string':
    case 'ident':
      return lit.value
    case 'number':
      return lit.value
    case 'boolean':
      return lit.value
    case 'length':
      return lit.px
    case 'duration':
      return lit.ms
    case 'range':
      return { from: literalValue(lit.from), to: literalValue(lit.to) }
    case 'ref':
      return { ref: lit.path, sigil: lit.sigil }
    case 'expr':
      return { expr: lit.source }
    case 'action':
      return actionValue(lit) as unknown as IRValue
    case 'json':
      return lit.value as IRValue
    case 'invalid':
      return null
  }
}

function actionValue(lit: Extract<Literal, { type: 'action' }>): IRAction {
  const a: IRAction = { action: lit.name }
  if (lit.args.length) a.args = lit.args.map(literalValue)
  return a
}

function literalText(lit: Literal): string {
  switch (lit.type) {
    case 'string':
    case 'ident':
      return lit.value
    case 'boolean':
      return String(lit.value)
    case 'ref':
      return lit.sigil + lit.path
    case 'expr':
      return `{${lit.source}}`
    case 'json':
      return JSON.stringify(lit.value)
    default:
      return lit.raw
  }
}

/** A `@navigate` / `@post` path must stay on the server that sent the screen (D38). */
export function pathProblem(path: string): { message: string; hint: string } | undefined {
  if (!path.startsWith('/') || path.startsWith('//') || /^[a-z][\w+.-]*:/i.test(path)) {
    return { message: `\`${path}\` is not a path on this server.`, hint: 'Paths start with `/`, as in `"/products/tote"`; use `@open(url)` for other sites.' }
  }
  if (/\s/.test(path)) return { message: `\`${path}\` contains spaces.`, hint: 'Encode spaces as `%20`.' }
  return undefined
}

/** `@open` takes an absolute web, mail or phone URL (D38). */
export function urlProblem(url: string): { message: string; hint: string } | undefined {
  if (/^(https?:\/\/[^\s/]+|mailto:|tel:)/i.test(url)) return undefined
  return { message: `\`${url}\` is not a URL that \`@open\` can open.`, hint: 'Use an `https://`, `http://`, `mailto:` or `tel:` URL; for screens on this server use `@navigate("/path")`.' }
}

function list(items: readonly string[]): string {
  return items.map((x) => (x.startsWith('`') ? x : `\`${x}\``)).join(', ')
}
