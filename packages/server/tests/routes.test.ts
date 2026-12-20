import { describe, expect, it } from 'vitest'
import { matchRoute, parsePattern, routeForFile, sortRoutes } from '../src/routes'

describe('routeForFile', () => {
  it.each([
    ['index.jot', '/'],
    ['cart.jot', '/cart'],
    ['products/index.jot', '/products'],
    ['products/[id].jot', '/products/:id'],
    ['shops/[shop]/items/[item].jot', '/shops/:shop/items/:item'],
    ['order-history.jot', '/order-history'],
  ])('%s → %s', (file, route) => {
    expect(routeForFile(file)).toBe(route)
  })

  it.each(['_layout.jot', 'products/_card.jot', '_partials/x.jot', '.hidden.jot', 'notes.txt', 'a/[b c].jot', '[a]/[a].jot'])('%s is not a route', (file) => {
    expect(routeForFile(file)).toBeUndefined()
  })
})

describe('parsePattern', () => {
  it('rejects malformed patterns', () => {
    expect(() => parsePattern('cart')).toThrow(/start with/)
    expect(() => parsePattern('/a/:')).toThrow(/parameter/)
    expect(() => parsePattern('/a/:id/:id')).toThrow(/twice/)
    expect(() => parsePattern('/a b')).toThrow(/segment/)
  })
})

describe('matchRoute', () => {
  const routes = sortRoutes(['/', '/products', '/products/:id', '/products/new', '/:page'].map((pattern) => ({ pattern, segments: parsePattern(pattern) })))

  it('prefers static segments over parameters', () => {
    expect(routes.map((r) => r.pattern)).toEqual(['/', '/products', '/products/new', '/products/:id', '/:page'])
    expect(matchRoute(routes, '/products/new')?.route.pattern).toBe('/products/new')
    expect(matchRoute(routes, '/products')?.route.pattern).toBe('/products')
    expect(matchRoute(routes, '/about')).toMatchObject({ route: { pattern: '/:page' }, params: { page: 'about' } })
  })

  it('decodes parameters and ignores a trailing slash', () => {
    expect(matchRoute(routes, '/products/linen%20apron/')).toMatchObject({ route: { pattern: '/products/:id' }, params: { id: 'linen apron' } })
    expect(matchRoute(routes, '/')?.route.pattern).toBe('/')
  })

  it('does not match extra or empty segments, or bad encodings', () => {
    expect(matchRoute(routes, '/products/a/b')).toBeUndefined()
    expect(matchRoute(routes, '/products//')).toBeUndefined()
    expect(matchRoute(routes, '/products/%E0%A4%A')).toBeUndefined()
  })
})
