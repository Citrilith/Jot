/** Run the core contract through real binaries in both build modes.
 * This file is also runnable in the extracted, vendored developer kit. */
import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { openModel } from '../host/wasm.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const kit = join(root, '../jot.mjs')
const cli = existsSync(kit) ? kit : join(root, '../packages/compiler/dist/jotl.mjs')
const offline = existsSync(join(root, '.offline-kit')) || process.env.CARGO_NET_OFFLINE === 'true'
const source = join(root, 'tests/language/core.jot')

test('K-01, S-02 and S-03 · actions, typed recovery and wrapping Int in debug and release', async () => {
  const steps = [{ op:'view' }, ...[0,1,2].map((event,revision)=>({op:'press',event,revision}))]
  let prior
  for (const mode of ['debug','release']) {
    const folder = join(root,'build/language-'+mode)
    execFileSync(process.execPath,[cli,'build',source,'--target','all','-o',folder,
      ...(mode === 'release' ? ['--release'] : []), ...(offline ? ['--offline'] : [])],{stdio:'inherit'})
    const native = execFileSync(join(folder,process.platform === 'win32' ? 'native.exe' : 'native'),[],{
      input:steps.map(item=>JSON.stringify(item)).join('\n')+'\n',encoding:'utf8',
    }).trim().split('\n').map(line=>JSON.parse(line))
    const wasm = await openModel(readFileSync(join(folder,'screen.wasm')))
    try { assert.deepEqual(steps.map(item=>wasm(item)),native) } finally { wasm.close() }
    if (prior) assert.deepEqual(native,prior)
    prior = native
    assert.deepEqual(native.map(frame=>frame.view.children[0].content[0]),['0','5','4','0'])
    for (const { ok, view } of native) {
      assert.ok(ok)
      assert.deepEqual(view.children.slice(4).map(node=>node.content.join('')),[
        '1 Last pair TooMany Negative','-2147483648','7',
      ])
    }
  }
})
