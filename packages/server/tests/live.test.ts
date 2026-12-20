import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request as httpRequest } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { createJotlServer, toNodeHandler } from '../src/index'
import { LiveVersion } from '../src/live'

const doc = (...lines: string[]) => ['>> document:', ...lines.map((l) => `  ${l}`), '<< document', ''].join('\n')
const get = (path: string) => new Request(`http://app.test${path}`)
const screens = { '/': doc('> text: Home <'), '/products/:id': doc('> text: &id <') }

describe('LiveVersion', () => {
  it('answers at once when the client is behind, and waits otherwise', async () => {
    const live = new LiveVersion()
    expect(await live.wait('old', 10_000)).toBe(live.current)
    const before = live.current
    const waiting = live.wait(before, 10_000)
    live.bump()
    const after = await waiting
    expect(after).not.toBe(before)
    expect(after).toBe(live.current)
  })

  it('answers with the same version after the timeout or an abort', async () => {
    const live = new LiveVersion()
    expect(await live.wait(live.current, 20)).toBe(live.current)
    const aborter = new AbortController()
    const waiting = live.wait(live.current, 10_000, aborter.signal)
    aborter.abort()
    expect(await waiting).toBe(live.current)
  })
})

describe('live updates in development (D42)', () => {
  it('names the changes endpoint on every screen, with the base path', async () => {
    const server = createJotlServer({ screens, dev: true, basePath: '/jotl', load: { '/products/:id': ({ params }) => params } })
    const res = await server.handle(get('/jotl/products/tote'))
    expect(res.headers.get('jotl-live')).toMatch(/^\/jotl\/_jotl\/changes\?since=[\w.]+$/)
    const etag = res.headers.get('etag') ?? ''
    const again = await server.handle(new Request('http://app.test/jotl/products/tote', { headers: { 'if-none-match': etag } }))
    expect(again.status).toBe(304)
    expect(again.headers.get('jotl-live')).toBe(res.headers.get('jotl-live'))
    expect((await server.screen('/')).headers.get('jotl-live')).toBe(res.headers.get('jotl-live'))
  })

  it('long-polls: waits for notifyChange, or answers the same version after the timeout', async () => {
    const server = createJotlServer({ screens, dev: true, live: { timeout: 30 } })
    const changes = (await server.handle(get('/'))).headers.get('jotl-live') ?? ''
    const quiet = await (await server.handle(get(changes))).json()
    expect(changes).toBe(`/_jotl/changes?since=${encodeURIComponent(quiet.version)}`)
    expect(quiet.next).toBe(changes)

    const slow = createJotlServer({ screens, dev: true, live: { timeout: 10_000 } })
    const url = (await slow.handle(get('/'))).headers.get('jotl-live') ?? ''
    const waiting = slow.handle(get(url))
    slow.notifyChange()
    const body = await (await waiting).json()
    expect(`/_jotl/changes?since=${encodeURIComponent(body.version)}`).not.toBe(url)
    expect(body.next).toBe(`/_jotl/changes?since=${encodeURIComponent(body.version)}`)
    expect((await slow.handle(get('/'))).headers.get('jotl-live')).toBe(body.next)
  })

  it('puts JOTL-Live on errors and 404s too, so the fix shows up', async () => {
    const server = createJotlServer({ screens: { ...screens, '/broken': doc('> text: $nope <') }, dev: true, onError: () => {} })
    expect((await server.handle(get('/broken'))).headers.get('jotl-live')).toMatch(/^\/_jotl\/changes/)
    expect((await server.handle(get('/missing'))).headers.get('jotl-live')).toMatch(/^\/_jotl\/changes/)
  })

  it('lists the routes', async () => {
    const server = createJotlServer({ screens, dev: true })
    expect(await (await server.handle(get('/_jotl/routes'))).json()).toEqual({
      routes: [
        { pattern: '/', file: '/' },
        { pattern: '/products/:id', file: '/products/:id' },
      ],
    })
  })

  it('is off in production and with live: false', async () => {
    for (const server of [createJotlServer({ screens }), createJotlServer({ screens, dev: true, live: false })]) {
      expect((await server.handle(get('/'))).headers.get('jotl-live')).toBeNull()
      expect((await server.handle(get('/_jotl/changes?since=x'))).status).toBe(404)
    }
    expect((await createJotlServer({ screens }).handle(get('/_jotl/routes'))).status).toBe(404)
    // notifyChange is harmless without dev.
    createJotlServer({ screens }).notifyChange()
  })

  describe('a watched folder', () => {
    const root = mkdtempSync(join(tmpdir(), 'jotl-live-'))
    afterAll(() => rmSync(root, { recursive: true, force: true }))
    writeFileSync(join(root, 'index.jot'), doc('> text: One <'))

    it('answers a waiting poll when a file changes', async () => {
      const server = createJotlServer({ screens: root, dev: true, live: { timeout: 5_000 } })
      const url = (await server.handle(get('/'))).headers.get('jotl-live') ?? ''
      await new Promise((r) => setTimeout(r, 100)) // let the watcher start
      const waiting = server.handle(get(url))
      writeFileSync(join(root, 'index.jot'), doc('> text: Two <'))
      const started = Date.now()
      const body = await (await waiting).json()
      expect(Date.now() - started).toBeLessThan(2_000)
      expect(body.next).not.toBe(url)
      expect((await (await server.handle(get('/'))).json()).children[0].content).toEqual(['Two'])
      await server.close()
    })
  })
})

describe('toNodeHandler', () => {
  it('aborts the request when the client goes away', async () => {
    let aborted: () => void = () => {}
    const sawAbort = new Promise<void>((resolve) => {
      aborted = resolve
    })
    const handler = toNodeHandler(async (request) => {
      await new Promise<void>((resolve) => request.signal.addEventListener('abort', () => resolve()))
      aborted()
      return new Response('late')
    })
    const server = createServer((req, res) => void handler(req, res)).listen(0, '127.0.0.1')
    await new Promise((r) => server.once('listening', r))
    const { port } = server.address() as AddressInfo
    const req = httpRequest({ host: '127.0.0.1', port, path: '/' })
    req.on('error', () => {})
    req.end()
    setTimeout(() => req.destroy(), 50)
    await sawAbort
    server.close()
  })
})
