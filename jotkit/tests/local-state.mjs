import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { JSDOM } from 'jsdom'
import { hydrate } from '../host/dom.mjs'
import { openModel } from '../host/wasm.mjs'
import { buildFixture } from './hydration-fixture.mjs'

let shelf, shell
const flags = process.env.JOT_TEST_RELEASE ? ['--release'] : []
before(()=>{
  shelf = buildFixture('shelf',flags)
  shell = buildFixture('shell',flags)
})

function localRunner(t) {
  const temp = mkdtempSync(join(tmpdir(),'jot-layout-'))
  t.after(()=>rmSync(temp,{recursive:true,force:true}))
  const target = process.env.CARGO_TARGET_DIR || fileURLToPath(new URL('../cli/target',import.meta.url))
  const windows = process.platform === 'win32'
  const cli = process.env.JOT_BIN || resolve(target,'release',windows ? 'jot.exe' : 'jot')
  const file = fileURLToPath(new URL('./hydration/shelf.jot',import.meta.url))
  const out = join(temp,'shelf')
  execFileSync(cli,['build',file,'--target','native','--offline',...flags,'-o',out])
  return steps=>execFileSync(join(out,windows?'native.exe':'native'),[],{
    input:steps.map(x=>JSON.stringify(x)).join('\n')+'\n',encoding:'utf8',maxBuffer:4*1024*1024,
  }).trim().split('\n').map(x=>JSON.parse(x))
}

async function start(t,fixture) {
  const {window} = new JSDOM('<div id="app">'+fixture.html+'</div>',{url:'https://jot.localhost/'})
  const root = window.document.querySelector('#app')
  const original = [...root.querySelectorAll('*')]
  const send = await openModel(fixture.wasm)
  const steps = [], results = []
  function command(msg) {
    const reply = send(msg)
    steps.push(msg)
    results.push(structuredClone(reply))
    return reply
  }
  const app = hydrate(root,command)
  t.after(()=>{app.dispose();send.close();window.close()})
  assert.ok(original.every(el=>el.isConnected))
  return {window,root,app,steps,results,command}
}

const part = (root,name) => root.querySelector('[data-part="'+name+'"]')
const markers = row=>[...row.querySelectorAll('[data-part=marker]')]
const value = marker=>part(marker,'value').textContent

test('keyed local state, nested events, rollback and pruning agree on native and Wasm',async t=>{
  const run = localRunner(t)
  const {root,app,steps,results,command} = await start(t,shelf)
  const [spruce,alder] = root.querySelectorAll('article')
  const [first,margin] = markers(spruce)
  const [second] = markers(alder)
  const header = root.querySelector('header')
  const click = (node,name)=>part(node,name).click()
  assert.equal(header.querySelector('a').href,'https://jot.localhost/guides')
  assert.equal(part(header,'menu').getAttribute('aria-expanded'),'false')
  click(header,'menu')
  assert.equal(part(header,'menu').getAttribute('aria-expanded'),'true')
  assert.equal(header.querySelector('nav a').href,'https://jot.localhost/guides')
  click(first,'step')
  click(first,'step')
  click(margin,'step')
  assert.equal(value(first),'2 · 2 · 4')
  assert.equal(value(margin),'1 · 2 · 2')
  assert.equal(value(second),'0 · 0 · 0')
  assert.equal(part(root,'chosen').textContent,'Selection 0')
  const oldEvent = steps.at(-1)
  click(root,'duplicate')
  assert.equal(results.at(-1).error.code,'duplicate-key')
  assert.equal(root.querySelector('article'),spruce)
  assert.equal(value(first),'2 · 2 · 4')
  click(root,'reverse')
  assert.equal(root.querySelector('article'),alder)
  assert.equal(markers(spruce)[0],first)
  assert.equal(value(first),'2 · 2 · 4')
  assert.equal(command(oldEvent).error.code,'stale-event')
  assert.equal(value(second),'0 · 0 · 0')
  click(root,'factor')
  assert.equal(value(first),'2 · 4 · 4')
  click(first,'bump')
  assert.equal(value(first),'4 · 8 · 8')
  click(first,'pick')
  assert.equal(part(root,'chosen').textContent,'Selection 8')
  const before = app.value.revision
  click(first,'reject')
  assert.equal(results.at(-1).ok,false)
  assert.equal(app.value.revision,before)
  assert.equal(value(first),'4 · 8 · 8')
  click(first,'step')
  assert.equal(value(first),'5 · 10 · 10')
  click(root,'hide')
  assert.equal(markers(spruce).length,1)
  assert.equal(markers(spruce)[0],margin)
  click(root,'hide')
  assert.equal(value(markers(spruce)[0]),'0 · 0 · 0')
  assert.equal(value(markers(spruce)[1]),'1 · 2 · 2')
  assert.equal(root.querySelector('header'),header)
  assert.equal(part(header,'menu').textContent,'Close')
  const {saved} = command({op:'save'})
  assert.deepEqual(Object.keys(saved.model).sort(),['chosen','factor','stories','visible'])
  assert.ok(app.request({op:'restore',saved}).ok)
  assert.equal(header.isConnected,false)
  assert.equal(part(root,'menu').textContent,'Menu')
  assert.ok(markers(root).every(marker=>value(marker)==='0 · 0 · 0'))
  const other = await openModel(shelf.wasm)
  try { assert.deepEqual(other({op:'view'}),results[0]) } finally { other.close() }
  assert.deepEqual(run(steps),results)
})

test('host prop updates preserve the shared header and reset only the keyed page',async t=>{
  const {root,app} = await start(t,shell)
  const props = {title:'Guide',page:'guide',scale:1}
  assert.ok(app.value.needsProps)
  assert.ok(app.replaceProps(props).ok)
  const header = root.querySelector('header')
  const menu = part(header,'menu')
  menu.click()
  const [first] = markers(root)
  part(first,'step').click()
  assert.equal(value(first),'1 · 1 · 2')
  const old = app.value.revision
  assert.equal(app.replaceProps({...props,scale:'invalid'}).ok,false)
  assert.equal(app.value.revision,old)
  assert.equal(value(first),'1 · 1 · 2')
  assert.ok(app.replaceProps({...props,title:'Updated',scale:3}).ok)
  assert.equal(value(first),'1 · 3 · 2')
  assert.equal(header.querySelector('h1').textContent,'Updated')
  assert.equal(app.replaceProps(props,old).ok,false)
  assert.ok(app.replaceProps({title:'Stories',page:'stories',scale:4}).ok)
  assert.equal(root.querySelector('header'),header)
  assert.equal(header.querySelector('h1').textContent,'Stories')
  assert.equal(part(header,'menu'),menu)
  assert.equal(menu.textContent,'Close')
  assert.equal(first.isConnected,false)
  assert.equal(value(markers(root)[0]),'0 · 0 · 0')
  assert.ok(app.replaceProps(props).ok)
  assert.equal(value(markers(root)[0]),'0 · 0 · 0')
})
