/**
 * Runs a Fetch-style handler (`(request: Request) => Response`) on `node:http`
 * or as Express middleware:
 *
 *     http.createServer(toNodeHandler(jotl.handle)).listen(3000)
 *     app.use('/app', toNodeHandler(jotl.handle))
 */
import type { IncomingMessage, ServerResponse } from 'node:http'

export type FetchHandler = (request: Request) => Response | Promise<Response>

export interface NodeHandlerOptions {
  /** Largest request body accepted, in bytes (default 1 MB); larger bodies get 413. */
  maxBodyBytes?: number
}

export function toNodeHandler(handler: FetchHandler, options: NodeHandlerOptions = {}): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const max = options.maxBodyBytes ?? 1024 * 1024
  return async (req, res) => {
    // Aborts the request when the client goes away, e.g. during a long live poll.
    const aborter = new AbortController()
    res.on('close', () => {
      if (!res.writableFinished) aborter.abort()
    })
    let request: Request
    try {
      request = await toRequest(req, max, aborter.signal)
    } catch (error) {
      const status = error instanceof TooLarge ? 413 : 400
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: status === 413 ? 'too-large' : 'bad-request' }))
      return
    }
    let response: Response
    try {
      response = await handler(request)
    } catch (error) {
      console.error(error)
      res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: 'server-error' }))
      return
    }
    await send(response, req, res)
  }
}

class TooLarge extends Error {}

async function toRequest(req: IncomingMessage, max: number, signal: AbortSignal): Promise<Request> {
  const encrypted = (req.socket as { encrypted?: boolean }).encrypted === true
  const url = new URL(req.url ?? '/', `${encrypted ? 'https' : 'http'}://${req.headers.host ?? 'localhost'}`)
  const headers = new Headers()
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue
    if (Array.isArray(value)) for (const v of value) headers.append(key, v)
    else headers.set(key, value)
  }
  const method = req.method ?? 'GET'
  if (method === 'GET' || method === 'HEAD') return new Request(url, { method, headers, signal })
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer)
    size += buf.length
    if (size > max) throw new TooLarge()
    chunks.push(buf)
  }
  return new Request(url, { method, headers, body: Buffer.concat(chunks), signal })
}

async function send(response: Response, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const headers: Record<string, string | string[]> = {}
  response.headers.forEach((value, key) => {
    if (key !== 'set-cookie') headers[key] = value
  })
  const cookies = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : []
  if (cookies.length > 0) headers['set-cookie'] = cookies
  if (res.destroyed) return // the client left while the handler ran
  res.writeHead(response.status, headers)
  if (req.method === 'HEAD' || response.body === null) {
    res.end()
    return
  }
  res.end(Buffer.from(await response.arrayBuffer()))
}
