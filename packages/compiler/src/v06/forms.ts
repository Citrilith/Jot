import type { AttrNode, BlockChild, ElementNode, InlineNode, JotFile, Literal } from '../v05/ast'
import type { DiagnosticBag, Span } from '../v05/diagnostics'
import { refsOf } from '../v05/expr'
import type { IRNode } from '../v05/ir'
import { parseExpr } from './expressions'
import type { Origins } from './identity'

/** A name may describe a single value or an ordered collection, never both. */
type Fields = Map<string, Set<'one' | 'many'>>

function fieldName(raw: string, span: Span, bag: DiagnosticBag) {
  const many = raw.endsWith('[]')
  const name = many ? raw.slice(0, -2) : raw
  if (!name.trim() || name !== name.trim() || /[[\]]/.test(name)) {
    bag.error('invalid-field-name', 'Use a nonempty field name with one optional trailing `[]`.', span)
    return
  }
  return { name, many }
}

function declare(fields: Fields, raw: string, span: Span, bag: DiagnosticBag): string | undefined {
  const field = fieldName(raw, span, bag)
  if (!field) return
  const { name, many } = field
  const seen = fields.get(name) ?? new Set<'one' | 'many'>()
  if (seen.size && (!many || seen.has('one'))) {
    bag.error('duplicate-field', `\`${name}\` conflicts with another field in the same form.`, span,
      'Choose unique field names or mark every collection entry with `[]`.')
  }
  seen.add(many ? 'many' : 'one')
  fields.set(name, seen)
  return many ? name : undefined
}

function clone(fields: Fields): Fields {
  return new Map([...fields].map(([key, modes]) => [key, new Set(modes)]))
}

/** Check all alternatives without treating mutually exclusive branches as siblings. */
export function checkForms(file: JotFile, bag: DiagnosticBag, prepareField?: (field: ElementNode) => void): void {
  function visit(nodes: (BlockChild | InlineNode)[], fields?: Fields): void {
    for (const n of nodes) {
      if (n.kind === 'if') {
        const branches = n.branches.map(b => {
          const branch = fields && clone(fields)
          visit(b.children, branch)
          return branch
        })
        for (const branch of branches) {
          if (!fields || !branch) continue
          for (const [name, modes] of branch) fields.set(name, new Set([...(fields.get(name) ?? []), ...modes]))
        }
      } else if (n.kind === 'boundary') {
        // Refresh and recovery controls can appear alongside the ready body.
        for (const arm of n.branches) visit(arm.children, fields)
      } else if (n.kind === 'for') visit(n.children, fields)
      else if (n.kind === 'textline' || n.kind === 'item') visit(n.content, fields)
      else if (n.kind === 'element') {
        if (n.tag === 'field') prepareField?.(n)
        if (n.tag === 'form' && fields) bag.error('nested-form', 'Forms cannot be nested.', n.tagSpan)
        for (const a of n.attrs) {
          if (a.value.type === 'action' && a.value.name.startsWith('form.') && (!fields || a.key !== 'on.press')) {
            bag.error('form-context', 'Use a form command on the press event of a control inside a form.', a.valueSpan)
          }
          if (n.tag !== 'field') continue
          if (a.key === 'name' && fields && (a.value.type === 'string' || a.value.type === 'ident')) declare(fields, a.value.value, a.valueSpan, bag)
          if (a.key === 'persist' && !fields) bag.error('form-context', 'Only a field inside a form can persist.', a.keySpan)
        }
        const current: Fields | undefined = n.tag === 'form' ? new Map() : fields
        visit(n.children, current)
        visit(n.content, current)
      }
    }
  }
  if (file.document) visit(file.document.children)
}

function dependsOnRow(a: AttrNode): boolean {
  if (a.value.type === 'ref') return a.value.sigil === '$'
  if (a.value.type !== 'expr') return false
  const expr = parseExpr(a.value.source)
  return !expr.ok || refsOf(expr.expr).some(r => r.sigil === '$')
}

/** Each render owns a fresh stack. Only a loop actually reached by expansion can declare an empty collection. */
export class FormExpansion {
  private readonly stack: Set<string>[] = []
  private readonly active = new WeakMap<ElementNode, Set<string>>()
  constructor(private readonly bag: DiagnosticBag) {}

  enter(el: ElementNode) {
    if (el.tag === 'form') this.stack.push(new Set())
  }

  leave(el: ElementNode) {
    if (el.tag === 'form') this.active.set(el, this.stack.pop()!)
  }

  empty(body: BlockChild[], read: (a: AttrNode) => Literal | null | undefined) {
    const active = this.stack.at(-1)
    if (!active) return
    for (const n of body) {
      if (n.kind !== 'element' || n.tag === 'form') continue
      if (n.tag === 'field') {
        const field = n.attrs.find(a => a.key === 'name')
        if (!field || dependsOnRow(field)) continue
        const raw = read(field)
        if (!raw || (raw.type !== 'string' && raw.type !== 'ident')) continue
        const parsed = fieldName(raw.value, field.valueSpan, this.bag)
        if (!parsed?.many) continue
        const disabled = n.attrs.find(a => a.key === 'disabled')
        const flag = disabled && !dependsOnRow(disabled) && read(disabled)
        if (flag && flag.type === 'boolean' && flag.value) continue
        active.add(parsed.name)
      }
      this.empty(n.children, read)
    }
  }

  finish(el: ElementNode, node: IRNode, origins: Origins) {
    if (node.tag !== 'form') return
    const { bag } = this
    const active = this.active.get(el) ?? new Set<string>()
    const fields: Fields = new Map([...active].map(name => [name, new Set(['many'])]))
    function inspect(n: IRNode) {
      if (n.tag === 'field' && typeof n.attrs?.name === 'string') {
        const source = origins.get(n)
        const at = source?.attrs.find(a => a.key === 'name')?.valueSpan ?? el.tagSpan
        const collection = declare(fields, n.attrs.name, at, bag)
        if (collection && !n.attrs.disabled) active.add(collection)
      }
      n.children?.forEach(inspect)
    }
    inspect(node)
    if (active.size && !node.attrs?.disabled) (node.attrs ??= {}).collections = [...active]
  }
}
