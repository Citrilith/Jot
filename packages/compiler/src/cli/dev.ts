import { randomUUID } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { createServer, type ServerResponse } from 'node:http'
import { basename, dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { Worker } from 'node:worker_threads'
import chokidar from 'chokidar'
import { resolveProject } from '../project'
import { kitRoot } from './kit'

interface Status {
  phase: 'building' | 'ready' | 'error'
  revision: number
  message: string
  file: string
  session: string
}

/** Serialize builds and coalesce edits received during a Cargo invocation.
 * A superseded or failed build never replaces the last runnable module. */
export function runDev(args: string[]) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    port: { type: 'string' }, offline: { type: 'boolean' }, 'out-dir': { type: 'string', short: 'o' },
  } })
  const input = positionals[0]
  if (!input?.endsWith('.jot') || positionals.length !== 1 || !statSync(input).isFile()) {
    throw new Error('Provide a .jot screen to preview.')
  }
  if (values.port !== undefined && (!/^\d+$/.test(values.port) || Number(values.port) > 65535)) {
    throw new Error('The preview port must be 0 to 65535.')
  }
  const file = resolve(input)
  const name = basename(file)
  const project = resolveProject(file)
  if (project.manifest && (project.edition !== '0.6' || project.profile !== 'local')) {
    throw new Error('Live JotKit preview requires a local 0.6 project.')
  }
  const output = resolve(values['out-dir'] ?? join('build', '.dev-' + basename(file, '.jot')))
  const workerArgs = [file, '--target', 'wasm', '-o', output, ...(values.offline ? ['--offline'] : [])]
  const files = new Map<string, { type: string; body: Buffer }>()
  for (const [path, kind, asset] of [
    ['/', 'text/html', 'dev/index.html'], ['/dev.css', 'text/css', 'dev/dev.css'],
    ['/theme.css', 'text/css', 'host/theme.css'], ['/dev.mjs', 'text/javascript', 'dev/dev.mjs'],
    ['/dom.mjs', 'text/javascript', 'host/dom.mjs'], ['/wasm.mjs', 'text/javascript', 'host/wasm.mjs'],
  ] as const) files.set(path, { type: kind + '; charset=utf-8', body: readFileSync(join(kitRoot, asset)) })
  const clients = new Set<ServerResponse>()
  const status: Status = { phase: 'building', file: name, revision: 0, message: '', session: randomUUID() }
  let host = ''
  let wasm: Buffer | undefined
  const send = (res: ServerResponse) => res.write('data: ' + JSON.stringify(status) + '\n\n')
  const announce = (phase: Status['phase'], message = '') => {
    status.phase = phase
    status.message = message
    for (const client of clients) send(client)
  }
  const server = createServer((req, res) => {
    const url = req.url ?? ''
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
    if (!host || req.headers.host !== host || req.headers.origin && req.headers.origin !== 'http://' + host) {
      res.writeHead(403).end()
    } else if (req.method !== 'GET') {
      res.writeHead(405, { Allow: 'GET' }).end()
    } else if (url === '/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive' })
      clients.add(res)
      res.on('close', () => clients.delete(res))
      send(res)
    } else if (wasm && url === '/screen-' + status.revision + '.wasm') {
      res.writeHead(200, { 'Content-Type': 'application/wasm' }).end(wasm)
    } else if (files.has(url)) {
      const { type, body } = files.get(url)!
      res.writeHead(200, { 'Content-Type': type }).end(body)
    } else if (url === '/favicon.ico') res.writeHead(204).end()
    else res.writeHead(404).end()
  })
  let building = false
  let closing = false
  let version = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  function build() {
    if (building || closing) return
    const start = Date.now()
    const current = version
    building = true
    announce('building')
    const worker = new Worker(new URL(import.meta.url), {
      workerData: { operation: 'jotkit:preview', args: workerArgs }, stdout: true, stderr: true,
    })
    const dependencies = new Set<string>()
    worker.on('message', ({ file }: { file: string }) => {
      if (closing) return
      dependencies.add(file)
      if (!linked.has(file)) {
        watcher.add(file)
        linked.add(file)
      }
    })
    let outputText = ''
    worker.stdout.resume()
    worker.stderr.setEncoding('utf8').on('data', (s: string) => { outputText = (outputText + s).slice(-24000) })
    worker.on('error', error => { outputText = error.message })
    worker.on('exit', code => {
      building = false
      if (closing) return
      if (current !== version) { clearTimeout(timer); build(); return }
      try {
        if (code !== 0) throw new Error(outputText.trim() || 'Check the Jot source or Cargo build log.')
        const next = readFileSync(join(output, 'screen.wasm'))
        if (next.readUInt32LE() !== 0x6d736100) throw new Error('The Wasm module is incomplete.')
        for (const file of linked) {
          if (!dependencies.has(file)) {
            watcher.unwatch(file)
            linked.delete(file)
          }
        }
        wasm = next
        status.revision++
        const duration = (Date.now() - start) + ' ms'
        announce('ready', duration)
        console.log('Ready ' + status.revision + ' · ' + duration)
      } catch (error) {
        const message = (error as Error).message
        announce('error', message)
        console.error(message)
      }
    })
  }
  const linked = new Set<string>()
  const watch = new Set([file])
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    for (const cfg of ['jotkit.jd', 'jotkit.json', 'jot.config.json', 'jotl.config.jot']) watch.add(join(dir, cfg))
    if (dir === project.root || dir === dirname(dir)) break
  }
  const watcher = chokidar.watch([...watch], { ignoreInitial: true, atomic: 90 })
  watcher.on('all', () => {
    version++
    clearTimeout(timer)
    timer = setTimeout(build, 100)
  })
  function close() {
    if (closing) return
    closing = true
    clearTimeout(timer)
    for (const client of clients) client.end()
    server.close()
    server.closeAllConnections()
    void watcher.close()
  }
  function fail(error: unknown) {
    console.error(String(error))
    process.exitCode = 1
    close()
  }
  server.on('error', fail)
  watcher.on('error', fail)
  process.once('SIGTERM', close)
  process.once('SIGINT', close)
  server.listen(Number(values.port ?? 3848), '127.0.0.1', () => {
    const address = server.address()
    if (!address || typeof address === 'string') return fail('No local address is available.')
    host = '127.0.0.1:' + address.port
    console.log('JotKit · http://' + host + '/')
    build()
  })
}
