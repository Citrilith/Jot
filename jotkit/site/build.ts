/** Release tooling. The site itself is a Jot screen compiled by the native
 * executable. Bun packages its host adapters and editor into one static file. */
import { join, resolve } from 'node:path'
import { mkdirSync } from 'node:fs'
import { compileExample } from '../../packages/compiler/src/jotscript'
import { art } from './icons'
import { walkIcons } from './walks/icons'
import { library } from './assets'

const luma = await library()

const here = import.meta.dir
const file = (name: string) => Bun.file(join(here, name))
const read = (name: string) => file(name).text()
const kit = resolve(here, '..')
const target = process.env.CARGO_TARGET_DIR || join(kit, 'cli/target')
const wasm = process.env.JOT_PLAY_WASM || join(kit, 'play/target/wasm32-unknown-unknown/release/jot_play.wasm')
const executable = process.env.JOT || join(target, 'release', process.platform === 'win32' ? 'jot.exe' : 'jot')
const folder = join(kit, 'build/landing')
const packageDir = join(kit, 'build/site')
mkdirSync(packageDir, { recursive: true })
const encode = async (path: string) => Buffer.from(await Bun.file(path).arrayBuffer()).toString('base64')
const scripts = async (name: string) => {
  const bundle = await Bun.build({ target:'browser', format:'iife', entrypoints:[join(here, name)], minify:true })
  if (!bundle.success || bundle.outputs.length !== 1) throw new Error(bundle.logs.join('\n'))
  return (await bundle.outputs[0]!.text()).replace(/<\/script/gi, '<\\/script')
}
const page = (title: string, style: string, content: string, script: string, payload: string,
  description = 'Edit a Jot app and try it at phone, tablet and desktop sizes. The examples run locally in your browser.') => `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#e8eef4">
${luma.links}
<meta name="description" content="${description}">
<title>${title}</title>
<style>${art}\n${luma.foundation}\n${style}</style></head><body>
<script type="application/json" id="notices">${JSON.stringify(luma.notices).replaceAll('<','\\u003c')}</script>
${content}
<noscript>Enable JavaScript and WebAssembly to run this Jot app.</noscript>
<script type="application/json" id="payload">${payload}</script><script>${script}</script>
</body></html>\n`
const demo = await read('../host/theme.css') + '\n' + await read('demo.css') + '\n' + await read('apps.css')
const standalone = page('Jot app', '*{box-sizing:border-box}body{margin:0}#app{min-height:100svh;padding:calc(22px + env(safe-area-inset-top)) 22px calc(22px + env(safe-area-inset-bottom))}' + demo,
  '<div class="demo" id="app"></div>', await scripts('standalone.mjs'), '/*PAYLOAD*/')
const samples: Record<string,string> = {}
for (const name of ['water','market','registration','pairs','launch']) {
  const source = await read((name === 'water' ? '' : '../examples/') + name + '.jot')
  const { program, diagnostics } = compileExample(source)
  if (!program) throw new Error(JSON.stringify(diagnostics))
  samples[name] = source
}
// Components use the same editor and Rust engine with their own Jot shell.
// Include the entire page in the lessons so both run under file:// offline.
const controls: Record<string,string> = {}
for (const name of ["carousel","accordion","disclosure","breadcrumbs","tabs","pagination","popover","drawer","dialog","toast","tooltip","drag"]) {
  const source = await read('../examples/ui/'+name+'.jot')
  const { program, diagnostics } = compileExample(source)
  if (!program) throw new Error(name+' '+JSON.stringify(diagnostics))
  controls[name] = source
}
const theme = [await read('palette.css'),await read('shell.css')].join('\n')
const editor = await read('editor.css')
const worker = await scripts('worker.ts')
const engine = await encode(wasm)
const scenes = await Promise.all(['cove','ridge','dunes'].map(async name =>
  `.demo :is([data-part="${name}"],[data-thumbnail="${name}"]){--landscape:url("data:image/svg+xml;base64,${await encode(join(here,'walks',name+'.svg'))}")}`))
const ui = [await read('../host/theme.css'),walkIcons,await read('walks.css'),...scenes].join('\n')
const examplePage = page('Jot component',ui,'<div class="demo" id="app"></div>',await scripts('standalone.mjs'),'/*PAYLOAD*/')
const gallery = page('Jot Components',[theme,editor,await read('components.css')].join('\n'),
  '<div id="site"></div><div id="notice" role="status" hidden></div>', await scripts('components.mjs'),
  JSON.stringify({ site:'%%JOT_WASM%%',source:'%%JOT_SOURCE%%',samples:controls,
    worker, engine, demo:ui, page:examplePage }).replaceAll('<','\\u003c'),
  'Customize Jot components, edit their source and save a standalone app. The examples work offline.')
const galleryShell = join(kit,'build/components-shell.html')
const galleryDir = join(kit,'build/components')
await Bun.write(galleryShell,gallery)
build(join(here,'components.jot'),galleryShell,galleryDir)

const payload = { site:'%%JOT_WASM%%', source:'%%JOT_SOURCE%%', samples,
  engine, worker, page:standalone, demo, library:await encode(join(galleryDir,'index.html')),
  kit:process.env.JOT_DOWNLOAD ? await encode(process.env.JOT_DOWNLOAD) : null }
const html = page('Jot — One file. Every screen.',
  [theme,await read('keyboard.css'),await read('site.css'),editor,await read('panels.css'),await read('responsive.css'),await read('lessons.css')].join('\n'),
  '<div id="site" aria-label="Jot"></div><div id="toast" role="status" hidden></div>',await scripts('site.mjs'),
  JSON.stringify(payload).replaceAll('<','\\u003c'))
const out = join(packageDir, 'index.html')
const shell = join(kit, 'build/site-shell.html')
await Bun.write(shell, html)
function build(entry: string, template: string, directory: string) {
  const run = Bun.spawnSync([executable, 'build', entry, '--shell', template, '-o', directory,
    '--release', ...(process.env.CARGO_NET_OFFLINE === 'true' ? ['--offline'] : [])], { stdin:'ignore', stdout:'inherit', stderr:'inherit' })
  if (!run.success) throw new Error('The Jot build failed for ' + entry)
}
const project = page('Tide launch · Jot', demo + '\n' + await read('project.css'), await read('project.html'),
  await scripts('project.mjs'), JSON.stringify({ wasm:'%%JOT_WASM%%', source:'%%JOT_SOURCE%%' }),
  'Plan a launch with Jot. Tasks, team progress and undo work locally in your browser.')
const projectShell = join(kit, 'build/launch-shell.html')
await Bun.write(projectShell, project)
build(join(kit,'examples/launch.jot'), projectShell, join(kit,'build/launch-app'))
build(join(here,'index.jot'), shell, folder)
await Bun.write(out, Bun.file(join(folder, 'index.html')))
console.log(`Built ${out} (${(Bun.file(out).size / 1024).toFixed(0)} KiB)`)
