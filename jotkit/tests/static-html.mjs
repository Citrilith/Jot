import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { JSDOM } from 'jsdom'

const directory = fileURLToPath(new URL('.', import.meta.url))
const target = process.env.CARGO_TARGET_DIR || resolve(directory,'../cli/target')
const cli = process.env.JOT_BIN || resolve(target,'release',process.platform === 'win32' ? 'jot.exe' : 'jot')

function workspace(t) {
  const temp = mkdtempSync(join(tmpdir(),'jot-static-'))
  t.after(()=>rmSync(temp,{recursive:true,force:true}))
  const log = join(temp,'commands')
  const env = {...process.env}
  // Check the build command as well as the final files. Discarding a Wasm
  // artifact after compiling it would defeat the static target.
  if (process.platform !== 'win32') {
    env.PREVIOUS_PATH = env.PATH
    env.PATH = temp + delimiter + env.PATH
    env.BUILD_LOG = log
    writeFileSync(join(temp,'cargo'), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$BUILD_LOG"\nPATH="$PREVIOUS_PATH" exec cargo "$@"\n',{mode:0o700})
  }
  return {temp,log,build(entry,out='out',flags=[],target='html') {
    return spawnSync(cli,['build',entry,'--target',target,'--offline','-o',join(temp,out),...flags],{encoding:'utf8',env})
  }}
}

test('static local HTML uses the native renderer only and needs no script to follow links or open questions', t=>{
  const {temp,log,build} = workspace(t)
  const result = build(join(directory,'hydration/gallery.jot'))
  assert.equal(result.status,0,result.stderr)
  const out = join(temp,'out')
  const page = readFileSync(join(out,'index.html'),'utf8')
  const fragment = readFileSync(join(out,'initial.html'),'utf8')
  assert.ok(page.includes(fragment))
  assert.doesNotMatch(page,/<script|data-jot-hydrate|WebAssembly|screen\.wasm/i)
  assert.ok(!existsSync(join(out,'screen.wasm')))
  const {window} = new JSDOM(page)
  t.after(()=>window.close())
  const doc = window.document
  assert.equal(doc.querySelector('[data-gallery=walks]').getAttribute('href'),'/coast.webp')
  doc.querySelector('summary').click()
  assert.ok(doc.querySelector('details').open)
  if (process.platform !== 'win32') {
    const commands = readFileSync(log,'utf8').trim().split('\n')
    assert.equal(commands.length,1)
    assert.match(commands[0],/--bin /)
    assert.doesNotMatch(commands[0],/--lib|wasm32-unknown-unknown/)
  }
})

test('static mode never quietly discards model actions, form events, or waiting host data', t=>{
  const {temp,build} = workspace(t)
  const host = join(temp,'host.jot')
  writeFileSync(host,'>> props:\n  name: String\n<< props\n>> document:\n  > text: &name <\n<< document\n')
  const cases = [
    [join(directory,'hydration/home.jot'),/cannot activate button/],
    [join(directory,'hydration/contact.jot'),/cannot activate/],
    [host,/needs complete public data/],
  ]
  for (const [i,[source,expected]] of cases.entries()) {
    const result = build(source,'case'+i)
    assert.notEqual(result.status,0)
    assert.match(result.stderr,expected)
    assert.ok(!existsSync(join(temp,'case'+i,'index.html')))
  }
})

test('an invalid static rebuild preserves the last working publication files', t=>{
  const {temp,build} = workspace(t)
  const source = join(temp,'story.jot')
  writeFileSync(source,'>> document:\n  > text: Once upon a time <\n<< document\n')
  const ok = build(source)
  assert.equal(ok.status,0,ok.stderr)
  const current = ()=>['index.html','initial.html'].map(file=>readFileSync(join(temp,'out',file),'utf8'))
  const established = current()
  writeFileSync(source,'>> document:\n  > form:\n    !> field [name="reply" label="Reply"]\n    > button [on.press=@form.submit]: Send <\n  < form\n<< document\n')
  assert.match(build(source).stderr,/cannot activate form/)
  assert.deepEqual(current(),established)
})

test('static local breakpoints compile to scoped CSS and a fluid grid without a browser runtime',t=>{
  const {temp,build} = workspace(t)
  const source = join(directory,'hydration/layout.jot')
  for (const name of ['viewport','container']) {
    const result = build(source,name,['--report',...name==='container'?['--container']:[]])
    assert.equal(result.status,0,result.stderr)
    const file = path => readFileSync(join(temp,name,path),'utf8')
    const css=file('initial.css'), fragment=file('initial.html'), page=file('index.html')
    const report = JSON.parse(file('bundle.json'))
    assert.ok(page.includes(css) && page.includes(fragment))
    assert.ok(!page.includes('<script'))
    assert.equal(css.includes('@container jot '),name==='container')
    assert.equal(css.includes('@media '),name==='viewport')
    assert.ok(css.includes('(min-width:640px)') && css.includes('(min-width:1024px)'))
    assert.ok(css.includes('font-size:1.125rem;') && css.includes('gap:24px;'))
    assert.ok(fragment.includes('minmax(min(100%,160px),1fr)'))
    assert.ok(fragment.includes('grid-auto-rows:44px;'))
    assert.ok(fragment.includes('data-part="defaults">'))
    assert.equal(report.files.find(f=>f.path==='initial.css').role,'embedded')
    assert.equal(report.pageBytes,Buffer.byteLength(page))
  }
})

test('auto chooses from the supplied public frame, compiles Wasm only when needed and keeps overrides strict', t=>{
  const {temp,log,build} = workspace(t)
  const source = join(temp,'story.jot'), props = join(temp,'values.json')
  writeFileSync(source,`>> props:
  editable: Bool
  name: String
<< props
>> script:
  state count = 0
  action add() { count += 1 }
<< script
>> document:
  > heading.1: &name <
  > disclosure [label="Read more"]:
    > text: Field notes <
  < disclosure
  ~> if (&editable):
    > section:
      > button [on.press=@add]: Add <
      > text: &count <
    < section
  <~
<< document
`)
  const dump = file=>readFileSync(join(temp,'auto',file),'utf8')
  const flags = ['--props',props,'--report']
  const render = editable => {
    writeFileSync(props,JSON.stringify({editable,name:'Cliffs <&>'}))
    const result = build(source,'auto',flags,'auto')
    assert.equal(result.status,0,result.stderr)
    const report = JSON.parse(dump('bundle.json'))
    assert.equal(report.target,'auto')
    assert.ok(dump('index.html').includes(dump('initial.html')))
    assert.match(dump('initial.html'),/Cliffs &lt;&amp;&gt;/)
    assert.ok(!existsSync(join(temp,'auto','screen.wasm')))
    assert.deepEqual(report.files.map(f=>f.path),['index.html','initial.html'])
    return report.selection
  }
  assert.equal(render(false).mode,'html')
  const first = dump('index.html')
  assert.doesNotMatch(first,/<script|data-jot-hydrate|WebAssembly/)
  assert.match(first,/<details/)
  if (process.platform!=='win32') assert.doesNotMatch(readFileSync(log,'utf8'),/--lib|wasm32-/)
  const plan = render(true)
  assert.equal(plan.mode,'hydrate')
  assert.match(plan.reason,/button/)
  assert.ok(plan.embeddedWasmBytes>0)
  assert.match(dump('index.html'),/<script type="module">/)
  assert.match(dump('initial.html'),/data-jot-hydrate/)
  assert.match(dump('initial.html'),/disabled>Add/)
  assert.match(build(source,'strict',flags).stderr,/cannot activate button/)
  assert.equal(render(false).embeddedWasmBytes,0)
  assert.equal(dump('index.html'),first)
  if (process.platform!=='win32') {
    const commands = readFileSync(log,'utf8').trim().split('\n')
    assert.equal(commands.filter(x=>x.includes('--lib')).length,1)
    assert.equal(commands.filter(x=>x.includes('--bin ')).length,4)
  }
  const missing = build(source,'auto',[],'auto')
  assert.notEqual(missing.status,0)
  assert.match(missing.stderr,/complete public data|Cannot prerender/)
  assert.equal(dump('index.html'),first)
  writeFileSync(props,'{"name":1,"editable":"yes"}')
  assert.notEqual(build(source,'auto',flags,'auto').status,0)
  assert.equal(dump('index.html'),first)
})

test('auto preserves prerender checks and does not downgrade to an empty app shell',t=>{
  const {temp,build} = workspace(t)
  const source = join(directory,'../examples/ui/tooltip.jot')
  const result=build(source,'auto',[],'auto')
  assert.notEqual(result.status,0)
  assert.match(result.stderr,/without --prerender/)
  assert.ok(!existsSync(join(temp,'auto','index.html')))
  for(const flags of [['--persist'],['--shared-host'],['--shell','shell.html'],['--prerender']]){
    const out=build(source,'invalid',flags,'auto')
    assert.notEqual(out.status,0)
    assert.match(out.stderr,new RegExp(flags[0]))
  }
})
