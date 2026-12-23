/** Developer-only evidence about what was checked. No application values. */
import type { JotFile, Literal } from '../v05/ast'
import type { Span } from '../v05/diagnostics'
import { refsOf, type Expr } from '../v05/expr'
import { parseExpr } from '../v06/expressions'
import { typeName } from '../v06/types'
import type { InterfaceOptions } from '../v06/declarations'
import { parseDisplay, type ScriptUnit } from '../jotscript/syntax'
import { walk } from './source'
import type { JotSymbol } from './symbols'
import type { Control } from './behavior'

export type Contracts = Pick<InterfaceOptions, 'props' | 'actions'>
type Origin = 'declared' | 'imported' | 'supplied' | 'inferred' | 'unavailable'
export interface CheckedInput {
  name: string
  kind: 'prop' | 'state' | 'derive' | 'let' | 'store' | 'resource'
  origin: Origin
  type: string
  value: 'local' | 'deferred' | 'validated' | 'unverified'
  uses: Span[]
}

export interface CheckedHandler {
  name: string
  origin: Exclude<Origin, 'inferred'> | 'builtin'
  resolution: Control['resolution']
  parameters?: readonly string[]
  uses: Span[]
}

export interface CheckCoverage {
  sample: 'none' | 'rejected' | 'checked'
  inputs: CheckedInput[]
  handlers: CheckedHandler[]
}

/** The outline supplies checked types and declaration sites. Include symbolic
 * template reads without a schema, even when no sample visits their branch. */
export function collectCoverage(tree: JotFile, unit: ScriptUnit, symbols: JotSymbol[], controls: Control[],
                                signatures: Readonly<Record<string, readonly string[]>>,
                                schema: Contracts, sample: CheckCoverage['sample']): CheckCoverage {
  const inputs = new Map<string, CheckedInput>()
  const handlers = new Map<string, CheckedHandler>()
  const items = new Map(unit.items.map(item => [item.name, item]))
  for (const symbol of symbols) {
    const { name, kind } = symbol
    if (kind !== 'prop' && kind !== 'state' && kind !== 'derive' && kind !== 'let' &&
        kind !== 'store' && kind !== 'resource') continue
    const type = symbol.typeLabel ?? (symbol.value ? typeName(symbol.value) : 'Unknown')
    const cell = items.get(name)
    const origin = Object.hasOwn(schema.props ?? {}, name) ? 'supplied'
      : symbol.imported ? 'imported'
      : cell && (cell.kind === 'derive' || cell.kind === 'let' || cell.kind === 'state') && !cell.type
        ? 'inferred' : 'declared'
    const value = kind !== 'prop' ? 'local' : sample === 'none' ? 'deferred'
      : sample === 'checked' && type !== 'Unknown' ? 'validated' : 'unverified'
    inputs.set(name, { name, kind, type, origin, value, uses: [] })
  }

  function use(path: string, span: Span) {
    const name = path.split('.')[0]!
    let input = inputs.get(name)
    if (!input) {
      input = { name, kind: 'prop', origin: 'unavailable', type: 'Unknown', value: 'unverified', uses: [] }
      inputs.set(name, input)
    }
    input.uses.push(span)
  }
  function expression(expr: Expr, span: Span) {
    for (const ref of refsOf(expr)) if (ref.sigil === '&') use(ref.path[0]!, span)
  }
  function display(node: unknown, span: Span) {
    if (!node || typeof node !== 'object') return
    if ('kind' in node && node.kind === 'name' && 'sigil' in node && node.sigil === '&' &&
        'name' in node && typeof node.name === 'string') use(node.name, span)
    for (const child of Object.values(node)) display(child, span)
  }
  function literal(value: Literal, span: Span) {
    if (value.type === 'ref' && value.sigil === '&') use(value.path, span)
    if (value.type === 'expr') {
      const parsed = parseExpr(value.source)
      if (parsed.ok) expression(parsed.expr, span)
      else display(parseDisplay(value.source, span), span)
    }
    if (value.type === 'action') for (const arg of value.args) literal(arg, span)
  }
  walk(tree, node => {
    if (node.kind === 'element') for (const attr of node.attrs) literal(attr.value, attr.valueSpan)
    if (node.kind === 'for') expression(node.list, node.span)
    if (node.kind === 'if') for (const branch of node.branches) if (branch.cond) expression(branch.cond, branch.span)
    if (node.kind === 'ref' && node.sigil === '&') use(node.path, node.span)
    if (node.kind === 'expr') literal({ type: 'expr', source: node.source }, node.span)
    if (node.kind === 'action') for (const arg of node.args) literal(arg, node.span)
  })
  for (const meta of tree.meta) for (const attr of meta.attrs) literal(attr.value, attr.valueSpan)

  for (const {target: name, resolution, location} of controls) {
    let handler = handlers.get(name)
    if (!handler) {
      const origin = resolution === 'builtin' ? 'builtin' : resolution === 'unknown' ? 'unavailable'
        : Object.hasOwn(schema.actions ?? {}, name) ? 'supplied'
        : (resolution === 'host' && !tree.actions?.body) || (resolution === 'local' && !items.has(name))
          ? 'imported' : 'declared'
      const parameters = Object.hasOwn(signatures, name) ? signatures[name] : undefined
      handler = { name, origin, resolution, parameters, uses: [] }
      handlers.set(name, handler)
    }
    handler.uses.push(location)
  }
  return { sample, inputs: [...inputs.values()], handlers: [...handlers.values()] }
}
