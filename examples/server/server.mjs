// The example JOTL server: renders ./screens with data from ./store.mjs and
// serves the Flutter web build of the example app from the same origin.
//
//   npm run build                                   # at the repository root
//   cd flutter/jotl_flutter/example
//   flutter build web --dart-define=JOTL_SERVER=/jotl --no-web-resources-cdn
//   cd ../../..
//   node examples/server/server.mjs                 # http://127.0.0.1:8787
//
// Environment: PORT (8787), HOST (127.0.0.1), SCREENS_DIR (./screens),
// WEB_DIR (the example app's build/web), NODE_ENV=production for production errors.
// HOST=0.0.0.0 makes it reachable from a phone on the same network; it then
// prints the addresses to open.
import { readFile, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { networkInterfaces } from 'node:os'
import { dirname, extname, join, normalize, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createJotlServer, toNodeHandler } from 'jotlang-server'
import { createStore } from './store.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const port = Number(process.env.PORT ?? 8787)
const host = process.env.HOST ?? '127.0.0.1'
const screensDir = resolve(process.env.SCREENS_DIR ?? join(here, 'screens'))
const webDir = resolve(process.env.WEB_DIR ?? join(here, '../../flutter/jotl_flutter/example/build/web'))
const dev = process.env.NODE_ENV !== 'production'

const store = createStore()
const jotl = createJotlServer({
  screens: screensDir,
  basePath: '/jotl',
  load: store.load,
  actions: store.actions,
  dev,
  onError: (error, request) => console.error(`[jotl] ${request.method} ${new URL(request.url).pathname}\n${error instanceof Error ? error.message : error}`),
})

const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
}

/** Serves a file from the web build; `/` is index.html. */
async function staticFile(pathname) {
  let rel
  try {
    rel = normalize(decodeURIComponent(pathname === '/' ? '/index.html' : pathname))
  } catch {
    return new Response('Bad request', { status: 400 })
  }
  const file = join(webDir, rel)
  if (!file.startsWith(webDir + sep)) return new Response('Not found', { status: 404 })
  try {
    if (!(await stat(file)).isFile()) throw new Error('not a file')
    return new Response(await readFile(file), {
      headers: { 'content-type': types[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' },
    })
  } catch {
    if (pathname === '/') return new Response(`No web build in ${webDir}. Build the example app first (see the top of server.mjs).`, { status: 404 })
    return new Response('Not found', { status: 404 })
  }
}

const app = (request) => {
  const { pathname } = new URL(request.url)
  if (pathname === '/jotl' || pathname.startsWith('/jotl/')) return jotl.handle(request)
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method not allowed', { status: 405 })
  return staticFile(pathname)
}

// Report template errors at startup rather than on the first request.
for (const { file, diagnostics } of await jotl.check()) {
  for (const d of diagnostics) console.error(`${file}:${d.line}:${d.column} ${d.severity} ${d.code}: ${d.message}`)
}

createServer(toNodeHandler(app)).listen(port, host, () => {
  console.log(`JOTL example server on http://${host}:${port}  (screens: ${screensDir}${dev ? ', development' : ''})`)
  if (host === '0.0.0.0' || host === '::') {
    const lan = Object.values(networkInterfaces())
      .flat()
      .filter((a) => a && a.family === 'IPv4' && !a.internal)
      .map((a) => a.address)
    for (const address of lan) console.log(`  on this network: http://${address}:${port}  (app server: http://${address}:${port}/jotl)`)
  }
})
