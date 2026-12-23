/** Compile Swift against the same generated static archives an app embeds. */
import '../tools/apple-palette.mjs'
import { checkAccount } from './apple-group.mjs'
import { strict as assert } from 'node:assert'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.platform !== 'darwin') throw new Error('Use macOS with Xcode and Swift 6 for these integration tests.')
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const cli = join(root, 'packages/compiler/dist/jotl.mjs')
const folder = mkdtempSync(join(tmpdir(), 'Jot Apple test '))
const triple = (process.arch === 'arm64' ? 'arm64' : 'x86_64') + '-apple-macosx14.0'
const exec = (file, args) => execFileSync(file, args, { cwd: root, stdio: 'inherit' })
const swift = (...args) => exec('xcrun', ['swiftc', '-target', triple, ...args])
const common = ['-swift-version', '6', '-warnings-as-errors', '-parse-as-library', '-import-objc-header', 'jotkit/host/jotkit.h']
const model = 'jotkit/apple/JotModel.swift'
const object = join(folder, 'session.o')
const archive = name => join(folder, name, 'libjot_' + name + '.a')
const controls = [
  'drag', 'pagination', 'toast', 'dialog', 'drawer', 'popover', 'tabs', 'carousel',
  'accordion', 'disclosure', 'breadcrumbs', 'tooltip',
]
const source = name => ['owner', 'board', 'feed', 'edit'].includes(name) ? 'jotkit/tests/resources/' + name + '.jot'
  : 'jotkit/examples/' + (controls.includes(name) ? 'ui/' : '') + name + '.jot'
const args = (name, target) => [cli, 'build', source(name), '--target', target, '-o', join(folder, name)]
const pairs = [...args('pairs', 'mac-app'), '--app-name', 'Make & match', '--persist']
const app = join(folder, 'pairs/mac-app/pairs.app')
const view = [model, 'jotkit/apple/JotField.swift', 'jotkit/apple/JotView.swift', 'jotkit/apple/JotControls.swift', 'jotkit/apple/JotCarousel.swift', 'jotkit/apple/JotStyle.swift']

try {
  swift(...common, '-whole-module-optimization', '-emit-object', model, 'jotkit/tests/apple.swift', '-o', object)
  for (const name of ['owner', 'board', 'pairs', 'registration', 'guests', 'preferences', 'profile', 'basket', 'studio', 'market', 'launch', 'trails', ...controls]) {
    exec(process.execPath, name === 'pairs' ? pairs : args(name, 'static'))
    const test = join(folder, 'test-' + name)
    swift(object, archive(name), '-o', test)
    exec(test, [name])
  }
  exec(process.execPath, args('feed', 'static'))
  const loads = join(folder, 'loads')
  swift(...common, model, 'jotkit/tests/appleLoads.swift', archive('feed'), '-o', loads)
  exec(loads, [])
  exec(process.execPath, args('edit', 'static'))
  const writes = join(folder, 'writes')
  swift(...common, model, 'jotkit/tests/appleWrites.swift', archive('edit'), '-o', writes)
  exec(writes, [])
  checkAccount(folder, process.argv.includes('--controls'))
  const table = join(folder, 'table')
  swift(...common, ...view, 'jotkit/tests/appleTable.swift', archive('pairs'), '-o', table)
  exec(table, [])
  swift(...common, '-D', 'DEBUG', '-typecheck', ...view, 'jotkit/apple/JotApp.swift')
  if (process.argv.includes('--controls')) {
    const test = join(folder, 'window')
    swift(...common, ...view, 'jotkit/tests/appleWindow.swift', archive('pairs'), '-o', test)
    exec(test, [])
    const transfer = join(folder, 'transfer')
    swift(...common, ...view, 'jotkit/tests/appleTransfer.swift', archive('drag'), '-o', transfer)
    exec(transfer, [])
    const composition = join(folder, 'composition')
    swift(...common, ...view, 'jotkit/tests/appleComposition.swift', archive('guests'), '-o', composition)
    exec(composition, [])
  }
  // Check safe rebuild and refusal after a manual edit.
  exec(process.execPath, pairs)
  exec('codesign', ['--verify', '--strict', app])
  const info = join(app, 'Contents/Info.plist')
  exec('plutil', ['-lint', info])
  assert.match(readFileSync(info, 'utf8'), /Make &amp; match/)
  const sentinel = join(app, 'Contents/user-note.txt')
  writeFileSync(sentinel, 'keep')
  const refused = spawnSync(process.execPath, pairs, { cwd: root, encoding: 'utf8' })
  assert.equal(refused.status, 1)
  assert.match(refused.stderr, /modified files/)
  assert.equal(readFileSync(sentinel, 'utf8'), 'keep')
  if (process.argv.includes('--simulator')) {
    exec(process.execPath, [...args('pairs', 'ios-sim-app'), '--persist'])
    const bundle = join(folder, 'pairs/ios-sim-app/pairs.app')
    exec('codesign', ['--verify', '--strict', bundle])
    exec('plutil', ['-lint', join(bundle, 'Info.plist')])
    assert.match(execFileSync('xcrun', ['vtool', '-show-build', join(bundle, 'JotApp')], { encoding: 'utf8' }), /IOSSIMULATOR/)
  }
  console.log('Apple app packaging passed')
} finally {
  rmSync(folder, { recursive: true, force: true })
}
