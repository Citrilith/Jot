import type { BlockChild, ElementNode, InlineNode, JotFile } from '../v05/ast'
import type { DiagnosticBag } from '../v05/diagnostics'
import { SURFACES } from '../v06/vocab'

/** Only the host chrome changes. A slot is ordinary Jot in its author's scope.
 * Keep structural slots direct so their identity never depends on expansion. */
export function checkSlots(file: JotFile, bag: DiagnosticBag) {
  const allowed = (n: ElementNode, name: string) => {
    if (name === 'trigger') return SURFACES.includes(n.tag ?? '')
    if (name === 'previous' || name === 'next') return n.tag === 'carousel'
    if (name === 'separator') return n.tag === 'breadcrumbs'
    if (name === 'actions') return n.attrs.some(a => a.key === 'drag')
    return false
  }
  function visit(nodes: (BlockChild | InlineNode)[], parent?: ElementNode, label = false) {
    const slots = new Set<string>()
    for (const n of nodes) {
      if (n.kind === 'if' || n.kind === 'boundary') for (const b of n.branches) visit(b.children, undefined, label)
      else if (n.kind === 'for') visit(n.children, undefined, label)
      else if (n.kind === 'textline' || n.kind === 'item') visit(n.content, undefined, label)
      else if (n.kind === 'element') {
        const slot = n.tag === 'slot'
        const name = n.variants[0]?.name ?? ''
        if (slot) {
          if (!parent || !allowed(parent, name)) bag.error('invalid-slot', 'This control does not accept that slot here.', n.tagSpan)
          if (slots.has(name)) bag.error('invalid-slot', 'Only one slot with this name can be supplied.', n.tagSpan)
          if (n.attrs.some(a => a.key !== 'part')) bag.error('invalid-slot', 'Put attributes on the content inside the slot.', n.tagSpan)
          slots.add(name)
        }
        if (label && (n.attrs.some(a => a.ns === 'on' || a.key === 'drag') ||
          ![null,'text','strong','em','span','flex','icon','badge','image','code'].includes(n.tag))) {
          bag.error('invalid-slot', 'A trigger accepts noninteractive content only.', n.tagSpan)
        }
        visit(n.children, n, label || slot && name !== 'actions')
        visit(n.content, n, label)
      }
    }
  }
  visit(file.document?.children ?? [])
}
