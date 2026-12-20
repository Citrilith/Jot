/** Build a standalone host for the same feed the native and Wasm tests exercise. */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildGroup } from './build-group.mjs'
import { serviceHost } from './lab-host.mjs'

const src = dirname(fileURLToPath(import.meta.url))
const kit = resolve(src, '../..')
const bundled = existsSync(join(kit, '../jot.mjs'))
const cli = join(kit, bundled ? '../jot.mjs' : '../packages/compiler/dist/jotl.mjs')
const host = join(dirname(cli), 'jotkit/host')
const group = process.argv.includes('--session')
const editor = group || process.argv.includes('--saves')
const main = editor ? 'edit.jot' : 'feed.jot'
const built = group && buildGroup(true)
const dir = built ? built.cwd : join(kit, editor ? 'build/save-lab' : 'build/resource-lab')
const out = join(dir, 'index.html')
const read = (...path) => readFileSync(join(...path), 'utf8')
const offline = existsSync(join(kit, '.offline-kit')) || process.env.CARGO_NET_OFFLINE === 'true'
if (!group) execFileSync(process.execPath, [cli, 'build', join(src, main), '--target', 'web', '--release',
  '--out-dir', dir, ...(offline ? ['--offline'] : [])], { stdio: 'inherit' })
const screens = group ? ['home.jot', 'settings.jot', 'group.rs'] : []
const code = Object.fromEntries([main, ...screens, 'feed.jots', 'api.json', 'jotkit.json']
  .map(name => [name, read(src, name)]))
const options = {
  editor, group,
  theme: read(host, 'theme.css'),
  adapter: read(host, 'wasm.mjs') + '\n' + read(host, 'dom.mjs'),
  files: code,
  wasm: readFileSync(built ? built.wasm : join(dir, 'screen.wasm')).toString('base64'),
}
if (group) writeFileSync(join(dir,'http.html'), serviceHost({...options,http:true}))
writeFileSync(out, serviceHost(options))
console.log('Open', out)
