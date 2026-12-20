import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { createJotlServer, navigate, readPost, reload } from '../src/index'

const doc = (...lines: string[]) => ['>> document:', ...lines.map((l) => `  ${l}`), '<< document', ''].join('\n')

const screens = {
  '/': doc('> heading: &shop <', '~ for (&products as $p):', '  > button [on.press=@navigate($p.path)]: $p.name <', '~<'),
  '/products/:id': doc('> heading: &product.name <', '> button [on.press=@post("/cart/add", &product.id)]: Add <'),
  '/static': doc('> text: No data here. <'),
  '/broken': doc('> text: $nope <'),
}

const catalogue = [
  { id: 'tote', name: 'Canvas tote', path: '/products/tote' },
  { id: 'apron', name: 'Linen apron', path: '/products/apron' },
]

const get = (path: string, headers: Record<string, string> = {}) => new Request(`http://app.test${path}`, { headers })
const post = (path: string, body: unknown) =>
  new Request(`http://app.test${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) })

const make = (extra: Partial<Parameters<typeof createJotlServer>[0]> = {}) =>
  createJotlServer({
    screens,
    load: {
      '/': () => ({ shop: 'Lumen', products: catalogue }),
      '/products/:id': ({ params }) => {
        const product = catalogue.find((p) => p.id === params.id)
        return product ? { product } : new Response('no such product', { status: 404 })
      },
    },
    onError: () => {},
    ...extra,
  })

describe('GET a screen', () => {
  const server = make()

  it('renders IR with the protocol headers (D40)', async () => {
    const res = await server.handle(get('/', { 'jotl-accept': '0.5' }))
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/json; charset=utf-8')
    expect(res.headers.get('jotl-version')).toBe('0.5')
    expect(res.headers.get('etag')).toMatch(/^"j[0-9a-z]+-[0-9a-z]+"$/)
    expect(res.headers.get('cache-control')).toBe('no-cache')
    const ir = await res.json()
    expect(ir.jotl).toBe('0.5')
    expect(ir.children.map((c: { tag: string }) => c.tag)).toEqual(['heading', 'button', 'button'])
    expect(ir.children[1]).toMatchObject({ content: ['Canvas tote'], on: { press: { action: 'navigate', args: ['/products/tote'] } } })
  })

  it('passes route parameters to the loader', async () => {
    const ir = await (await server.handle(get('/products/apron'))).json()
    expect(ir.children[0].content).toEqual(['Linen apron'])
    expect(ir.children[1].on.press).toEqual({ action: 'post', args: ['/cart/add', 'apron'] })
  })

  it('sends a loader’s own Response as-is', async () => {
    const res = await server.handle(get('/products/nothing'))
    expect(res.status).toBe(404)
    expect(await res.text()).toBe('no such product')
  })

  it('renders a screen without a loader with empty data', async () => {
    const ir = await (await server.handle(get('/static'))).json()
    expect(ir.children[0].content).toEqual(['No data here.'])
  })

  it('answers 304 when the ETag matches, and a new ETag when the data changes', async () => {
    const first = await server.handle(get('/'))
    const etag = first.headers.get('etag') as string
    const again = await server.handle(get('/', { 'if-none-match': etag }))
    expect(again.status).toBe(304)
    expect(again.headers.get('etag')).toBe(etag)
    expect(await again.text()).toBe('')
    expect((await server.handle(get('/', { 'if-none-match': `W/${etag}, "other"` }))).status).toBe(304)

    catalogue.push({ id: 'throw', name: 'Wool throw', path: '/products/throw' })
    try {
      const changed = await server.handle(get('/', { 'if-none-match': etag }))
      expect(changed.status).toBe(200)
      expect(changed.headers.get('etag')).not.toBe(etag)
    } finally {
      catalogue.pop()
    }
  })

  it('negotiates the IR version (D40)', async () => {
    expect((await server.handle(get('/', { 'jotl-accept': '0.4, 0.5' }))).status).toBe(200)
    const res = await server.handle(get('/', { 'jotl-accept': '0.6' }))
    expect(res.status).toBe(406)
    expect(await res.json()).toEqual({ error: 'unsupported-version', supported: ['0.5'] })
  })

  it('answers HEAD without a body', async () => {
    const res = await server.handle(new Request('http://app.test/', { method: 'HEAD' }))
    expect(res.status).toBe(200)
    expect(res.headers.get('etag')).toBeTruthy()
    expect(res.body).toBeNull()
  })

  it('answers 404 for an unknown route', async () => {
    const res = await server.handle(get('/nowhere'))
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'not-found' })
  })

  it('answers 405 for other methods', async () => {
    expect((await server.handle(new Request('http://app.test/', { method: 'DELETE' }))).status).toBe(405)
  })
})

describe('errors', () => {
  it('in development: answers with the diagnostics and their file', async () => {
    const onError = vi.fn()
    const server = make({ dev: true, onError })
    const res = await server.handle(get('/broken'))
    expect(res.status).toBe(500)
    expect(await res.json()).toMatchObject({
      error: 'render-failed',
      route: '/broken',
      diagnostics: [{ code: 'unknown-variable', line: 2, file: '/broken', sourceLine: '  > text: $nope <' }],
    })
    expect(onError).toHaveBeenCalledOnce()
    expect(String(onError.mock.calls[0]?.[0])).toContain('unknown-variable')
  })

  it('in production: answers with a generic body and still reports the details', async () => {
    const onError = vi.fn()
    const server = make({ onError })
    const res = await server.handle(get('/broken'))
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'server-error' })
    expect(onError.mock.calls[0]?.[0]).toMatchObject({ name: 'JotlRenderError', diagnostics: [{ code: 'unknown-variable' }] })
  })

  it('reports data that does not fit the template', async () => {
    const server = make({ dev: true, load: { '/': () => ({ shop: 'Lumen', products: [{ name: 'No path' }] }) } })
    const body = await (await server.handle(get('/'))).json()
    expect(body.diagnostics).toMatchObject([{ code: 'unresolved-reference', message: '`$p.path` is not in the data.' }])
  })

  it('reports a loader that throws', async () => {
    const server = make({
      dev: true,
      load: {
        '/': () => {
          throw new Error('database down')
        },
      },
    })
    const res = await server.handle(get('/'))
    expect(res.status).toBe(500)
    const body = await res.json()
    expect(body).toMatchObject({ error: 'server-error', message: 'database down' })
    expect(body.stack).toContain('database down')
  })

  it('checks every template without data', async () => {
    const results = await make().check()
    expect(results.map((r) => [r.route, r.diagnostics.map((d) => d.code)])).toEqual([
      ['/', []],
      ['/broken', ['unknown-variable']],
      ['/static', []],
      ['/products/:id', []],
    ])
  })

  it('rejects malformed patterns at startup', () => {
    expect(() => createJotlServer({ screens: { 'cart': doc('> text: x <') } })).toThrow(/start with/)
    expect(() => createJotlServer({ screens, load: { '/a/:': () => ({}) } })).toThrow(/parameter/)
  })
})

describe('@post actions (D39)', () => {
  const cart: string[] = []
  const server = make({
    actions: {
      '/cart/add': ({ args }) => {
        cart.push(String(args[0]))
      },
      '/cart/clear': () => {
        cart.length = 0
        return navigate('/')
      },
      '/checkout': async ({ form }) => server.screen('/static', { data: { form } }),
      '/products/:id/review': ({ params, form }) => (form.stars ? reload() : new Response(`no stars for ${params.id}`, { status: 422 })),
    },
  })

  it('runs the handler and reloads when it returns nothing', async () => {
    const res = await server.handle(post('/cart/add', { args: ['tote'], form: {} }))
    expect(res.status).toBe(204)
    expect(cart).toEqual(['tote'])
  })

  it('answers with navigate or a screen', async () => {
    const nav = await server.handle(post('/cart/clear', { args: [] }))
    expect(nav.status).toBe(200)
    expect(await nav.json()).toEqual({ navigate: '/' })
    expect(cart).toEqual([])
    const screen = await server.handle(post('/checkout', { args: [], form: { email: 'a@b.test' } }))
    expect(screen.headers.get('jotl-version')).toBe('0.5')
    expect((await screen.json()).children[0].content).toEqual(['No data here.'])
  })

  it('passes params and form fields', async () => {
    expect((await server.handle(post('/products/tote/review', { form: { stars: 5 } }))).status).toBe(204)
    const res = await server.handle(post('/products/tote/review', {}))
    expect(res.status).toBe(422)
    expect(await res.text()).toBe('no stars for tote')
  })

  it('rejects bodies that are not actions', async () => {
    for (const body of ['not json', '[1]', { args: 'x' }, { form: [] }]) {
      expect((await server.handle(post('/cart/add', body))).status).toBe(400)
    }
  })

  it('answers 405 for a POST to a screen and 404 elsewhere', async () => {
    expect((await server.handle(post('/static', {}))).status).toBe(405)
    expect((await server.handle(post('/nowhere', {}))).status).toBe(404)
  })

  it('reads a body with readPost', async () => {
    expect(await readPost(post('/x', ''))).toEqual({ args: [], form: {} })
    expect(await readPost(post('/x', { args: [1, null], form: { a: 'b' } }))).toEqual({ args: [1, null], form: { a: 'b' } })
  })

  it('only navigates to paths on this server', () => {
    expect(() => navigate('https://evil.example')).toThrow(TypeError)
    expect(() => navigate('//evil.example')).toThrow(TypeError)
    expect(() => navigate('/ok')).not.toThrow()
  })
})

describe('options', () => {
  it('adds CORS headers and answers preflight', async () => {
    const server = make({ cors: true })
    const pre = await server.handle(new Request('http://app.test/', { method: 'OPTIONS' }))
    expect(pre.status).toBe(204)
    expect(pre.headers.get('access-control-allow-headers')).toContain('JOTL-Accept')
    const res = await server.handle(get('/'))
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
    expect(res.headers.get('access-control-expose-headers')).toBe('ETag, JOTL-Version, JOTL-Live')
    const one = make({ cors: 'https://shop.example' })
    expect((await one.handle(get('/static'))).headers.get('access-control-allow-origin')).toBe('https://shop.example')
  })

  it('serves under a base path', async () => {
    const server = make({ basePath: '/app/' })
    expect((await server.handle(get('/app'))).status).toBe(200)
    expect((await server.handle(get('/app/products/tote'))).status).toBe(200)
    expect((await server.handle(get('/products/tote'))).status).toBe(404)
    expect((await server.handle(get('/application'))).status).toBe(404)
  })

  it('uses the project config for a record of screens', async () => {
    const server = createJotlServer({
      screens: { '/': doc('> flex [dir=col dir^phablet=row]:', '  > text: x <', '<') },
      projectConfig: '>> config:\n  breakpoints {\n    phablet: 560px\n  }\n<<\n',
    })
    expect((await (await server.handle(get('/'))).json()).breakpoints).toEqual({ phablet: 560 })
  })
})

describe('a screens folder', () => {
  const root = mkdtempSync(join(tmpdir(), 'jotl-server-'))
  afterAll(() => rmSync(root, { recursive: true, force: true }))
  const write = (path: string, text: string, mtime?: number) => {
    const full = join(root, path)
    mkdirSync(join(full, '..'), { recursive: true })
    writeFileSync(full, text)
    if (mtime !== undefined) utimesSync(full, mtime, mtime)
  }
  write('jotl.config.jot', '>> config:\n  breakpoints {\n    phablet: 560px\n  }\n<<\n')
  write('screens/index.jot', doc('> text: Home <'), 1_000)
  write('screens/products/[id].jot', doc('> text: Product &id <'))
  write('screens/_card.jot', doc('> text: not a route <'))

  it('maps files to routes and finds the project config above the folder', async () => {
    const server = createJotlServer({ screens: join(root, 'screens'), load: { '/products/:id': ({ params }) => params } })
    expect(await server.routes()).toEqual(['/', '/products/:id'])
    const ir = await (await server.handle(get('/products/tote'))).json()
    expect(ir.children[0].content).toEqual(['Product tote'])
    expect(ir.breakpoints).toEqual({ phablet: 560 })
    expect((await server.handle(get('/_card'))).status).toBe(404)
  })

  it('in development, picks up edited and new files without a restart', async () => {
    const server = createJotlServer({ screens: join(root, 'screens'), dev: true })
    const before = await (await server.handle(get('/'))).json()
    expect(before.children[0].content).toEqual(['Home']);
    write('screens/index.jot', doc('> text: Home, edited <'), 2_000)
    write('screens/cart.jot', doc('> text: Cart <'))
    expect((await (await server.handle(get('/'))).json()).children[0].content).toEqual(['Home, edited'])
    expect((await server.handle(get('/cart'))).status).toBe(200)
  })

  it('in production, reads each file once', async () => {
    write('screens/index.jot', doc('> text: Version 1 <'), 3_000)
    const server = createJotlServer({ screens: join(root, 'screens') })
    expect((await (await server.handle(get('/'))).json()).children[0].content).toEqual(['Version 1'])
    write('screens/index.jot', doc('> text: Version 2 <'), 4_000)
    expect((await (await server.handle(get('/'))).json()).children[0].content).toEqual(['Version 1'])
  })

  it('refuses two files with the same route', async () => {
    write('dupes/a.jot', doc('> text: a <'))
    write('dupes/a/index.jot', doc('> text: a <'))
    const server = createJotlServer({ screens: join(root, 'dupes'), dev: true, onError: () => {} })
    const res = await server.handle(get('/a'))
    expect(res.status).toBe(500)
    expect((await res.json()).message).toMatch(/are the route \/a/)
  })
})
