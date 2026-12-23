import type { IRNode, IRValue } from '../v05/ir'

/** A layout hint only. Never evaluate an expression to choose a loading shape. */
type Expansion = { children: IRNode[]; repeat?: boolean }
export const skeletonHints: ReadonlySet<string> = new Set(['title','line','caption','avatar','media','square','control','field'])
const layout = new Set(['gap','gap-col','gap-row','pad','dir','wrap','align','justify','grow','cols','rows','radius'])

function fixed(value: IRValue): boolean {
  if (value === null || typeof value !== 'object') return true
  if (Array.isArray(value)) return value.every(fixed)
  return !('ref' in value || 'expr' in value || 'action' in value) && Object.values(value).every(fixed)
}

function geometry(node: IRNode, out: IRNode) {
  const attrs = Object.entries(node.attrs ?? {}).filter(([name, v]) => layout.has(name) && fixed(v))
  const responsive = Object.entries(node.responsive ?? {}).filter(([name, list]) =>
    layout.has(name) && list.every(item => fixed(item.value)))
  if (attrs.length) out.attrs = Object.fromEntries(attrs)
  if (responsive.length) out.responsive = Object.fromEntries(responsive)
  return out
}

function shape(kind: string, ratio?: number): IRNode {
  const data: IRNode['data'] = { skeleton: kind }
  if (kind === 'media' && ratio && Number.isFinite(ratio) && ratio > 0) data.ratio = ratio
  return { tag: 'flex', aria: { hidden: true }, data }
}

function leaf(node: IRNode): IRNode {
  switch (node.tag) {
    case 'heading': return shape('title')
    case 'field': return shape('field')
    case 'button': case 'link': case 'pagination': return shape('control')
    case 'icon': case 'avatar': return shape('avatar')
    case 'image': case 'carousel': {
      const { ratio, width, height } = node.attrs ?? {}
      return shape('media', typeof ratio === 'number' ? ratio :
        typeof width === 'number' && typeof height === 'number' ? width / height : undefined)
    }
    default: return shape(node.variant === 'caption' ? 'caption' : 'line')
  }
}

/** Generate a finite, inert layout from checked nodes. No text, URLs, keys,
 * handlers, part names, user data or deferred reads are copied. A loop is a
 * visual estimate. Unknown conditions and opaque components get one line. */
export function skeleton(nodes: IRNode[], expand: (n: IRNode) => Expansion | undefined): IRNode {
  let budget = 48
  function project(nodes: IRNode[], depth: number, repeated = false): IRNode[] {
    const out: IRNode[] = []
    for (const n of nodes) {
      if (budget <= 0) break
      budget--
      if (depth >= 8) {
        out.push(shape('line'))
        continue
      }
      const hint = n.data?.skeleton
      if (typeof hint === 'string' && skeletonHints.has(hint)) {
        out.push(shape(hint))
        continue
      }
      const expansion = expand(n)
      if (expansion) {
        const count = expansion.repeat && !repeated ? 3 : 1
        for (let i = 0; i < count && budget > 0; i++) {
          out.push(...project(expansion.children, depth + 1, repeated || !!expansion.repeat))
        }
      } else if (n.children?.length && ['flex','grid','card','section','form','article','main','list','header','footer','aside','nav'].includes(n.tag)) {
        const tag = ['grid','card','flex'].includes(n.tag) ? n.tag : 'flex'
        const children = project(n.children, depth + 1, repeated)
        if (children.length) out.push(geometry(n, {tag, children}))
      } else {
        out.push(leaf(n))
      }
    }
    return out
  }

  const children = project(nodes, 0)
  return { tag: 'flex', data:{ skeleton: 'group' }, children: [
    { tag:'text', aria:{live:'polite',atomic:true}, content:['Loading…'] },
    { tag:'flex', aria:{hidden:true, busy:true}, children: children.length ? children : [shape('line')] },
  ] }
}
