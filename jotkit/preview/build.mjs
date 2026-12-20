/** Build the local examples with the actual CLI, then embed their modules in a portable preview. */
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { host, logo } from '../citrilith/bundle.mjs'
import { compileLocal } from '../../packages/compiler/dist/jotscript.js'
import { resolveProject, scriptSettings } from '../../packages/compiler/dist/project.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (...paths) => readFileSync(join(root, ...paths), 'utf8')
const cases = [
  ['pairs', 'Make ten', 'Pick a six and a four, then reload and try Undo.'],
  ['players', 'Team scores', 'Toggle players to change the active count and total.'],
  ['profile', 'Profile', 'Try a one-character name, then save a longer one.'],
  ['registration', 'Sign up', 'Enter an email, go to step two, then go back to check your draft.'],
  ['guests', 'Guests', 'Edit a guest, reverse the rows and save. Compare Clear and Hide.'],
  ['preferences', 'Preferences', 'Enter two capital letters. Try nine seats, then save.'],
  ['basket', 'Basket', 'Add an apple, then open Quantity.jot to see how a row sends a change.'],
  ['studio', 'Studio', 'Choose Edit to rename the workspace. Check the new banner in Settings.'],
  ['counter', 'Counter', 'Each press changes one value. The second value follows it.'],
]
const samples = cases.map(([id, title, hint]) => {
  const path = join(root, 'examples', id + '.jot')
  const dir = join(root, 'build', id)
  execFileSync(process.execPath, [join(root, '../packages/compiler/dist/jotl.mjs'), 'build', path,
    '--target', 'web', '--out-dir', dir, '--release', ...(process.env.CARGO_NET_OFFLINE === 'true' ? ['--offline'] : [])],
    { stdio: 'inherit' })
  let rust = read('build', id, 'screen.rs')
  try {
    rust = execFileSync('rustfmt', ['--edition', '2021', '--emit', 'stdout'], { encoding: 'utf8', input: rust })
  } catch { /* The generated source is still usable without the optional formatter. */ }
  const bytes = readFileSync(join(dir, 'screen.wasm'))
  const jot = readFileSync(path, 'utf8')
  const files = [{ path: id + '.jot', text: jot }]
  const { dependencies } = compileLocal(jot, scriptSettings(path, resolveProject(path)))
  for (const file of [...dependencies].reverse()) {
    files.push({ path: relative(dirname(path), file).replaceAll('\\', '/'), text: readFileSync(file, 'utf8') })
  }
  return { id, title, hint, files, rust, wasm: bytes.toString('base64'), size: bytes.length }
})

const out = read('preview', 'index.html')
  .replace('/* THEME */', () => host)
  .replace('%%JOT_LOGO%%', () => logo())
  .replace('%%JOT_DARK%%', () => logo('dark'))
  .replace('%%JOT_ICON%%', () => logo('light', '-16'))
  .replace('/* ADAPTER */', () => read('host', 'wasm.mjs') + '\n' + read('../packages/compiler/dist/jotkit/host/dom.mjs'))
  .replace('/* SAMPLES */', () => JSON.stringify(samples).replaceAll('<', '\\u003c'))
writeFileSync(join(root, 'build', 'preview.html'), out, 'utf8')
console.log('Open ' + join(root, 'build', 'preview.html'))
