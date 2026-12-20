/**
 * The JOTL wire protocol (spec/PROTOCOL.md, D39–D40): response helpers for
 * screens and `@post` actions.
 */
import { IR_VERSION } from 'jotlang/v05'
import { type IRVersion, IR_VERSION as PREVIEW } from 'jotlang/v06'

export const JSON_TYPE = 'application/json; charset=utf-8'

/** Legacy servers can produce only IR 0.5. Enabling the new source edition is explicit. */
export const SUPPORTED_VERSIONS: readonly IRVersion[] = [IR_VERSION]
export function supportedVersions(edition: '0.5' | '0.6'): readonly IRVersion[] {
  return edition === '0.6' ? [PREVIEW, IR_VERSION] : SUPPORTED_VERSIONS
}

export function negotiate(request: Request, supported: readonly IRVersion[]): IRVersion | undefined {
  const accepted = acceptedVersions(request)
  return supported.find(v => !accepted || accepted.includes(v))
}

export function unacceptable(request: Request, supported: readonly IRVersion[]): Response {
  const body = request.method === 'HEAD' ? null : JSON.stringify({ error: 'unsupported-version', supported })
  return new Response(body, {
    status: 406, headers: { 'content-type': JSON_TYPE, vary: 'JOTL-Accept', 'cache-control': 'no-store' },
  })
}

/** A path on the app's server: starts with `/`, not `//` (D38). */
export function isLocalPath(path: string): boolean {
  return path.startsWith('/') && !path.startsWith('//') && !path.startsWith('/\\') && !/[\u0000-\u001f]/.test(path)
}

/**
 * Tells the app to open another screen in answer to `@post` (D39):
 * `{"navigate": "/orders/42"}`.
 */
export function navigate(path: string): Response {
  if (!isLocalPath(path)) throw new TypeError(`navigate("${path}"): the path must start with "/" (a screen on this server).`)
  return new Response(JSON.stringify({ navigate: path }), { status: 200, headers: { 'content-type': JSON_TYPE } })
}

/** Tells the app to fetch the current screen again in answer to `@post` (D39): `204 No Content`. */
export function reload(): Response {
  return new Response(null, { status: 204 })
}

/** The body of a `@post` action (D39). */
export interface PostBody {
  /** The action's arguments after the path: `@post("/cart/add", $p.id)` → `["tote"]`. */
  args: unknown[]
  /** Field values by `name` when the action is a form's `on.submit`; otherwise `{}`. */
  form: Record<string, unknown>
}

/** Thrown by `readPost` for a body that is not a JOTL action; answered with 400. */
export class BadRequestError extends Error {
  readonly status = 400
}

/** Reads and checks a `@post` body: `{"args": [...], "form": {...}}`. */
export async function readPost(request: Request): Promise<PostBody> {
  let body: unknown
  try {
    const text = await request.text()
    body = text.trim() === '' ? {} : JSON.parse(text)
  } catch {
    throw new BadRequestError('The body is not JSON.')
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new BadRequestError('The body must be a JSON object.')
  const { args = [], form = {} } = body as { args?: unknown; form?: unknown }
  if (!Array.isArray(args)) throw new BadRequestError('"args" must be a list.')
  if (typeof form !== 'object' || form === null || Array.isArray(form)) throw new BadRequestError('"form" must be an object.')
  return { args, form: form as Record<string, unknown> }
}

/** Parses `JOTL-Accept: 0.5, 0.6`; `undefined` when the header is absent. */
export function acceptedVersions(request: Request): string[] | undefined {
  const header = request.headers.get('jotl-accept')
  if (header === null) return undefined
  return header
    .split(',')
    .map((v) => v.trim())
    .filter((v) => v !== '')
}

/** A short, stable hash of a response body for its ETag (cyrb53). */
export function etagFor(body: string): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < body.length; i += 1) {
    const ch = body.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  const hash = (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
  return `"j${hash}-${body.length.toString(36)}"`
}

/** Whether `If-None-Match` names this ETag (weak comparison, `*` matches). */
export function notModified(request: Request, etag: string): boolean {
  const header = request.headers.get('if-none-match')
  if (header === null) return false
  if (header.trim() === '*') return true
  return header.split(',').some((t) => t.trim().replace(/^W\//, '') === etag)
}

export function json(body: unknown, status: number, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': JSON_TYPE, ...headers } })
}
