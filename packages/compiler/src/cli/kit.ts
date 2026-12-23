import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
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
    example: { type: 'string' }, template: { type: 'string' }, list: { type: 'boolean' },
    'dry-run': { type: 'boolean' },
  } })
  const starters = available()
  const examples = [...starters.keys()].sort()
  if (values.list) {
    if (args.length !== 1) throw new Error('Use init --list alone to list examples.')
    console.log(examples.join('\n'))
    return
  }
  if (positionals.length !== 1 || !positionals[0]?.trim()) {
    throw new Error('Use init <folder> or init . here. For guided setup run the standalone jot init command.')
  }
  if (values.example !== undefined && values.template !== undefined) {
    throw new Error('Choose one --template or --example.')
  }
  const dir = resolve(positionals[0])
  const example = values.example
  const template = values.template ?? 'app'
  if (example !== undefined && !starters.has(example)) throw new Error('Choose --example ' + examples.join(', ') + '.')
  if (!['app','components','blank'].includes(template)) throw new Error('Choose --template app, components or blank.')
  const starterRoot = join(kitRoot, 'cli/starters')
  const root = example ? exampleDir : join(starterRoot,template)
  const entry = example ? starters.get(example)! : join(root,'main.jot')
  const source = formatJot(readFileSync(entry, 'utf8')).source
  const project = resolveProject(join(exampleDir, 'counter.jot'))
  const result = compileLocal(source, scriptSettings(entry, { ...project, root }))
  if (!result.rust) throw new Error('The selected starter is incompatible with this compiler.')
  const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false })
  const folder = stat(dir)
  if (folder && !folder.isDirectory()) throw new Error('Choose a regular project directory.')
  for (const config of ['jotkit.json','jot.config.json','jotl.config.jot']) {
    if (stat(join(dir,config))) throw new Error('Keep existing settings. Use standalone jot init to check the project.')
  }
  const files = new Map<string,string>()
  files.set('jotkit.jd', starterManifest('local', { strict: true, appId:'app-' + randomUUID() }))
  files.set('main.jot', source)
  for (const file of result.dependencies) {
    const path = relative(root,file)
    const text = readFileSync(file, 'utf8')
    files.set(path, path.endsWith('.jot') ? formatJot(text).source : text)
  }
  if (!example) {
    const blank = template === 'blank'
    const test = blank ? 'screen.test.jd' : 'checklist.test.jd'
    files.set(join('tests',test),readFileSync(join(blank ? root : starterRoot,test),'utf8'))
  }
  if (!stat(join(dir,'.gitignore'))) files.set('.gitignore', '/build/\n')
  const guide = ['README.md','JOT-START.md'].find(name=>!stat(join(dir,name)))
  if (guide) files.set(guide, [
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
  for (const path of files.keys()) {
    let parent = dir
    const segments = path.split(sep)
    if (segments.includes('..') || resolve(dir,path) !== join(dir,path)) throw new Error('Invalid starter path.')
    for (const segment of segments.slice(0,-1)) {
      parent = join(parent,segment)
      const status = stat(parent)
      if (status && !status.isDirectory()) throw new Error('Choose a regular project directory.')
    }
    if (stat(join(dir,path))) throw new Error('Already exists: ' + path + '. Use standalone jot init to check the project.')
  }
  if (values['dry-run']) {
    for (const path of files.keys()) console.log('+ ' + join(dir,path))
    return
  }
  for (const [path,content] of files) {
    mkdirSync(dirname(join(dir,path)),{recursive:true})
    writeFileSync(join(dir,path),content,{flag:'wx'})
  }
  console.log('Created ' + join(dir, 'main.jot') + ' from ' + (example ?? template) + '.')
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
