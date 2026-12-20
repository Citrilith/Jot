/**
 * `createJotlServer`: renders `.jot` screens with per-request data into JOTL IR
 * and answers `@post` actions (spec/PROTOCOL.md, D37–D40).
 *
 * `handle(request)` takes a Web `Request` and returns a `Response`, so it runs
 * as-is in Bun, Deno, Hono and other Fetch-style servers;
 * `toNodeHandler` adapts it for `node:http` and Express.
 */
import { type Diagnostic, type JotlTemplate, compileTemplate, formatDiagnostic } from 'jotlang/v05'
import { type JotTemplate, type TemplateOptions, type IRVersion, compileTemplate as compile06 } from 'jotlang/v06'
import {
  BadRequestError,
  JSON_TYPE,
  supportedVersions,
  acceptedVersions,
  negotiate,
  unacceptable,
  etagFor,
  json,
  navigate,
  notModified,
  readPost,
  reload,
} from './protocol'
import { LiveVersion } from './live'
import { type Route, matchRoute, parsePattern, sortRoutes } from './routes'
import { type ProjectConfig, type ScreenRoute, type ScreenSet, folderScreens, recordScreens } from './screens'

export interface LoaderContext {
  request: Request
  url: URL
  /** Route parameters: `/products/:id` → `{ id: "tote" }`. */
  params: Record<string, string>
  /** The matched route pattern. */
  route: string
}

/**
 * Returns the data a screen is rendered with. It may return a `Response`
 * instead (a redirect, a 404, …), which is sent as-is.
 */
export type Loader = (context: LoaderContext) => unknown | Promise<unknown>

export interface ActionContext extends LoaderContext {
  /** Render for the same client, retaining its accepted wire versions. */
  screen(path: string, options?: Omit<ScreenOptions, 'request'>): Promise<Response>
  /** The arguments after the path: `@post("/cart/add", $p.id)` → `["tote"]`. */
  args: unknown[]
  /** Field values by `name` when posted by a form's `on.submit`. */
  form: Record<string, unknown>
}

/**
 * Handles a `@post`. Return `navigate(path)`, `reload()`, `server.screen(path)`
 * or any `Response`; returning nothing reloads the current screen (D39).
 */
export type ActionHandler = (context: ActionContext) => Response | void | Promise<Response | void>

export interface JotlServerOptions {
  /** The trusted server sets a source edition. The remote profile is always template. */
  edition?: '0.5' | '0.6'
  strict?: boolean
  /** Optional input schemas, external event signatures and declaration-only modules by route. */
  interfaces?: Record<string, Pick<TemplateOptions, 'props' | 'actions' | 'modules'>>
  /** A folder of `.jot` files (file routes), or `{ "/products/:id": source }`. */
  screens: string | Record<string, string>
  /** Data loaders by route pattern. A screen without one is rendered with `{}`. */
  load?: Record<string, Loader>
  /** `@post` handlers by route pattern, e.g. `{ "/cart/add": handler }`. */
  actions?: Record<string, ActionHandler>
  /** `jotl.config.jot` contents when `screens` is a record. A folder uses the nearest file. */
  projectConfig?: string
  /** A prefix the app's base URL includes, e.g. `/app`; requests outside it are 404. */
  basePath?: string
  /**
   * Development mode: errors are answered with their diagnostics, a screens
   * folder is re-read when files change, and apps are told about changes
   * (`live`). Off by default, so production responses never reveal templates
   * or data.
   */
  dev?: boolean
  /**
   * Live updates in development (D42): IR responses carry `JOTL-Live`, and
   * apps long-poll `<base>/_jotl/changes` to reload as soon as a screen
   * changes. On by default with `dev`; `timeout` is how long a poll waits
   * (default 25 s). Ignored without `dev`.
   */
  live?: boolean | { timeout?: number }
  /** Adds CORS headers: `true` allows any origin; a string allows that origin. For web clients. */
  cors?: boolean | string
  /** Called for every failed render, loader or action. Defaults to `console.error`. */
  onError?: (error: unknown, request: Request) => void
}

export interface ScreenOptions {
  /** Render with this data instead of running the route's loader. */
  data?: unknown
  /** The request to give the loader (and to compare ETags against). */
  request?: Request
  status?: number
}

export interface JotlServer {
  /** Answers a request: `GET` a screen, `POST` an action, or `OPTIONS` for CORS. */
  handle(request: Request): Promise<Response>
  /** A response holding the IR of the screen at `path`, e.g. as the answer to `@post`. */
  screen(path: string, options?: ScreenOptions): Promise<Response>
  /** `{"navigate": path}`: the app opens that screen (D39). */
  navigate(path: string): Response
  /** `204`: the app fetches the current screen again (D39). */
  reload(): Response
  /** Every screen's route, in matching order. */
  routes(): Promise<string[]>
  /** Checks every template without data (RULEBOOK §17.7). */
  check(): Promise<{ route: string; file: string; diagnostics: ServerDiagnostic[] }[]>
  /**
   * Tells live apps that something changed, so they reload their screens:
   * call it after data changes, for example. Screen files are watched already.
   * Does nothing without `dev`.
   */
  notifyChange(): void
  /** Stops watching files and answers any waiting live poll. */
  close(): Promise<void>
}

/** A diagnostic with the text of its line, as development error bodies carry it (D43). */
export interface ServerDiagnostic extends Diagnostic {
  sourceLine?: string
}

/** A render that produced diagnostics instead of IR. */
export class JotlRenderError extends Error {
  constructor(
    readonly route: string,
    readonly file: string,
    readonly diagnostics: ServerDiagnostic[],
  ) {
    super(`${file}: ${diagnostics.filter((d) => d.severity === 'error').length} error(s)\n${diagnostics.map((d) => formatDiagnostic(d, d.file ?? file)).join('\n')}`)
    this.name = 'JotlRenderError'
  }
}

interface ActionRoute extends Route {
  handler: ActionHandler
}

export function createJotlServer(options: JotlServerOptions): JotlServer {
  const dev = options.dev ?? false
  const edition = options.edition ?? '0.5'
  const versions = supportedVersions(edition)
  const interfaces = new Map(Object.entries(options.interfaces ?? {}))
  const screens: ScreenSet = typeof options.screens === 'string' ? folderScreens(options.screens, dev) : recordScreens(options.screens, options.projectConfig)
  const loaders = new Map(Object.entries(options.load ?? {}))
  for (const pattern of loaders.keys()) parsePattern(pattern)
  const actions: ActionRoute[] = sortRoutes(
    Object.entries(options.actions ?? {}).map(([pattern, handler]) => ({ pattern, segments: parsePattern(pattern), handler })),
  )
  const base = normalizeBase(options.basePath)
  const report = options.onError ?? ((error: unknown) => console.error(error instanceof Error ? error.message : error))
  const templates = new Map<string, { version: string; template: JotlTemplate | JotTemplate; source: string }>()

  // Live updates (D42).
  const liveOn = dev && options.live !== false
  const liveTimeout = (typeof options.live === 'object' && options.live.timeout) || 25_000
  const live = new LiveVersion()
  let watching: Promise<() => void> | undefined
  const startWatching = (): void => {
    if (!liveOn || watching || !screens.watch) return
    watching = screens.watch(() => live.bump()).catch((error: unknown) => {
      report(error, new Request('http://jotl.invalid/_jotl/changes'))
      return () => {}
    })
  }
  const liveHeaders = (): Record<string, string> => {
    if (!liveOn) return {}
    startWatching()
    return { 'jotl-live': `${base}/_jotl/changes?since=${encodeURIComponent(live.current)}` }
  }
  /** Errors and 404s carry `JOTL-Live` too, so an app shows the fix as soon as it is saved. */
  const withLive = (response: Response): Response => {
    if (!liveOn || response.headers.has('jotl-live')) return response
    const copy = new Response(response.body, response)
    for (const [k, v] of Object.entries(liveHeaders())) copy.headers.set(k, v)
    return copy
  }

  const corsHeaders = (): Record<string, string> => {
    if (!options.cors) return {}
    return {
      'access-control-allow-origin': options.cors === true ? '*' : options.cors,
      'access-control-expose-headers': 'ETag, JOTL-Version, JOTL-Live',
      ...(options.cors === true ? {} : { vary: 'Origin' }),
    }
  }

  const withCors = (response: Response): Response => {
    const headers = corsHeaders()
    if (Object.keys(headers).length === 0) return response
    const copy = new Response(response.body, response)
    for (const [k, v] of Object.entries(headers)) {
      if (k === 'vary') copy.headers.append('vary', v)
      else copy.headers.set(k, v)
    }
    return copy
  }

  const template = async (route: ScreenRoute): Promise<{ template: JotlTemplate | JotTemplate; source: string; config?: ProjectConfig }> => {
    const [{ source, version }, config] = await Promise.all([screens.read(route), screens.config()])
    const key = `${version}|${config?.version ?? ''}`
    const cached = templates.get(route.file)
    if (cached && cached.version === key) return { template: cached.template, source, config }
    const cfg = config ? { projectConfig: config.text, projectConfigPath: config.path } : {}
    const t = edition === '0.6'
      ? compile06(source, { ...cfg, ...interfaces.get(route.pattern), strict: options.strict, profile: 'template' })
      : compileTemplate(source, cfg)
    templates.set(route.file, { version: key, template: t, source })
    return { template: t, source, config }
  }

  /** Names the file of each diagnostic and adds the text of its line (D43). */
  const located = (diagnostics: Diagnostic[], route: ScreenRoute, source: string, config?: ProjectConfig): ServerDiagnostic[] =>
    diagnostics.map((d) => {
      const file = d.file ?? route.file
      const text = file === route.file ? source : config && file === config.path ? config.text : undefined
      const sourceLine = text?.split(/\r?\n/)[d.line - 1]
      return sourceLine === undefined ? { ...d, file } : { ...d, file, sourceLine }
    })

  const failure = (error: unknown, request: Request): Response => {
    report(error, request)
    if (error instanceof BadRequestError) return json({ error: 'bad-request', ...(dev ? { message: error.message } : {}) }, 400)
    if (!dev) return json({ error: 'server-error' }, 500)
    if (error instanceof JotlRenderError) {
      return json({ error: 'render-failed', route: error.route, file: error.file, diagnostics: error.diagnostics }, 500)
    }
    if (error instanceof Error) return json({ error: 'server-error', message: error.message, ...(error.stack ? { stack: error.stack } : {}) }, 500)
    return json({ error: 'server-error', message: String(error) }, 500)
  }

  /** Negotiate once per request. Never replay a loader to try another representation. */
  const render = async (
    route: ScreenRoute, params: Record<string, string>, request: Request, data?: { value: unknown }, status = 200,
  ): Promise<Response> => {
    const targetIR = negotiate(request, versions)
    if (!targetIR) return unacceptable(request, versions)
    const { template: t, source, config } = await template(route)
    if (!t.ok) throw new JotlRenderError(route.pattern, route.file, located(t.diagnostics, route, source, config))
    let value: unknown = {}
    if (data) value = data.value
    else {
      const loader = loaders.get(route.pattern)
      if (loader) {
        value = await loader({ request, url: new URL(request.url), params, route: route.pattern })
        if (value instanceof Response) return value
        if (value === undefined) value = {}
      }
    }
    const result = t.render(value, { targetIR })
    if (!result.ir) {
      const errors = result.diagnostics.filter(d => d.severity === 'error')
      if (errors.length && errors.every(d => d.code === 'incompatible-target')) {
        return unacceptable(request, versions.filter(v => v !== targetIR))
      }
      throw new JotlRenderError(route.pattern, route.file, located(result.diagnostics, route, source, config))
    }
    return irResponse(JSON.stringify(result.ir), result.ir.jotl, request, status)
  }

  const irResponse = (body: string, version: IRVersion, request: Request, status = 200): Response => {
    const etag = etagFor(body)
    const headers = { 'content-type': JSON_TYPE, 'jotl-version': version, etag, 'cache-control': 'no-cache', vary: 'JOTL-Accept', ...liveHeaders() }
    if ((request.method === 'GET' || request.method === 'HEAD') && status === 200 && notModified(request, etag)) {
      return new Response(null, { status: 304, headers })
    }
    return new Response(request.method === 'HEAD' ? null : body, { status, headers })
  }

  const getScreen = async (request: Request, pathname: string): Promise<Response> => {
    const match = matchRoute(await screens.routes(), pathname)
    if (!match) return json({ error: 'not-found', ...(dev ? { path: pathname, routes: (await screens.routes()).map((r) => r.pattern) } : {}) }, 404)
    return render(match.route, match.params, request)
  }

  /** Development endpoints under `<base>/_jotl/` (D42). */
  const devEndpoint = async (request: Request, pathname: string): Promise<Response> => {
    if (!dev || (request.method !== 'GET' && request.method !== 'HEAD')) return json({ error: 'not-found' }, 404)
    if (pathname === '/_jotl/changes' && liveOn) {
      startWatching()
      const since = new URL(request.url).searchParams.get('since') ?? ''
      const version = await live.wait(since, liveTimeout, request.signal)
      return json({ version, next: `${base}/_jotl/changes?since=${encodeURIComponent(version)}` }, 200, { 'cache-control': 'no-store' })
    }
    if (pathname === '/_jotl/routes') {
      return json({ routes: (await screens.routes()).map((r) => ({ pattern: r.pattern, file: r.file })) }, 200, { 'cache-control': 'no-store' })
    }
    return json({ error: 'not-found' }, 404)
  }

  const postAction = async (request: Request, pathname: string): Promise<Response> => {
    const match = matchRoute(actions, pathname)
    if (!match) {
      const isScreen = matchRoute(await screens.routes(), pathname)
      return isScreen ? json({ error: 'method-not-allowed' }, 405, { allow: 'GET, HEAD' }) : json({ error: 'not-found' }, 404)
    }
    const { args, form } = await readPost(request)
    const result = await match.route.handler({
      request, url: new URL(request.url), params: match.params, route: match.route.pattern, args, form,
      screen: (path, options) => server.screen(path, { ...options, request }),
    })
    if (!(result instanceof Response)) return reload()
    // A handler may have called server.screen without forwarding the caller's request.
    const accepted = acceptedVersions(request)
    const delivered = result.headers.get('jotl-version')
    if (delivered && accepted && !accepted.includes(delivered)) return unacceptable(request, versions.filter(v => v === delivered))
    return result
  }

  const server: JotlServer = {
    async handle(request) {
      const url = new URL(request.url)
      const pathname = stripBase(url.pathname, base)
      if (pathname === undefined) return withCors(json({ error: 'not-found' }, 404))
      try {
        if (request.method === 'OPTIONS' && options.cors) {
          return withCors(
            new Response(null, {
              status: 204,
              headers: {
                'access-control-allow-methods': 'GET, HEAD, POST, OPTIONS',
                'access-control-allow-headers': 'Content-Type, JOTL-Accept, If-None-Match, Authorization',
                'access-control-max-age': '600',
              },
            }),
          )
        }
        if (pathname.startsWith('/_jotl/')) return withCors(await devEndpoint(request, pathname))
        if (request.method === 'GET' || request.method === 'HEAD') return withCors(withLive(await getScreen(request, pathname)))
        if (request.method === 'POST') return withCors(await postAction(request, pathname))
        return withCors(json({ error: 'method-not-allowed' }, 405, { allow: 'GET, HEAD, POST' }))
      } catch (error) {
        const response = failure(error, request)
        return withCors(request.method === 'GET' || request.method === 'HEAD' ? withLive(response) : response)
      }
    },

    async screen(path, screenOptions = {}) {
      const url = new URL(path, 'http://jotl.invalid')
      const request = screenOptions.request ?? new Request(url)
      const match = matchRoute(await screens.routes(), url.pathname)
      if (!match) throw new Error(`screen("${path}"): no screen has this route.`)
      return withCors(await render(
        match.route, match.params, request,
        'data' in screenOptions ? { value: screenOptions.data } : undefined, screenOptions.status,
      ))
    },

    navigate: (path) => withCors(navigate(path)),
    reload: () => withCors(reload()),

    async routes() {
      return (await screens.routes()).map((r) => r.pattern)
    },

    async check() {
      const out: { route: string; file: string; diagnostics: ServerDiagnostic[] }[] = []
      for (const route of await screens.routes()) {
        const { template: t, source, config } = await template(route)
        out.push({ route: route.pattern, file: route.file, diagnostics: located(t.diagnostics, route, source, config) })
      }
      return out
    },

    notifyChange() {
      if (liveOn) live.bump()
    },

    async close() {
      const stop = await watching
      watching = undefined
      stop?.()
      live.release()
    },
  }
  return server
}

function normalizeBase(basePath: string | undefined): string {
  if (!basePath || basePath === '/') return ''
  const b = basePath.startsWith('/') ? basePath : `/${basePath}`
  return b.endsWith('/') ? b.slice(0, -1) : b
}

function stripBase(pathname: string, base: string): string | undefined {
  if (base === '') return pathname
  if (pathname === base) return '/'
  if (pathname.startsWith(`${base}/`)) return pathname.slice(base.length)
  return undefined
}
