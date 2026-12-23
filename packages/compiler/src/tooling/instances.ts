import { pairByIdentity } from './matching'
import type { IRAction, IRNode } from '../v05/ir'
import type { Span } from '../v05/diagnostics'
import { validKey } from '../v06/identity'
import type { BehaviorSnapshot } from './behavior'

export interface RenderedSite {
  tag: string
  event: string
  /** One-based positions among keyed siblings, outermost first. Display only. */
  rows: number[]
  keyTypes: ('String' | 'Int')[]
  location?: Span
}

export type RenderedEdit = 'added' | 'removed' | 'action' | 'arguments' | 'label' | 'accessible-name' | 'disabled'
export interface RenderedComparison {
  matched: number
  /** Count a row once, even when a card and its child both change destination. */
  retargetedRows: number
  changes: { kinds: RenderedEdit[]; before?: RenderedSite; after?: RenderedSite }[]
  unmatched: { side: 'before' | 'after'; reason: 'ambiguous' | 'unidentified'; site: RenderedSite }[]
}

type View = { children: IRNode[] }
type Owner = [string, string | number]
interface Instance {
  site: RenderedSite
  identity?: string
  row?: string
  action: string
  args: string
  label: string
  aria: string
  disabled: boolean
}

// Records are unordered. Preserve array order and primitive types. Keep the
// actual keys, arguments and rendered text private even in machine reports.
function canonical(value: unknown): string {
  return JSON.stringify(value, (_, item) => {
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      return Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]))
    }
    return item
  })
}

function inline(n: IRNode) {
  return (n.content ?? []).filter((item): item is IRNode => typeof item === 'object' && item !== null && 'tag' in item)
}

function text(n: IRNode): string {
  const content = (n.content ?? []).map(item => typeof item === 'string' ? item
    : item && 'tag' in item && !item.on ? text(item) : '').join('')
  return [content, ...(n.children ?? []).filter(c => !c.on).map(text)].filter(Boolean).join(' ')
}

/** Authored references in a document or keyed row. Do not traverse
 * aria-labelledby recursively or infer a platform accessibility tree. */
function names(nodes: IRNode[], ids = new Map<string, IRNode>()) {
  for (const node of nodes) {
    if (node.attrs?.key !== undefined) continue
    const id = node.attrs?.id
    if (typeof id === 'string') ids.set(id, node)
    if (node.children) names(node.children, ids)
    if (node.content) names(inline(node), ids)
  }
  return ids
}

function accessible(node: IRNode, ids: Map<string, IRNode>) {
  const by = node.aria?.labelledby
  const labels = typeof by === 'string' && by.trim().split(/\s+/).map(id => {
    const label = ids.get(id)
    return label && [label.attrs?.label, text(label)]
  })
  return canonical([node.aria?.label, by, labels])
}

function anchor(node: IRNode): Owner | undefined {
  const id = node.attrs?.id
  if (typeof id === 'string' && id) return ['id', id]
  const test = node.data?.testid
  if (typeof test === 'string' && test) return ['test', test]
  const part = node.attrs?.part
  if (typeof part === 'string' && part) return ['part', part]
}

function capture(view: View, locations?: WeakMap<IRAction, Span>): Instance[] {
  if (!Array.isArray(view?.children)) throw new Error('Provide the view of a checked model response.')
  const instances: Instance[] = []
  interface Context {
    path: Owner[]
    row?: string
    rows: number[]
    keyTypes: RenderedSite['keyTypes']
    disabled: boolean
    ids: Map<string, IRNode>
  }
  function siblings(nodes: IRNode[], parent: Context) {
    let position = 0
    for (const node of nodes) {
      const {key, disabled, label} = node.attrs ?? {}
      const ctx: Context = { ...parent, disabled: parent.disabled || disabled === true }
      if (key !== undefined) {
        if (!validKey(key)) {
          throw new Error('Expected a checked view with stable string or integer row keys.')
        }
        ctx.path = [...ctx.path, ['key', key]]
        ctx.ids = names([...(node.children ?? []), ...inline(node)])
        if (typeof node.attrs?.id === 'string') ctx.ids.set(node.attrs.id, node)
        ctx.row = JSON.stringify(ctx.path)
        ctx.rows = [...ctx.rows, ++position]
        ctx.keyTypes = [...ctx.keyTypes, typeof key === 'number' ? 'Int' : 'String']
      }
      const local = anchor(node)
      if (local) ctx.path = [...ctx.path, local]
      for (const [event, action] of Object.entries(node.on ?? {})) {
        const site: RenderedSite = { tag: node.tag, event, rows: ctx.rows, keyTypes: ctx.keyTypes,
          location: locations?.get(action) }
        const identity = local || ctx.row ? JSON.stringify([ctx.path, node.tag, event]) : undefined
        instances.push({
          site, identity, row: ctx.row, disabled: ctx.disabled,
          action: action.action, args: canonical(action.args ?? []),
          aria: accessible(node, ctx.ids),
          label: canonical([label, text(node)]),
        })
      }
      if (node.children) siblings(node.children, ctx)
      if (node.content) siblings(inline(node), ctx)
    }
  }
  siblings(view.children, { path: [], rows: [], keyTypes: [], disabled: false, ids: names(view.children) })
  return instances
}

function compare(before: Instance[], after: Instance[]): RenderedComparison {
  const report: RenderedComparison = { matched: 0, retargetedRows: 0, changes: [], unmatched: [] }
  const rows = new Set<string>()
  const { pairs, unmatched } = pairByIdentity(before, after, entry => entry.identity)
  report.unmatched = unmatched.map(({side, item, reason}) => ({side, site: item.site, reason}))
  for (const {before: a, after: b} of pairs) {
    if (!a || !b) {
      report.changes.push({kinds: [a ? 'removed' : 'added'], before: a?.site, after: b?.site})
      continue
    }
    report.matched++
    const kinds: RenderedEdit[] = []
    if (a.action !== b.action) kinds.push('action')
    if (a.args !== b.args) kinds.push('arguments')
    if (a.row && kinds.length) rows.add(a.row)
    if (a.label !== b.label) kinds.push('label')
    if (a.aria !== b.aria) kinds.push('accessible-name')
    if (a.disabled !== b.disabled) kinds.push('disabled')
    if (kinds.length) report.changes.push({kinds, before: a.site, after: b.site})
  }
  report.retargetedRows = rows.size
  return report
}

/** Compare the view fields of two checked model responses or rendered Jot documents.
 * Revision-scoped event handles and list positions never participate in matching. */
export function compareRendered(before: View, after: View): RenderedComparison {
  return compare(capture(before), capture(after))
}

const samples = new WeakMap<BehaviorSnapshot, Instance[]>()

export function captureSample(snapshot: BehaviorSnapshot, view: View, locations: WeakMap<IRAction, Span>) {
  samples.set(snapshot, capture(view, locations))
}

export function compareSamples(before: BehaviorSnapshot, after: BehaviorSnapshot) {
  const a = samples.get(before), b = samples.get(after)
  if (a && b) return compare(a, b)
  if (a || b) throw new Error('Provide a sample for both screens to compare rendered controls.')
}
