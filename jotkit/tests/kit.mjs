import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { openModel } from '../host/wasm.mjs'

function runResourceTest(kit, env) {
  return execFileSync(process.execPath, ['--test', '--test-concurrency=1', 'jotkit/tests/resources.mjs', 'jotkit/tests/language.mjs'], {
    cwd: kit, encoding: 'utf8', env: { ...env, NODE_TEST_CONTEXT: undefined },
  })
}

test('a relocated kit creates and builds a new app offline with an empty Cargo cache', async t => {
  const temp = mkdtempSync(join(tmpdir(), 'Jot offline '))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const pack = fileURLToPath(new URL('../tools/kit.mjs', import.meta.url))
  execFileSync(process.execPath, [pack, join(temp, 'stage'), '--vendor'])
  const dest = join(temp, 'My Jot Kit')
  renameSync(join(temp, 'stage'), dest)
  const cli = join(dest, 'jot.mjs')
  const env = { ...process.env, CARGO_NET_OFFLINE: 'true', CARGO_HOME: join(temp, 'empty'), CARGO_TARGET_DIR: join(temp, 'target') }
  const run = (...args) => execFileSync(process.execPath, [cli, ...args], { cwd: temp, env, encoding: 'utf8' })
  const check = JSON.parse(run('doctor', '--json'))
  assert.ok(check.vendored && check.bundled && check.targets.includes('wasm32-unknown-unknown'))
  run('init', 'Market', '--example', 'basket')
  run('check', 'Market/main.jot')
  run('check', 'Market/basket/bag.jots')
  run('check', 'Market/basket/Adjust.jot')
  run('check', 'Market/basket/Quantity.jot')
  run('build', 'Market/main.jot', '--target', 'web', '--offline', '-o', 'build/market')
  const basket = await openModel(readFileSync(join(temp, 'build/market/screen.wasm')))
  t.after(() => basket.close())
  const add = basket({ op: 'press', revision: 0, event: 3 })
  assert.equal(add.view.children.at(-1).content.join(''), 'Total $9.65')
  run('init', 'Studio', '--example', 'studio')
  run('check', 'Studio/main.jot')
  run('check', 'Studio/studio/data.jots')
  run('build', 'Studio/main.jot', '--target', 'web', '--offline', '-o', 'build/studio')
  const studio = await openModel(readFileSync(join(temp, 'build/studio/screen.wasm')))
  t.after(() => studio.close())
  assert.ok(studio({ op: 'press', revision: 0, event: 1 }).ok)
  assert.ok(studio({ op: 'edit', revision: 1, field: 0, value: 'Ocean' }).ok)
  const home = studio({ op: 'submit', revision: 2, form: 0 })
  assert.equal(home.view.children[0].content.join(''), 'Ocean')
  assert.equal(home.view.children[2].children[0].content.join(''), 'Welcome to Ocean')
  run('init', 'Demo', '--example', 'counter')
  run('check', 'Demo/main.jot')
  run('fmt', 'Demo/main.jot', '--check')
  run('build', 'Demo/main.jot', '--target', 'all', '--offline')
  const dir = join(temp, 'build/main')
  const requests = [{ op: 'view' }, { op: 'press', revision: 0, event: 1 }]
  const native = execFileSync(join(dir, process.platform === 'win32' ? 'native.exe' : 'native'), {
    input: requests.map(m => JSON.stringify(m)).join('\n') + '\n', encoding: 'utf8', env, cwd: temp,
  }).trim().split('\n').map(s => JSON.parse(s))
  const send = await openModel(readFileSync(join(dir, 'screen.wasm')))
  t.after(() => send.close())
  assert.deepEqual(requests.map(m => send(m)), native)
  assert.deepEqual(native[1].view.children[0].content, ['2'])
  assert.equal(native[1].view.children[1].content.join(''), 'Double is 4')
  assert.ok(existsSync(join(dir, 'index.html')))
  const trace = runResourceTest(dest, env)
  assert.match(trace, /K-03, K-04 and K-06/)
  assert.match(trace, /compiled editor commits once/)
  assert.match(trace, /K-01, S-02 and S-03/)
  assert.ok(!existsSync(join(env.CARGO_HOME, 'registry/cache')))
  assert.ok(!existsSync(join(env.CARGO_HOME, 'registry/src')))
})
