/** Static, source-level review. No rendered values, event handles or generated Rust. */
import type { BlockChild, ElementNode, InlineNode, Literal } from '../v05/ast'
import { DiagnosticBag, type Diagnostic, type Span } from '../v05/diagnostics'
import { refsOf, type Expr } from '../v05/expr'
import { parseFile } from '../v05/parser'
import { SourceText } from '../v05/source'
import { parseExpr } from '../v06/expressions'
import { BUILTIN_ACTIONS } from '../v06/vocab'
import { readUnit } from '../jotscript/components'
import { type Callable, parseDisplay } from '../jotscript/syntax'
import { collectCoverage, type CheckCoverage, type Contracts } from './coverage'
import type { JotSymbol } from './symbols'

type Site = Span & { file: string }
export type ReviewDiagnostic = Site & Pick<Diagnostic, 'code' | 'severity'>
export interface Control {
  identity: string | null
  tag: string
  event: string
  label: string
  accessibleName?: string
  location: Site
  target: string
  resolution: 'local' | 'host' | 'builtin' | 'component' | 'unknown'
  declaration?: Site
  arguments: { source: string; type: string }[]
  bindings: string[]
  /** Syntactic assignments in this action only. They may be conditional. */
  writes: string[]
}
export interface BehaviorSnapshot {
  profile: 'template' | 'local'
  controls: Control[]
  diagnostics: ReviewDiagnostic[]
  /** Omitted if source errors prevent inspection. */
  coverage?: CheckCoverage
}
export interface BehaviorChange {
  kind: 'added' | 'removed' | 'action' | 'arguments' | 'label' | 'binding' | 'implementation'
  before?: Control
  after?: Control
}
export interface BehaviorReport {
  version: 1
  status: 'invalid' | 'partial' | 'compared'
  matched: number
  before: BehaviorSnapshot
  after: BehaviorSnapshot
  changes: BehaviorChange[]
  unmatched: { side: 'before' | 'after'; reason: 'ambiguous' | 'unidentified'; control: Control }[]
}

// Literal payloads and method bodies may contain private values. Keep the comparison
// data in memory only. JSON is a report, never a source for another comparison.
interface Detail {
  args: string
  label: string
  binding: string
  implementation?: string
}
const details = new WeakMap<Control, Detail>()

function methodInfo(method: Callable, file: string) {
  const writes = new Set<string>()
  // Parser nodes all use "at" for positions. Ignore comments and movement.
  const implementation = JSON.stringify(method, (key, value) => {
    if (key === 'at') return undefined
    if (value?.kind === 'assign') writes.add(value.name)
    return value
  })
  return { declaration: { file, ...method.at }, writes: [...writes].sort(), implementation }
}

function refName(ref: Extract<Expr, { kind: 'ref' }>) {
  return ref.sigil + ref.path.join('.')
}

function expression(source: string) {
  const result = parseExpr(source)
  return result.ok ? result.expr : undefined
}

// Expose symbolic inputs, never the value at an input or the text of an expression.
function symbolic(value: Literal): string {
  switch (value.type) {
    case 'ref': return value.sigil + value.path
    case 'expr': {
      const expr = expression(value.source)
      return expr ? '{' + refsOf(expr).map(refName).join(', ') + '}' : '{…}'
    }
    case 'number': case 'boolean': return String(value.value)
    default: return '<literal>'
  }
}

function inputType(value: Literal) {
  switch (value.type) {
    case 'number': return Number.isSafeInteger(value.value) ? 'Int' : 'Float'
    case 'boolean': return 'Bool'
    case 'string': case 'ident': return 'String'
    default: return 'Unknown'
  }
}

function comparable(value: Literal): unknown {
  if (value.type === 'expr') {
    const parsed = expression(value.source)
    if (parsed) return parsed
    // Local display expressions can also contain JotScript calls and blocks.
    // Use a constant span so source movement does not look like a change.
    try { return parseDisplay(value.source, { line: 1, column: 1, endLine: 1, endColumn: 1 }) }
    catch { return value.source }
  }
  if (value.type === 'ref') return [value.type, value.sigil, value.path]
  if ('value' in value) return [value.type, value.value]
  return value
}

function attr(el: ElementNode, name: string) {
  return el.attrs.find(a => a.key === name)?.value
}

function caption(value?: Literal): string | undefined {
  if (value) return value.type === 'string' || value.type === 'ident' ? value.value : symbolic(value)
}

function visibleLabel(el: ElementNode) {
  // A same-line button body is still a block with a textline child. Do not
  // absorb labels from nested controls such as a button inside a card.
  const inputs: unknown[] = []
  const lines = el.children.flatMap(n => n.kind === 'textline' ? [label(n.content, inputs)] : [])
  let text = label(el.content, inputs) || lines.join(' ').trim()
  if (!text) {
    const fallback = attr(el, 'label')
    text = caption(fallback) ?? ''
    if (fallback?.type === 'expr') inputs.push(comparable(fallback))
  }
  return { text, detail: JSON.stringify([text, inputs]) }
}

function label(nodes: InlineNode[], inputs: unknown[]): string {
  return nodes.map(n => {
    switch (n.kind) {
      case 'text': return n.value
      case 'ref': inputs.push([n.sigil, n.path]); return n.sigil + n.path
      case 'expr': {
        const value = { type: 'expr' as const, source: n.source }
        inputs.push(comparable(value))
        return symbolic(value)
      }
      case 'element': return label(n.content, inputs)
      case 'action': return ''
    }
  }).join('').replace(/\s+/g, ' ').trim()
}

// A key is relative to its owner. Keep literal and symbolic key types distinct.
// A row pattern is one source site, not a claim about resolved runtime instances.
function anchors(el: ElementNode): string[] {
  const parts: string[] = []
  const key = attr(el, 'key')
  if (key && key.type !== 'expr') parts.push('key:' + key.type + ':' + caption(key))
  for (const name of ['id', 'data.testid', 'part']) {
    const v = attr(el, name)
    if (v && (v.type === 'string' || v.type === 'ident') && v.value) {
      parts.push(name + ':' + v.value)
      break
    }
  }
  return parts
}

interface Context {
  scope: string[]
  conditions: unknown[]
  bindings: string[]
  row?: string
}

/** Only called with a successfully checked 0.6 source and the checker's signatures. */
export function inspectControls(source: string, file: string, profile: BehaviorSnapshot['profile'],
                                actions: Readonly<Record<string, readonly string[]>>, symbols: JotSymbol[],
                                schema: Contracts, sample: CheckCoverage['sample']) {
  const src = new SourceText(source, '0.6')
  const tree = parseFile(src, new DiagnosticBag())
  const unit = readUnit(tree, src)
  const methods = new Map<string, ReturnType<typeof methodInfo>>()
  for (const d of unit.items) if (d.kind === 'action') methods.set(d.name, methodInfo(d, file))
  const controls: Control[] = []

  function visit(el: ElementNode, ctx: Context) {
    const tag = el.tag ?? 'text'
    const anchor = anchors(el)
    const scope = [...ctx.scope, ...anchor]
    const conditions = [...ctx.conditions]
    const bindings = [...ctx.bindings]
    for (const name of ['disabled', 'key']) {
      const value = attr(el, name)
      if (!value || (name === 'key' && value.type !== 'expr')) continue
      conditions.push([name, comparable(value)])
      bindings.push(name + '=' + symbolic(value))
    }
    for (const a of el.attrs) {
      if (a.ns !== 'on' || a.value.type !== 'action') continue
      const {name: target, args} = a.value
      const signature = Object.hasOwn(actions, target) ? actions[target] : undefined
      const local = methods.get(target)
      const builtin = Object.hasOwn(BUILTIN_ACTIONS, target) ||
        profile === 'local' && !signature && (target === 'resource.retry' || target === 'retry')
      const resolution = builtin ? 'builtin' : unit.events.some(e => e.name === target) ? 'component'
        : !signature ? 'unknown' : profile === 'template' ? 'host' : 'local'
      const call = args.map((arg,i) => ({ source: symbolic(arg), type: signature?.[i] ?? inputType(arg) }))
      // The local checker accepts one extra final parameter for these payloads.
      if (profile === 'local' && signature?.length === args.length + 1 &&
          ['change','input','submit','drop'].includes(a.name)) {
        call.push({ source: '$event', type: signature[args.length]! })
      }
      const inputs = el.attrs.filter(a => !a.breakpoint && ['bind', 'value', 'options'].includes(a.key))
        .sort((left, right) => left.key.localeCompare(right.key))
      const aria = attr(el, 'aria.label')
      const visible = visibleLabel(el)
      const control: Control = {
        identity: anchor.length || ctx.row ? JSON.stringify(scope) : null,
        tag, event: a.name, label: visible.text,
        accessibleName: caption(aria), location: {file, ...a.valueSpan},
        target, resolution, declaration: local?.declaration, arguments: call,
        bindings: [...bindings, ...inputs.map(input => input.key + '=' + symbolic(input.value))],
        writes: local?.writes ?? [],
      }
      details.set(control, {
        label: visible.detail,
        args: JSON.stringify([args.map(comparable), call.map(arg => arg.type)]),
        binding: JSON.stringify([conditions, inputs.map(input => [input.key, comparable(input.value)]), aria && comparable(aria)]),
        implementation: local?.implementation,
      })
      controls.push(control)
    }
    const inner = { ...ctx, scope, bindings, conditions }
    walk(el.children, inner)
    walk(el.content, inner)
  }

  function walk(nodes: (BlockChild | InlineNode)[], ctx: Context) {
    for (const n of nodes) {
      switch (n.kind) {
        case 'element': visit(n, ctx); break
        case 'item': case 'textline': walk(n.content, ctx); break
        case 'for': {
          const row = refName(n.list)
          walk(n.children, { ...ctx, row, scope: [...ctx.scope, 'for:' + row],
            bindings: [...ctx.bindings, '$' + n.item + ' in ' + row] })
          break
        }
        case 'if': {
          const prior: Expr[] = []
          for (const b of n.branches) {
            const tests = [...prior, b.cond]
            const inputs = tests.flatMap(t => t ? refsOf(t).map(refName) : [])
            walk(b.children, {...ctx, conditions: [...ctx.conditions, tests],
              bindings: [...ctx.bindings, 'if ' + [...new Set(inputs)].join(', ')] })
            if (b.cond) prior.push(b.cond)
          }
          break
        }
        case 'boundary':
          for (const b of n.branches) walk(b.children, {...ctx, scope: [...ctx.scope, 'boundary:' + b.kind]})
          break
      }
    }
  }
  walk(tree.document?.children ?? [], {scope: [], conditions: [], bindings: []})
  return { controls, coverage: collectCoverage(tree, unit, symbols, controls, actions, schema, sample) }
}

function comparePair(before: Control, after: Control, changes: BehaviorChange[]) {
  const left = details.get(before), right = details.get(after)
  if (!left || !right) throw new Error('Compare the original review snapshots in memory.')
  const add = (kind: BehaviorChange['kind']) => changes.push({kind, before, after})
  if (before.target !== after.target || before.resolution !== after.resolution) add('action')
  else if (left.implementation !== right.implementation) add('implementation')
  if (left.args !== right.args) add('arguments')
  if (left.label !== right.label) add('label')
  if (left.binding !== right.binding || JSON.stringify(before.bindings) !== JSON.stringify(after.bindings)) add('binding')
}

export function compareBehavior(before: BehaviorSnapshot, after: BehaviorSnapshot): BehaviorReport {
  const report: BehaviorReport = { version: 1, status: 'invalid', matched: 0, before, after, changes: [], unmatched: [] }
  if ([...before.diagnostics, ...after.diagnostics].some(d => d.severity === 'error')) return report
  const groups = new Map<string, { before: Control[]; after: Control[] }>()
  for (const side of ['before','after'] as const) {
    for (const control of report[side].controls) {
      if (control.identity === null) {
        report.unmatched.push({side, control, reason:'unidentified'})
        continue
      }
      const key = JSON.stringify([control.identity, control.tag, control.event])
      let group = groups.get(key)
      if (!group) groups.set(key, group = {before:[], after:[]})
      group[side].push(control)
    }
  }
  for (const group of groups.values()) {
    if (group.before.length > 1 || group.after.length > 1) {
      for (const side of ['before','after'] as const) {
        for (const control of group[side]) {
          report.unmatched.push({side, control, reason:'ambiguous'})
        }
      }
      continue
    }
    const a = group.before[0], b = group.after[0]
    if (a && b) {
      report.matched++
      comparePair(a, b, report.changes)
    } else if (a) report.changes.push({kind:'removed',before:a})
    else if (b) report.changes.push({kind:'added',after:b})
  }
  report.status = report.unmatched.length ? 'partial' : 'compared'
  return report
}
