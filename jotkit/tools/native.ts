/** Stage a self-contained Rust Jot executable with its pinned offline dependencies.
 * Release tooling runs under Bun. The packaged executable has no package manager. */
import { copyFileSync, cpSync, readFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { host, badge } from '../citrilith/bundle.mjs'
import { serviceHost } from '../tests/resources/lab-host.mjs'

const root = resolve(import.meta.dir, '..')
const destination = process.argv[2]
const mvp = process.argv[3] === '--mvp'
if (!destination || process.argv.length !== (mvp ? 4 : 3)) throw new Error('Supply a new folder for the native Jot distribution.')
const out = resolve(destination)
if (existsSync(out)) throw new Error('Choose an unused release directory.')
const exe = process.platform === 'win32' ? 'jot.exe' : 'jot'
const target = process.env.CARGO_TARGET_DIR || join(root, 'cli/target')
const cli = process.env.JOT || resolve(target, 'release', exe)
const notices = join(out, 'Notices')
function copy(path: string, name: string) {
  const output = join(out, name)
  mkdirSync(dirname(output), { recursive:true })
  cpSync(path, output, { recursive:true, force:false, errorOnExist:true })
}
function run(...command: string[]) {
  const result = Bun.spawnSync(command, { stderr:'inherit', stdout:'pipe' })
  if (!result.success) throw new Error('Failed to run ' + command.join(' '))
  return result.stdout.toString('utf8').trim()
}
const shell = join(root,'build/site-shell.html')
const project = join(root,'build/launch-shell.html')
const ui = join(root,'build/components-shell.html')
if (!existsSync(cli)) throw new Error('Build jotkit/cli first.')
const sys = join(run('rustc', '--print', 'sysroot'), 'share/doc/rust')
const triple = run('rustc','-vV').match(/^host: (.+)$/m)?.[1]
if (!triple) throw new Error('Cannot determine Rust host.')
mkdirSync(out, { recursive:true })
copyFileSync(cli,join(out,exe))
copy(join(root,'../LICENSE'),'LICENSE')
copy(join(root,'citrilith/inter-license.txt'),'Notices/Inter.txt')
copy(join(root,'citrilith/icons/LICENSE.txt'),'Notices/Tabler.txt')
if (mvp) {
  if (triple !== 'aarch64-apple-darwin') throw new Error('This MVP guide targets Apple silicon Macs.')
  copy(join(root,'tools/MVP.md'),'README.md')
  run(join(out,exe),'init',join(out,'board'),'--example','launch')
  // Keep the sample's identity stable when a developer replaces the kit.
  // New user projects always get a fresh ID.
  const config = join(out,'board','jotkit.jd')
  const source = readFileSync(config, 'utf8')
  const pinned = source.replace(/^  appId: "app-[a-f0-9]+"$/m, '  appId: "jot-launch-preview-v1"')
  if (source === pinned) throw new Error('Could not pin the sample app ID.')
  writeFileSync(config, pinned)
  run(join(out,exe),'check',join(out,'board'))
  const {mkdtempSync,rmSync} = await import('node:fs')
  const scratch = mkdtempSync(join(out,'.stage-'))
  try {
    run(join(out,exe),'build',join(out,'board'),'--persist','-o',join(scratch,'app'))
    copy(join(scratch,'app/index.html'),'Launch Board.html')
  } finally { rmSync(scratch,{recursive:true,force:true}) }
} else {
  copy(join(root,'cli/README.md'),'README.md')
  copy(join(root,'cli/examples/news'),'news')
  copy(join(root,'examples'),'examples')
  copy(join(root,'../spec/CONTROLS.md'),'spec/CONTROLS.md')
  copy(join(root,'../spec/JOTSTYLE.md'),'spec/JOTSTYLE.md')
  copy(join(root,'../spec/EDITION-0.6.md'),'spec/EDITION-0.6.md')
  copy(join(root,'README.md'),'jotkit/README.md')
  const resources = 'examples/services'
  for (const file of ['api.json','jotkit.json','feed.jot','edit.jot','home.jot','settings.jot','feed.jots','conditions.jot','collections.jot','board.jot','board.jots']) {
    copy(join(root,'tests/resources',file),join(resources,file))
  }
  writeFileSync(join(out,'spec/JOTSCRIPT.md'),readFileSync(join(root,'../spec/JOTSCRIPT.md'),'utf8')
    .replaceAll('../jotkit/examples/', '../examples/')
    .replaceAll('../jotkit/tests/resources/', '../examples/services/'))
  const dom = await Bun.build({entrypoints:[join(root,'host/dom.mjs')],target:'browser',format:'esm'})
  if (!dom.success || dom.outputs.length !== 1) throw new Error(dom.logs.join('\n'))
  const adapter = readFileSync(join(root,'host/wasm.mjs'),'utf8') + '\n' + await dom.outputs[0]!.text()
  writeFileSync(join(out,resources,'host.html'), serviceHost({theme:host + '\n' + badge, adapter}))
  writeFileSync(join(out,resources,'save.html'), serviceHost({theme:host + '\n' + badge, adapter, editor:true}))
  if (existsSync(shell)) {
    copy(shell,'website/browser.html')
    if (existsSync(ui)) {
      copy(ui,'website/components.html')
      copy(join(root,'site/components.jot'),'website/components.jot')
    }
    if (existsSync(project)) copy(project,'website/launch.html')
    copy(join(root,'site/index.jot'),'website/index.jot')
    copy(join(root,'site/jotkit.json'),'website/jotkit.json')
    copy(join(root,'site/water.jot'),'website/water.jot')
  }
}
copy(join(sys,'COPYRIGHT-library.html'),'Notices/Rust-library.html')
copy(join(sys,'licenses'),'Notices/Rust-licenses')
const copied = new Set()
for (const name of ['cli','play']) {
  const manifest = join(root,name,'Cargo.toml')
  const graph = JSON.parse(run('cargo','metadata','--locked','--format-version','1','--manifest-path',manifest,'--filter-platform',triple))
  for (const pkg of graph.packages) {
    if (!pkg.source || copied.has(pkg.id)) continue
    copied.add(pkg.id)
    const src = dirname(pkg.manifest_path)
    const folder = 'Notices/' + pkg.name + '-' + pkg.version
    if (pkg.name === 'rquickjs-sys') copy(join(src,'quickjs/LICENSE'),'Notices/QuickJS.txt')
    if (['rquickjs-core','rquickjs-sys'].includes(pkg.name)) continue // covered by the rquickjs workspace license
    const files = readdirSync(src).filter(n => /^(LICENSE|COPYRIGHT|UNLICENSE|NOTICE)/i.test(n))
    if (!files.length) throw new Error('Missing license for ' + pkg.name)
    for (const f of files) copy(join(src,f),folder + '/' + f)
  }
}
if (!existsSync(join(notices,'QuickJS.txt'))) throw new Error('Missing QuickJS notice.')
if (!mvp) run('cargo','vendor','--locked','--versioned-dirs','--manifest-path',join(root,'Cargo.toml'),join(out,'vendor'))
if (!mvp) writeFileSync(join(out,'.offline-kit'),'Cargo sources match jotkit/Cargo.lock\n', { flag:'wx' })
console.log(run(join(out,exe),'--version') + ' for ' + triple + ' in ' + out)
