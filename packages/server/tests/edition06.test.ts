import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { createJotlServer } from '../src'

const fixture = (name: string) => readFileSync(new URL('../../../conformance/v06/' + name, import.meta.url), 'utf8')
const score = fixture('scoreboard.jot')
const request = (version: string, path = '/', extra?: RequestInit) => new Request('http://app.test' + path, {
  ...extra, headers: { 'JOTL-Accept': version, ...extra?.headers },
})

describe('Jot 0.6 template negotiation', () => {
  const server = createJotlServer({
    edition: '0.6', strict: true,
    screens: {
      '/': score,
      '/app': score.replace('@nav.back', '@back'),
      '/guests': fixture('guests.jot'),
    },
    interfaces: { '/app': { actions: { back: [] } } },
    load: { '/': () => ({ score: 0 }), '/app': () => ({ score: null }), '/guests': () => ({ editing: true, guests: [] }) },
    actions: { '/save': ({ screen }) => screen('/', { data: { score: 0 } }) },
  })

  it('selects a faithful version per request without changing the cached template', async () => {
    expect((await server.check()).flatMap(x => x.diagnostics)).toEqual([])
    const results = await Promise.all(['0.6', '0.5', '0.5, 0.6', '0.5'].map(v => server.handle(request(v))))
    for (const [i, res] of results.entries()) {
      const version = i % 2 ? '0.5' : '0.6'
      expect(res.headers.get('jotl-version')).toBe(version)
      expect(res.headers.get('vary')).toContain('JOTL-Accept')
      const body = await res.json()
      expect(body.jotl).toBe(version)
      expect(body.children[0].content).toEqual(['Score 0'])
      expect(body.children[1].on.press.action).toBe(i % 2 ? 'back' : 'nav.back')
    }
    expect(results[0]!.headers.get('etag')).not.toEqual(results[1]!.headers.get('etag'))
    const legacyTag = results[1]!.headers.get('etag')!
    const headers = { 'If-None-Match': legacyTag }
    expect((await server.handle(request('0.6', '/', { headers }))).status).toBe(200)
    expect((await server.handle(request('0.5', '/', { headers }))).status).toBe(304)
    expect((await server.handle(request('0.5', '/', { method: 'HEAD' }))).body).toBeNull()
  })

  it('keeps application names and collection presence or sends a clean 406', async () => {
    for (const path of ['/app', '/guests']) {
      const rejected = await server.handle(request('0.5', path))
      expect(rejected.status).toBe(406)
      expect(rejected.headers.get('vary')).toContain('JOTL-Accept')
      expect(await rejected.json()).toEqual({ error: 'unsupported-version', supported: ['0.6'] })
      expect((await server.handle(request('0.5', path, { method: 'HEAD' }))).body).toBeNull()
    }
    const app = await server.handle(request('0.6', '/app'))
    expect((await app.json()).children[1].on.press.action).toBe('back')
    const guests = await server.handle(request('0.6', '/guests'))
    expect((await guests.json()).children[0].attrs.collections).toEqual(['guests'])
  })

  it('does not run a loader when the version is unsupported, or expose production source errors', async () => {
    const load = vi.fn(() => ({ score: 'private' }))
    const wrong = createJotlServer({ edition: '0.6', screens: { '/': score }, load: { '/': load }, onError: vi.fn() })
    expect((await wrong.handle(request('7.0'))).status).toBe(406)
    expect(load).not.toHaveBeenCalled()
    const bad = await wrong.handle(request('0.5'))
    expect(bad.status).toBe(500)
    expect(await bad.json()).toEqual({ error: 'server-error' })
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('propagates the request into action screens and never returns 304 for a write', async () => {
    for (const version of ['0.5', '0.6']) {
      const page = await server.handle(request(version))
      const response = await server.handle(request(version, '/save', {
        method: 'POST', body: '{}', headers: { 'If-None-Match': page.headers.get('etag')! },
      }))
      expect(response.status).toBe(200)
      expect(response.headers.get('jotl-version')).toBe(version)
      expect((await response.json()).jotl).toBe(version)
    }
    expect((await server.screen('/app', { request: request('0.5') })).status).toBe(406)
  })

  it('keeps 0.5 the default source and IR for existing servers', async () => {
    const old = createJotlServer({ screens: { '/': '>> document:\n> text: hello <\n<<' } })
    expect((await old.handle(request('0.6'))).status).toBe(406)
    expect((await old.handle(request('0.5'))).headers.get('jotl-version')).toBe('0.5')
  })
})
