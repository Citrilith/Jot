/** Ship the same JotKit sources in the built CLI as the ones verified in CI.
 * Only tracked source types are eligible. No target or app build is copied. */
import { copyFileSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { buildSync } from 'esbuild'
import { fileURLToPath } from 'node:url'
import { host, badge } from '../../../jotkit/citrilith/bundle.mjs'

const compiler = fileURLToPath(new URL('../', import.meta.url))
const kit = resolve(compiler, '../../jotkit')
const dist = join(compiler, 'dist/jotkit')
const include = [
  'Cargo.toml', 'Cargo.lock', 'runtime/Cargo.toml', 'host/jotkit.h',
  'host/wasm.mjs', 'host/dom.mjs', 'host/theme.css', 'examples/jotkit.json',
  'host/wire.mjs', 'host/wire-queue.mjs',
  'dev/index.html', 'dev/dev.mjs', 'dev/dev.css',
]
function sources(dir, extension) {
  for (const entry of readdirSync(join(kit, dir), { withFileTypes: true })) {
    const name = join(dir, entry.name)
    if (entry.isDirectory()) sources(name, extension)
    else if (entry.isFile() && entry.name.endsWith(extension)) include.push(name)
  }
}
sources('runtime/src', '.rs')
sources('apple', '.swift')
sources('examples', '.jot')
sources('examples', '.jots')
sources('examples', '.joss')
sources('examples', '.jotstyle')
for (const ext of ['.jot', '.jots', '.joss', '.test.jd']) sources('cli/starters', ext)
for (const name of include) {
  mkdirSync(dirname(join(dist, name)), { recursive: true })
  if (name === 'host/theme.css') writeFileSync(join(dist, name), host + '\n' + badge)
  else if (name === 'host/dom.mjs') buildSync({
    entryPoints: [join(kit, name)], bundle: true, platform: 'browser', format: 'esm',
    outfile: join(dist, name), absWorkingDir: kit, legalComments: 'inline',
  })
  else copyFileSync(join(kit, name), join(dist, name))
}
copyFileSync(resolve(compiler, '../../LICENSE'), join(dist, 'LICENSE'))
