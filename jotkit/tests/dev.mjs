import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { openModel } from '../host/wasm.mjs'

test('the live preview retains a usable build through an error and recovers on save', { timeout: 150000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'Jot dev '))
  const source = readFileSync(new URL('../examples/counter.jot', import.meta.url), 'utf8')
  const path = join(dir, 'counter.jot')
  writeFileSync(path, source)
  writeFileSync(join(dir, 'jotkit.json'), '{"edition":"0.6","profile":"local"}')
  const cli = fileURLToPath(new URL('../../packages/compiler/dist/jotl.mjs', import.meta.url))
  const child = spawn(process.execPath, [cli, 'dev', path, '--port', '0', '--offline'], { cwd: dir })
  const abort = new AbortController()
  let errors = ''
  child.stderr.on('data', bytes => { errors += bytes })
  t.after(async () => {
    abort.abort()
    if (child.exitCode === null && child.signalCode === null) {
      const done = once(child, 'exit')
      child.kill()
      await done
    }
    rmSync(dir, { recursive: true, force: true })
  })
  const base = await new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', () => reject(new Error(errors)))
    child.stdout.on('data', bytes => {
      const url = /http:\/\/127\.0\.0\.1:\d+\//.exec(String(bytes))
      if (url) resolve(url[0])
    })
  })
  assert.equal((await fetch(base + 'counter.jot')).status, 404)
  assert.equal((await fetch(base + 'jotkit.json')).status, 404)
  assert.equal((await fetch(base, { method: 'POST' })).status, 405)
  assert.equal((await fetch(base, { headers: { Origin: 'https://example.com' } })).status, 403)
  assert.match(await (await fetch(base)).text(), /Preview width/)
  const events = (await fetch(base + 'events', { signal: abort.signal })).body.pipeThrough(new TextDecoderStream()).getReader()
  let pending = ''
  async function update(phase) {
    for (;;) {
      const end = pending.indexOf('\n\n')
      if (end < 0) {
        const { value, done } = await events.read()
        if (done) throw new Error('Server stopped. ' + errors)
        pending += value
        continue
      }
      const event = JSON.parse(pending.slice(6, end))
      pending = pending.slice(end + 2)
      if (phase === event.phase) return event
      if (event.phase === 'error') throw new Error(event.message)
    }
  }
  async function open(revision) {
    const response = await fetch(base + 'screen-' + revision + '.wasm')
    assert.equal(response.headers.get('content-type'), 'application/wasm')
    const send = await openModel(await response.arrayBuffer())
    t.after(() => send.close())
    return send
  }
  const initial = await update('ready')
  const send = await open(initial.revision)
  assert.ok(send({ op: 'press', revision: 0, event: 1 }).ok)
  const { saved } = send({ op: 'save' })
  writeFileSync(path, source.replace('&doubled', '&typo'))
  const issue = await update('error')
  assert.match(issue.message, /unknown-input/)
  assert.match(issue.message, /in the script/)
  assert.equal(issue.revision, initial.revision)
  assert.deepEqual((await open(issue.revision))({ op: 'view' }).view.children[0].content, ['0'])
  writeFileSync(path, source.replace('Double is', 'Double equals'))
  const next = await open((await update('ready')).revision)
  const restored = next({ op: 'restore', saved })
  assert.equal(restored.view.children[1].content.join(''), 'Double equals 4')
  writeFileSync(path, source.replace('state step = 2', 'state step = 8'))
  const fresh = await open((await update('ready')).revision)
  assert.equal(fresh({ op: 'restore', saved }).error.code, 'incompatible-save')

  // Only the imported file changes after this point. The dev worker must watch
  // both known and missing modules, and include transitive source in the schema.
  const shared = join(dir, 'step.jots')
  const linked = source.replace('state step = 2', 'state step = initial')
    .replace('>> script [type=jot]:', '>> script [type=jot]:\n  import { initial } from "./step.jots"')
  writeFileSync(path, linked)
  assert.match((await update('error')).message, /missing-module/)
  writeFileSync(shared, 'export let initial = 4\n')
  const first = await open((await update('ready')).revision)
  const prior = first({ op: 'save' }).saved
  assert.equal(first({ op: 'press', revision: 0, event: 1 }).view.children[0].content[0], '4')
  writeFileSync(shared, 'export let initial = false\n')
  assert.match((await update('error')).message, /script-type|type-mismatch/)
  writeFileSync(shared, 'export let initial = 5\n')
  const latest = await open((await update('ready')).revision)
  assert.equal(latest({ op: 'restore', saved: prior }).error.code, 'incompatible-save')
  assert.equal(latest({ op: 'press', revision: 0, event: 1 }).view.children[0].content[0], '5')
  assert.equal((await fetch(base + 'step.jots')).status, 404)

  const counter = source.replace('>> script [type=jot]:', '>> script [type=jot]:\n  import Display from "./Display.jot"')
    .replace('> text: Double is &doubled <', '> Display [value=&doubled]: <')
  const file = join(dir, 'Display.jot')
  const display = '>> props:\n value: Int\n<< props\n>> document:\n  > text: Double is &value <\n<< document\n'
  writeFileSync(path, counter)
  assert.match((await update('error')).message, /missing-component/)
  writeFileSync(file, display)
  const screen = await open((await update('ready')).revision)
  assert.equal(screen({ op: 'press', revision: 0, event: 1 }).view.children[1].content.join(''), 'Double is 4')
  const state = screen({ op: 'save' }).saved
  writeFileSync(file, display.replace('&value', '&typo'))
  assert.match((await update('error')).message, /Display\.jot[^]*unknown-input/)
  writeFileSync(file, display.replace('Double is', 'Twice the count is'))
  const changed = await open((await update('ready')).revision)
  const revised = changed({ op: 'restore', saved: state })
  assert.equal(revised.view.children[1].content.join(''), 'Twice the count is 4')
  assert.equal((await fetch(base + 'Display.jot')).status, 404)
})
