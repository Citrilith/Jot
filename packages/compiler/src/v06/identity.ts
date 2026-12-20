import type { BlockChild, ElementNode, ForNode } from '../v05/ast'
import type { DiagnosticBag, Span } from '../v05/diagnostics'
import type { IRNode } from '../v05/ir'

export type Key = string | number

export function validKey(value: unknown): value is Key {
  return typeof value === 'string' ? value.length > 0 : Number.isSafeInteger(value)
}

/** Attach the model's own id to the emitted row. An explicit null has already produced an error. */
export function identify(loop: ForNode, model: unknown, row: BlockChild[], diags: DiagnosticBag): void {
  const roots = row.filter(node => node.kind !== 'blank')
  if (!roots.length) return
  const id = model !== null && typeof model === 'object' && Object.hasOwn(model, 'id')
    ? (model as Record<string, unknown>).id : undefined

  for (const root of roots) {
    if (root.kind === 'element' && root.attrs.some(a => a.key === 'key')) continue
    if (!validKey(id) || roots.length !== 1) {
      diags.error('missing-key', `A repeated row needs a stable key for \`$${loop.item}\`.`, root.span,
        roots.length > 1 ? 'Group the row in one container or give each root its own key.' : 'Supply an Int or nonempty String id or set `key` on the row.')
      continue
    }
    if (root.kind === 'item') {
      root.rowKey = id
      continue
    }
    if (root.kind !== 'element') {
      diags.error('missing-key', 'A repeated row needs an element or list item.', root.span, 'Wrap text in a `text` element to give it a stable identity.')
      continue
    }
    root.attrs.push({
      key: 'key', name: 'key', span: loop.span, keySpan: loop.span, valueSpan: loop.span,
      value: typeof id === 'string' ? { type: 'string', value: id } : { type: 'number', value: id, raw: String(id) },
    })
  }
}

export type Origins = WeakMap<IRNode, ElementNode>

/** Validate a complete tree before returning it. Branches that were not taken occupy no ids. */
export function checkIdentity(nodes: IRNode[], origins: Origins, fallback: Span, diags: DiagnosticBag, ids = new Set<string>()): void {
  const keys = new Set<Key>()
  let keyType: string | undefined
  for (const node of nodes) {
    const source = origins.get(node)
    const at = (name: string) => source?.attrs.find(a => a.key === name)?.valueSpan ?? source?.tagSpan ?? fallback
    const key = node.attrs?.key
    if (key !== undefined) {
      if (!validKey(key)) diags.error('invalid-key', 'A key must be an Int or nonempty String.', at('key'))
      else {
        if (keys.has(key)) diags.error('duplicate-key', `Key ${JSON.stringify(key)} is already in use among these siblings.`, at('key'))
        keyType ??= typeof key
        if (typeof key !== keyType) diags.error('mixed-keys', 'Use one key type throughout this list.', at('key'))
        keys.add(key)
      }
    }
    const scope = key === undefined ? ids : new Set<string>()
    const id = node.attrs?.id
    if (typeof id === 'string') {
      if (!id.trim()) diags.error('invalid-id', 'Element ids cannot be blank.', at('id'))
      if (scope.has(id)) diags.error('duplicate-id', `The id \`${id}\` is already in use in this scope.`, at('id'))
      scope.add(id)
    }
    if (node.children) checkIdentity(node.children, origins, fallback, diags, scope)
    const inline = node.content?.filter((n): n is IRNode => typeof n === 'object' && 'tag' in n)
    if (inline?.length) checkIdentity(inline, origins, fallback, diags, scope)
  }
}
