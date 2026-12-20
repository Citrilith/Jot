/**
 * Routes: `/`, `/cart`, `/products/:id`.
 *
 * A screens folder maps files to routes: `index.jot` → `/`,
 * `cart.jot` → `/cart`, `products/index.jot` → `/products`,
 * `products/[id].jot` → `/products/:id`.
 */

export type Segment = { kind: 'static'; value: string } | { kind: 'param'; name: string }

export interface Route {
  /** The route pattern, e.g. `/products/:id`. */
  pattern: string
  segments: Segment[]
}

export interface RouteMatch<T extends Route = Route> {
  route: T
  params: Record<string, string>
}

const NAME = /^[A-Za-z0-9_][A-Za-z0-9_.~-]*$/
const PARAM = /^[A-Za-z_]\w*$/

/** Parses a pattern such as `/products/:id`; throws on a malformed one. */
export function parsePattern(pattern: string): Segment[] {
  if (!pattern.startsWith('/')) throw new Error(`Route "${pattern}" must start with "/".`)
  if (pattern === '/') return []
  const parts = pattern.slice(1).split('/')
  const seen = new Set<string>()
  return parts.map((part) => {
    if (part.startsWith(':')) {
      const name = part.slice(1)
      if (!PARAM.test(name)) throw new Error(`Route "${pattern}": "${part}" is not a valid parameter.`)
      if (seen.has(name)) throw new Error(`Route "${pattern}" uses ":${name}" twice.`)
      seen.add(name)
      return { kind: 'param', name }
    }
    if (!NAME.test(part)) throw new Error(`Route "${pattern}": "${part}" is not a valid path segment.`)
    return { kind: 'static', value: part }
  })
}

/**
 * The route for a file in a screens folder, from its path relative to the
 * folder with `/` separators; `undefined` when the file is not a screen.
 */
export function routeForFile(relativePath: string): string | undefined {
  if (!relativePath.endsWith('.jot')) return undefined
  const parts = relativePath.slice(0, -4).split('/')
  if (parts.some((p) => p.startsWith('_') || p.startsWith('.') || p === '')) return undefined
  if (parts[parts.length - 1] === 'index') parts.pop()
  const segments = parts.map((p) => {
    const m = /^\[([A-Za-z_]\w*)\]$/.exec(p)
    return m ? `:${m[1]}` : p
  })
  const pattern = `/${segments.join('/')}`
  try {
    parsePattern(pattern)
  } catch {
    return undefined
  }
  return pattern
}

/** Sorts routes so that static segments win over parameters, left to right. */
export function sortRoutes<T extends Route>(routes: T[]): T[] {
  return [...routes].sort((a, b) => {
    const n = Math.max(a.segments.length, b.segments.length)
    for (let i = 0; i < n; i += 1) {
      const x = a.segments[i]
      const y = b.segments[i]
      if (!x || !y) return a.segments.length - b.segments.length
      if (x.kind !== y.kind) return x.kind === 'static' ? -1 : 1
    }
    return a.pattern.localeCompare(b.pattern)
  })
}

/** Matches a URL path (already without any base path) against sorted routes. */
export function matchRoute<T extends Route>(routes: readonly T[], pathname: string): RouteMatch<T> | undefined {
  let path = pathname
  if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1)
  const parts = path === '/' || path === '' ? [] : path.slice(1).split('/')
  let decoded: string[]
  try {
    decoded = parts.map((p) => decodeURIComponent(p))
  } catch {
    return undefined
  }
  for (const route of routes) {
    if (route.segments.length !== decoded.length) continue
    const params: Record<string, string> = {}
    let ok = true
    for (let i = 0; i < decoded.length && ok; i += 1) {
      const seg = route.segments[i] as Segment
      const value = decoded[i] as string
      if (seg.kind === 'static') ok = seg.value === value
      else if (value === '') ok = false
      else params[seg.name] = value
    }
    if (ok) return { route, params }
  }
  return undefined
}
