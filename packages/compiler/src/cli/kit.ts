import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { compileLocal } from '../jotscript'
import { starterManifest } from '../manifest'
import { formatJot } from '../tooling/format'
import { resolveProject, scriptSettings } from '../project'

export const kitRoot = fileURLToPath(new URL('./jotkit/', import.meta.url))
const exampleDir = join(kitRoot, 'examples')

function available() {
  if (!existsSync(exampleDir)) throw new Error('Rebuild the Jot CLI with its JotKit sources.')
  const files = new Map<string,string>()
  for (const dir of [exampleDir,join(exampleDir,'ui')]) {
    if (!existsSync(dir)) continue
    for (const item of readdirSync(dir,{withFileTypes:true})) {
      if (!item.isFile() || !/^[A-Za-z_][\w-]*\.jot$/.test(item.name)) continue
      const name = item.name.slice(0,-4)
      if (files.has(name)) throw new Error('Duplicate starter name: ' + name)
      files.set(name,join(dir,item.name))
    }
  }
  return files
}

export function createProject(args: string[]) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    example: { type: 'string' }, list: { type: 'boolean' },
  } })
  const starters = available()
  const examples = [...starters.keys()].sort()
  if (values.list) {
    if (positionals.length || values.example) throw new Error('Use new --list alone to list examples.')
    console.log(examples.join('\n'))
    return
  }
  if (positionals.length !== 1 || !positionals[0]?.trim()) throw new Error('Give the new project a directory name.')
  const dir = resolve(positionals[0])
  const example = values.example ?? 'counter'
  if (!examples.includes(example)) throw new Error('Choose --example ' + examples.join(', ') + '.')
  const entry = starters.get(example)!
  const source = formatJot(readFileSync(entry, 'utf8')).source
  const project = resolveProject(entry)
  const result = compileLocal(source, scriptSettings(entry, { ...project, root: exampleDir }))
  if (!result.rust) throw new Error('The selected example is incompatible with this compiler.')
  if (existsSync(dir) && (!lstatSync(dir).isDirectory() || readdirSync(dir).length)) {
    throw new Error('Choose a new or empty project directory.')
  }
  mkdirSync(dir, { recursive: true })
  const write = (file: string, data: string) => writeFileSync(join(dir, file), data, { flag: 'wx' })
  write('jotkit.jd', starterManifest('local', { strict: true }))
  write('main.jot', source)
  for (const file of result.dependencies) {
    const path = relative(exampleDir, file)
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    const text = readFileSync(file, 'utf8')
    write(path, path.endsWith('.jot') ? formatJot(text).source : text)
  }
  write('.gitignore', '/build/\n')
  write('README.md', [
    '# My Jot app', '',
    'Open `main.jot`. Its script defines the model and its document describes the view.',
    'The project uses the Jot 0.6 local preview. The build directory is generated.', '',
    'Run these commands from this directory with the Jot CLI on your path.', '',
    '```sh', 'jotlang check main.jot', 'jotlang fmt main.jot --check',
    'jotlang build main.jot --target web --release', '```', '',
    'Open `build/main/index.html` for an offline screen. Add `--persist` to store the model in this browser. Keep sensitive information out of saved data.', '',
    'For a native JSON host, use `jotlang build main.jot --target native`.',
    'Run `build/main/native` (or `native.exe` on Windows) and send `{"op":"view"}` followed by a newline.', '',
    'For a SwiftUI app on a Mac with Xcode and Swift 6, use `jotlang build main.jot --target mac-app` and open `build/main/mac-app/main.app`.', '',
    'Checking needs Node. A native build also needs Rust. The web target uses `wasm32-unknown-unknown`.',
    'With the portable kit, use `node /path/to/jot.mjs` in place of `jotlang`.', '',
  ].join('\n'))
  console.log('Created ' + join(dir, 'main.jot') + ' from ' + example + '.')
}

function query(command: string, args: string[]): string | null {
  try {
    return execFileSync(command, args, {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000, windowsHide: true,
    }).trim() || null
  } catch { return null }
}

/** Report installed requirements without downloading a toolchain or running an app. */
export function doctor(args: string[]) {
  const { values } = parseArgs({ args, options: { json: { type: 'boolean' } } })
  const rustc = query('rustc', ['--version'])
  const cargo = query('cargo', ['--version'])
  const sysroot = rustc && query('rustc', ['--print', 'sysroot'])
  const targets: string[] = []
  if (sysroot) {
    const root = join(sysroot, 'lib/rustlib')
    if (existsSync(root)) {
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        const lib = join(root, entry.name, 'lib')
        if (entry.isDirectory() && existsSync(lib) && readdirSync(lib).some(n => /^libstd-.*\.rlib$/.test(n))) {
          targets.push(entry.name)
        }
      }
    }
  }
  const bundled = ['Cargo.lock', 'runtime/Cargo.toml', 'runtime/src/lib.rs', 'host/dom.mjs', 'host/wasm.mjs', 'host/jotkit.h', 'host/theme.css']
    .every(f => existsSync(join(kitRoot, f)))
  const vendored = existsSync(join(kitRoot, '.offline-kit')) && existsSync(join(kitRoot, 'vendor'))
  const info = { node: process.version, platform: process.platform, architecture: process.arch, rustc, cargo, bundled, vendored, targets: targets.sort() }
  if (values.json) console.log(JSON.stringify(info, null, 2))
  else {
    console.log('Jot 0.6 preview · ' + info.platform + ' ' + info.architecture + ' · Node ' + info.node)
    console.log('JotKit sources ' + (bundled ? 'present' : 'missing'))
    if (vendored) console.log('Rust dependencies bundled for offline use.')
    console.log(rustc ?? 'Missing rustc. Install a stable Rust toolchain to build locally.')
    console.log(cargo ?? 'Missing Cargo. A local app build needs Cargo.')
    if (targets.length) console.log('Rust standard libraries\n  ' + targets.join('\n  '))
    if (rustc && !targets.includes('wasm32-unknown-unknown')) console.log('Web builds need the wasm32-unknown-unknown target.')
    console.log('Platform SDKs, linkers and devices are outside this check.')
  }
  if (!bundled || !rustc || !cargo) process.exitCode = 1
}
