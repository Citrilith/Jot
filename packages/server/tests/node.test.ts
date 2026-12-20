import { type Server, createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createJotlServer, toNodeHandler } from '../src/index'

describe('toNodeHandler', () => {
  let server: Server
  let base: string
  const added: unknown[] = []

  beforeAll(async () => {
    const jotl = createJotlServer({
      screens: { '/': '>> document:\n  > text: Hello &name <\n<< document\n' },
      load: { '/': ({ url }) => ({ name: url.searchParams.get('name') ?? 'there' }) },
      actions: {
        '/cart/add': ({ args }) => {
          added.push(...args)
        },
      },
    })
    const app = async (request: Request): Promise<Response> => {
      if (new URL(request.url).pathname === '/cookie') return new Response('ok', { headers: [['set-cookie', 'a=1'], ['set-cookie', 'b=2']] })
      return jotl.handle(request)
    }
    server = createServer(toNodeHandler(app, { maxBodyBytes: 100 }))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))

  it('serves a screen with its headers', async () => {
    const res = await fetch(`${base}/?name=Ada`, { headers: { 'jotl-accept': '0.5' } })
    expect(res.status).toBe(200)
    expect(res.headers.get('jotl-version')).toBe('0.5')
    expect((await res.json()).children[0].content).toEqual(['Hello Ada'])
    const etag = res.headers.get('etag') as string
    expect((await fetch(`${base}/?name=Ada`, { headers: { 'if-none-match': etag } })).status).toBe(304)
  })

  it('passes a POST body through', async () => {
    const res = await fetch(`${base}/cart/add`, { method: 'POST', body: JSON.stringify({ args: ['tote'] }) })
    expect(res.status).toBe(204)
    expect(added).toEqual(['tote'])
  })

  it('refuses a body over the limit', async () => {
    const res = await fetch(`${base}/cart/add`, { method: 'POST', body: JSON.stringify({ args: ['x'.repeat(200)] }) })
    expect(res.status).toBe(413)
  })

  it('keeps every Set-Cookie header', async () => {
    const res = await fetch(`${base}/cookie`)
    expect(res.headers.getSetCookie()).toEqual(['a=1', 'b=2'])
  })

  it('answers HEAD without a body', async () => {
    const res = await fetch(`${base}/`, { method: 'HEAD' })
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('')
  })
})
