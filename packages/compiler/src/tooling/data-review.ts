/** Compare the JD source graph before projection. Do not project even for
 * acyclic documents. Equal values can occupy different reference targets. */
import { JotDataError, observeJotData, type JotDataOptions } from '../jotdata'
import { printable } from './review-output'

export type DataRevision = { source: string; options?: JotDataOptions }
type Location = { file: string; line: number }
type Site = Location & {
  kind: 'array' | 'object' | 'scalar' | 'reference'
  /** One-based ordinal inside a container, for locating inline edits only. */
  slot?: number
  selector?: 'position' | 'label' | 'field' | 'import'
  target?: Location
}
interface Item {
  id: number
  site: Site
  scalar?: unknown
  fields?: Map<string | number, Item>
  order?: number[]
  path?: string
  target?: Item
  parents: number[]
}
export interface DataChange {
  kind: 'added' | 'removed' | 'type' | 'value' | 'order' | 'retargeted' | 'selector' | 'affected'
  before?: Site
  after?: Site
}
export interface DataReview {
  version: 1
  profile: 'jd'
  status: 'compared' | 'invalid'
  diagnostics: (Location & { side: 'before' | 'after'; code: string })[]
  references: { before: number; after: number; matched: number; retargeted: number; affected: number }
  changes: DataChange[]
}

const site = ({file,line}: Location) => ({ file: file.split(/[/\\]/).pop()!, line })

/** Intern addresses a segment at a time so a long ancestor name need not be
 * copied to every descendant. Keys, labels, paths and values stay private. */
function index({source,options}: DataRevision, addresses: Map<string,number>) {
  const items = new Map<number, Item>()
  const roots = new Map<string, Item>()
  const nodes = new WeakMap<object, Item>()
  let references = 0
  function add(address: string, value: unknown, at: Location, parent?: Item, slot?: number) {
    if (!addresses.has(address)) addresses.set(address, addresses.size)
    const id = addresses.get(address)!
    const kind = Array.isArray(value) ? 'array' : value && typeof value === 'object' ? 'object' : 'scalar'
    const item: Item = {id, site:{...site(at),kind,slot}, parents:parent ? [parent.id] : []}
    if (kind === 'scalar') item.scalar = value
    else {
      nodes.set(value as object, item)
      if (kind === 'array') item.order = []
    }
    items.set(id,item)
    return item
  }

  observeJotData(source, options ?? {}, {
    root(value, at, entry) {
      roots.set(at.file, add(entry ? 'entry' : 'file:' + at.file, value, at))
    },
    slot(parent, key, value, at, label) {
      const owner = nodes.get(parent)!
      const field = label !== undefined ? 'label:' + label : typeof key === 'number' ? 'index:' + key : 'key:' + key
      const entries = owner.fields ??= new Map()
      const item = add(owner.id + ':' + field, value, at, owner, (owner.order?.length ?? entries.size) + 1)
      entries.set(key, item)
      if (label !== undefined) entries.set(label, item)
      owner.order?.push(item.id)
    },
    link(node, path, owner, labelled) {
      references++
      const item = nodes.get(node)!
      const direct = typeof owner === 'string' ? roots.get(owner)! : nodes.get(owner)!.fields!.get(path.at(-1)!)!
      // Resolve a chain to its final slot, even for identical or null scalars.
      const target = item.target = direct.target ?? direct
      item.path = JSON.stringify(path)
      item.site.kind = 'reference'
      item.site.selector = path.some(key => typeof key === 'number') ? 'position'
        : labelled ? 'label' : typeof owner === 'string' ? 'import' : 'field'
      item.site.target = site(target.site)
      direct.parents.push(item.id)
    },
  })
  return {items, references}
}

function difference(a?: Item, b?: Item): DataChange['kind'] | undefined {
  if (!a) return 'added'
  if (!b) return 'removed'
  if (a.site.kind !== b.site.kind) return 'type'
  if (a.target?.id !== b.target?.id) return 'retargeted'
  if (a.path !== b.path) return 'selector'
  if (!Object.is(a.scalar,b.scalar)) return 'value'
  if (a.order && b.order && a.order.length === b.order.length &&
      a.order.some((id,i) => b.order![i] !== id)) {
    const ids = new Set(a.order)
    if (b.order.every(id => ids.has(id))) return 'order'
  }
}

export function compareJotData(before: DataRevision, after: DataRevision): DataReview {
  const report: DataReview = { version:1, profile:'jd', status:'invalid', diagnostics:[],
    references:{before:0,after:0,matched:0,retargeted:0,affected:0}, changes:[] }
  const addresses = new Map<string,number>()
  function collect(side: 'before' | 'after', revision: DataRevision) {
    try {
      const {items,references} = index(revision,addresses)
      report.references[side] = references
      return items
    } catch (e) {
      if (!(e instanceof JotDataError)) throw e
      report.diagnostics.push({side,code:e.code,...site(e)})
    }
  }
  const left = collect('before',before)
  const right = collect('after',after)
  if (!left || !right) return report
  report.status = 'compared'
  const changes = new Map<number,DataChange['kind']>()
  const changed = new Set<number>()
  for (let id=0; id<addresses.size; id++) {
    const a = left.get(id), b = right.get(id)
    if (a?.target && b?.target) report.references.matched++
    const kind = difference(a,b)
    if (!kind) continue
    if (kind === 'retargeted') report.references.retargeted++
    changes.set(id,kind)
    changed.add(id)
  }
  // Visit each owner and alias once. Parents include both a containing
  // collection and reference consumers. Cycles remain finite.
  for (const id of changed) {
    for (const graph of [left,right]) for (const parent of graph.get(id)?.parents ?? []) changed.add(parent)
    if (!changes.has(id) && left.get(id)?.target && right.get(id)?.target) {
      changes.set(id,'affected')
      report.references.affected++
    }
  }
  for (const [id,kind] of changes) report.changes.push({kind,before:left.get(id)?.site,after:right.get(id)?.site})
  return report
}

const title: Record<DataChange['kind'],string> = {
  added:'Slot added', removed:'Slot removed', type:'Kind changed', value:'Value changed', order:'Array order changed',
  retargeted:'Reference retargeted', selector:'Reference path changed', affected:'Referenced data changed',
}
function where(s: Location) { return s.file + ':' + s.line }
function describe(s: Site) {
  const location = where(s) + (s.slot ? ' (slot ' + s.slot + ')' : '')
  return s.target ? location + ' by ' + s.selector + ' → ' + where(s.target) : location
}
export function formatDataReview(report: DataReview) {
  const {references:r,changes} = report
  const lines = ['JotData review  ·  JD 0.1']
  for (const d of report.diagnostics) lines.push(d.side + '  ' + where(d) + '  ' + d.code)
  if (report.status === 'invalid') lines.push('Fix the data errors and compare again.')
  else {
    lines.push('References  ·  ' + r.matched + ' matched · ' + r.retargeted + ' retargeted · ' + r.affected + ' affected by other changes')
    if (!changes.length) lines.push('No changes to data or reference paths.')
    const important = changes.filter(c => c.before?.target || c.after?.target)
    const other = changes.filter(c => !c.before?.target && !c.after?.target)
    for (const change of [...important, ...other].slice(0,20)) {
      lines.push('', title[change.kind])
      if (change.before) lines.push('  Before  ' + describe(change.before))
      if (change.after) lines.push('  After   ' + describe(change.after))
    }
    if (changes.length > 20) lines.push((changes.length - 20) + ' more changes. Use --json for every site.')
    lines.push('Named items follow their labels. Anonymous items are compared by position.')
  }
  return lines.map(printable).join('\n')
}
