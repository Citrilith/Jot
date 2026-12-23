import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join, relative, resolve } from 'node:path'
import { kitRoot } from './kit'
import { appleSettings, buildApple } from './apple'
import { parseArgs } from 'node:util'
import { compileLocal } from '../jotscript'
import { projectSettings, resolveProject, scriptSettings } from '../project'
import { DiagnosticBag, formatDiagnostic } from '../v05/diagnostics'
import { parseFile } from '../v05/parser'
import { SourceText } from '../v05/source'

const runtime = join(kitRoot, 'runtime')
const read = (file: string) => readFileSync(file, 'utf8')
const marker = '.jotkit-generated'
const targets = ['native', 'library', 'static', 'wasm', 'web', 'rust', 'all', 'ios', 'ios-sim', 'android', 'mac-app', 'ios-sim-app'] as const
type BuildTarget = typeof targets[number]
const mobile: Partial<Record<BuildTarget, Record<string, string>>> = {
  ios: { arm64: 'aarch64-apple-ios' },
  'ios-sim': { arm64: 'aarch64-apple-ios-sim', x86_64: 'x86_64-apple-ios' },
  android: { arm64: 'aarch64-linux-android', armv7: 'armv7-linux-androideabi', x86_64: 'x86_64-linux-android', x86: 'i686-linux-android' },
}

function output(dir: string, name: string): string {
  const file = join(dir, name)
  const stats = lstatSync(file, { throwIfNoEntry: false })
  if (stats && (!stats.isFile() || stats.nlink > 1)) throw new Error(`Refusing to replace ${file}.`)
  return file
}

/** A single portable HTML file. No development server, external script or network required. */
function web(dir: string, title: string, persist: boolean) {
  const host = (file: string) => read(join(runtime, '..', 'host', file))
  const bytes = readFileSync(join(dir, 'screen.wasm')).toString('base64')
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
*{box-sizing:border-box}
body{margin:0;min-height:100svh;display:grid;place-items:center;padding:clamp(16px,4vw,44px);background:var(--paper)}
main{width:min(100%,460px);background:var(--raised);box-shadow:var(--shadow);border:1px solid var(--rim);border-radius:24px;padding:clamp(20px,5vw,36px)}
#notice{font:14px system-ui;color:var(--warning-ink)}
${host('theme.css')}
</style>
</head>
<body><main><div id="app"></div><div id="storage-notice" role="status"></div><div id="notice" role="status"></div></main>
<script type="module">
${host('wasm.mjs')}
${host('dom.mjs')}
systemTheme()
const notice = document.querySelector('#notice')
const unavailable = (_, issue) => { document.querySelector('#storage-notice').textContent = issue.message }
const storage = ${persist} ? 'local' : undefined
try {
  const bytes = Uint8Array.from(atob('${bytes}'), char => char.charCodeAt(0))
  const send = await openModel(bytes)
  mount(document.querySelector('#app'), send, {
    paletteRoot: document.documentElement, storage, storageKey: 'jotkit:' + location.pathname, onStorageError: unavailable,
    onEffect: effect => { notice.textContent = 'A host adapter is required for ' + effect.action + '.' },
  })
} catch (error) { notice.textContent = error.message }
</script>
</body></html>\n`
  writeFileSync(output(dir, 'index.html'), html, 'utf8')
}

/** Generated crates have an independent workspace. Rebuilds touch only known generated files. */
function writeCrate(dir: string, name: string, sourcePath: string, rust: string, features: string[]) {
  if (!existsSync(join(runtime, 'Cargo.toml'))) throw new Error('The JotKit runtime is missing. Rebuild the CLI or restore the bundled jotkit directory.')
  const manifest = join(dir, marker)
  if (existsSync(dir) && (lstatSync(dir).isSymbolicLink() || !existsSync(manifest) || read(manifest) !== sourcePath)) {
    throw new Error(`Choose an unused output directory. ${dir} belongs to another build or contains existing files.`)
  }
  mkdirSync(dir, { recursive: true })
  const write = (path: string, text: string) => {
    writeFileSync(output(dir, path), text, 'utf8')
  }
  write(marker, sourcePath)
  const path = relative(dir, runtime).replaceAll('\\', '/')
  write('Cargo.toml', `[package]
name = "${name}"
edition = "2021"
version = "0.0.0"
publish = false

[workspace]

[lib]
path = "bridge.rs"
crate-type = ["rlib", "cdylib"]

[[bin]]
name = "${name}"
path = "main.rs"

[dependencies]
jotkit = { path = ${JSON.stringify(path)}, features = ${JSON.stringify(features)} }
`)
  write('screen.rs', rust)
  write('bridge.rs', 'mod screen;\npub use screen::Screen;\njotkit::export_model!(Screen);\n')
  write('main.rs', `fn main() -> std::io::Result<()> { jotkit::run_stdio::<${name}::Screen>() }\n`)
  if (!existsSync(output(dir, 'Cargo.lock'))) write('Cargo.lock', read(join(runtime, '..', 'Cargo.lock')))
  write('jotkit.h', read(join(runtime, '..', 'host', 'jotkit.h')))
}

function build(dir: string, name: string, target: BuildTarget, release: boolean, offline: boolean, triple?: string) {
  if (target === 'rust') return
  const base = ['build', '--quiet', '--manifest-path', join(dir, 'Cargo.toml')]
  if (offline) base.push('--offline')
  // A portable developer kit may include a locked Cargo source directory.
  // Resolve it from the kit so builds also work outside its own directory.
  const vendor = join(kitRoot, 'vendor')
  if (existsSync(join(kitRoot, '.offline-kit')) && existsSync(vendor)) {
    base.push('--config', 'source.crates-io.replace-with="jotkit-vendor"',
      '--config', 'source.jotkit-vendor.directory=' + JSON.stringify(vendor.replaceAll('\\', '/')))
  }
  if (release) base.push('--release')
  const profile = release ? 'release' : 'debug'
  const cache = process.env.CARGO_TARGET_DIR ? resolve(process.env.CARGO_TARGET_DIR) : join(dir, 'target')
  base.push('--target-dir', cache)
  if (triple || target === 'static') {
    const targetArgs = triple ? ['--target', triple] : []
    execFileSync('cargo', ['rustc', ...base.slice(1), '--lib', ...targetArgs, '--crate-type', 'staticlib'], { stdio: 'inherit' })
    const folder = join(cache, triple ?? '', profile)
    const msvc = !triple && process.platform === 'win32' && existsSync(join(folder, name + '.lib'))
    const archive = msvc ? name + '.lib' : 'lib' + name + '.a'
    const filename = triple ? 'lib' + name + '-' + triple + '.a' : archive
    copyFileSync(join(folder, archive), output(dir, filename))
    return join(dir, filename)
  }
  if (target === 'all' || target === 'native' || target === 'library') {
    const runner = target !== 'library'
    execFileSync('cargo', [...base, '--lib', ...(runner ? ['--bin', name] : [])], { stdio: 'inherit' })
    const win = process.platform === 'win32'
    const lib = win ? name + '.dll' : 'lib' + name + (process.platform === 'darwin' ? '.dylib' : '.so')
    copyFileSync(join(cache, profile, lib), output(dir, lib))
    if (runner) {
      const suffix = win ? '.exe' : ''
      copyFileSync(join(cache, profile, name + suffix), output(dir, 'native' + suffix))
    }
  }
  if (target === 'all' || target === 'wasm' || target === 'web') {
    const wasm = 'wasm32-unknown-unknown'
    execFileSync('cargo', [...base, '--lib', '--target', wasm], { stdio: 'inherit' })
    copyFileSync(join(cache, wasm, profile, name + '.wasm'), output(dir, 'screen.wasm'))
  }
}

export function runLocal(args: string[], preview = false, watch?: (file: string) => void) {
  const { values, positionals } = parseArgs({
    args, allowPositionals: true,
    options: {
      target: { type: 'string', short: 't' }, 'out-dir': { type: 'string', short: 'o' },
      'app-name': { type: 'string' }, arch: { type: 'string' }, release: { type: 'boolean' }, offline: { type: 'boolean' }, persist: { type: 'boolean' },
      skeletons: { type: 'boolean' },
    },
  })
  const input = positionals[0]
  if (!input || positionals.length !== 1 || !input.endsWith('.jot')) throw new Error('Provide one .jot file to build.')
  const target = targets.find(t => t === (values.target ?? 'native'))
  if (!target) throw new Error('Choose --target ' + targets.join(', ') + '.')
  const appTarget = target === 'mac-app' || target === 'ios-sim-app' ? target : undefined
  const backend = target === 'mac-app' ? 'static' : target === 'ios-sim-app' ? 'ios-sim' : target
  const architectures = mobile[backend]
  if (values.arch && !architectures) throw new Error('--arch applies to ios, ios-sim, ios-sim-app and android.')
  const arch = values.arch ?? (appTarget && process.arch === 'x64' ? 'x86_64' : 'arm64')
  if (architectures && !Object.hasOwn(architectures, arch)) {
    throw new Error(`For ${target}, choose --arch ${Object.keys(architectures).join(', ')}.`)
  }
  if (values.persist && !appTarget && target !== 'web' && target !== 'all') throw new Error('--persist applies to web and Apple app builds.')
  if (values['app-name'] !== undefined && !appTarget) throw new Error('--app-name applies to Apple app builds.')
  const path = resolve(input)
  const project = resolveProject(path)
  if (project.manifest && (project.edition !== '0.6' || project.profile !== 'local')) {
    throw new Error('This project has not enabled the local Jot 0.6 profile for this file.')
  }
  const title = basename(input, '.jot')
  if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(title)) throw new Error('Choose a simple file name starting with a letter or underscore.')
  const name = 'jot_' + title.replaceAll('-', '_').toLowerCase()
  const app = appTarget && appleSettings(appTarget, path, title, values['app-name'], arch, !!values.release, !!values.persist)
  if (app && process.platform !== 'darwin') throw new Error('Apple app builds require macOS, Xcode and Swift 6.')
  const src = read(path)
  // Only an in-memory development session may carry its model across a
  // markup edit. Production snapshots remain scoped to the full source.
  const fingerprint = (code: string, file: string) => preview && file.endsWith('.jot')
    ? parseFile(new SourceText(code, '0.6'), new DiagnosticBag()).script?.body?.source ?? '' : code
  const identity = fingerprint(src, path)
  const result = compileLocal(src, {
    ...scriptSettings(path, project, watch),
    skeletons: values.skeletons,
    bridge: false,
    schema(dependencies) {
      const data = dependencies.length ? JSON.stringify([identity, ...dependencies.map(d => fingerprint(d.source, d.file))]) : identity
      return name + '-' + createHash('sha256').update(data).digest('hex').slice(0, 24)
    },
    ...projectSettings(path, project),
  })
  for (const d of result.diagnostics) console.error(formatDiagnostic(d, path))
  if (!result.rust) { process.exitCode = 1; return }
  const dir = resolve(values['out-dir'] ?? join('build', title))
  writeCrate(dir, name, path, result.rust, result.features)
  const archive = build(dir, name, backend, Boolean(values.release), Boolean(values.offline), architectures?.[arch])
  if (app && archive) buildApple(dir, archive, app)
  if (target === 'web' || target === 'all') web(dir, title, Boolean(values.persist))
  console.log(`Built ${target} in ${dir}`)
}
