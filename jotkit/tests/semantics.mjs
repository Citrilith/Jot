import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { JSDOM } from 'jsdom'
import { hydrate, mount } from '../host/dom.mjs'
import { openModel } from '../host/wasm.mjs'
import { buildFixture } from './hydration-fixture.mjs'

const page = (t,html='')=>{
  const {window} = new JSDOM('<div id="one">'+html+'</div><div id="two"></div>',{url:'https://jot.localhost/'})
  t.after(()=>window.close())
  return window.document
}

test('native references, image hints and field descriptions survive startup and track conditional targets',async t=>{
  const files = buildFixture('semantics')
  const doc=page(t,files.html), root=doc.querySelector('#one')
  const q=sel=>root.querySelector(sel)
  const search=q('input[type=search]'), button=q('button'), hero=q('img')
  function initial() {
    assert.equal(q('main').getAttribute('aria-labelledby'),'title')
    assert.equal(q('main').getAttribute('aria-describedby'),'summary')
    assert.equal(q('a').getAttribute('aria-current'),'page')
    assert.equal(q('a').hash,'#guide')
    assert.equal(q('[role=radiogroup]').getAttribute('aria-labelledby'),'title')
    assert.equal(search.getAttribute('aria-describedby'),'summary '+search.id+'-help')
    assert.equal(button.getAttribute('aria-expanded'),'false')
    assert.ok(!button.hasAttribute('aria-controls'))
    assert.deepEqual(['loading','decoding','fetchpriority','width','height'].map(k=>hero.getAttribute(k)),
      ['lazy','async','low','480','320'])
  }
  initial()
  const app=hydrate(root,await openModel(files.wasm),{ownModel:true})
  t.after(()=>app.dispose())
  initial()
  assert.equal(q('img'),hero)
  assert.equal(q('input[type=search]'),search)
  button.click()
  assert.equal(button.getAttribute('aria-expanded'),'true')
  assert.equal(button.getAttribute('aria-controls'),'panel')
  assert.equal(q('#panel').getAttribute('aria-atomic'),'true')
  assert.equal(q('#panel').getAttribute('aria-busy'),'false')
  button.click()
  initial()
})

test('multiple mounts own independent targets and compose tooltip IDs with authored descriptions',t=>{
  const doc=page(t)
  const items = [
    {tag:'heading',attrs:{id:'name'},content:['Site']},
    {tag:'text',attrs:{id:'hint'},content:['Hint']},
    {tag:'link',attrs:{url:'#name'},content:['Up']},
    {tag:'button',aria:{describedby:'hint missing',controls:'repeated',labelledby:'name'},
      attrs:{tooltip:'More detail','tooltip.delay':0},content:['Go'],on:{press:{action:'test',event:0}}},
    ...[1,2].map(key=>({tag:'section',attrs:{id:'repeated',key},children:[]})),
  ]
  for (const root of doc.body.children) {
    const app = mount(root,()=>({ok:true,revision:0,view:{children:items}}))
    t.after(()=>app.dispose())
    const button = root.querySelector('button'), hint=root.querySelector('[data-id=hint]').id
    const title = root.querySelector('[data-id=name]')
    assert.equal(doc.getElementById(hint),root.querySelector('[data-id=hint]'))
    assert.equal(doc.getElementById(button.getAttribute('aria-labelledby')),title)
    assert.equal(root.querySelector('a').hash,'#'+title.id)
    assert.ok(!button.hasAttribute('aria-controls'))
    assert.equal(button.getAttribute('aria-describedby'),hint)
    button.focus()
    const tooltip=root.querySelector('[role=tooltip]')
    assert.ok(tooltip)
    assert.equal(button.getAttribute('aria-describedby'),hint+' '+tooltip.id)
    app.resize()
    assert.equal(button.getAttribute('aria-describedby'),hint+' '+tooltip.id)
    doc.defaultView.dispatchEvent(new doc.defaultView.KeyboardEvent('keydown',{key:'Escape'}))
    assert.equal(button.getAttribute('aria-describedby'),hint)
  }
  const all=[...doc.querySelectorAll('[id]')].map(el=>el.id)
  assert.equal(new Set(all).size,all.length)
})

test('the document renderer publishes literal fragments and semantic attributes without script', t=>{
  const tmp=mkdtempSync(join(tmpdir(),'jot-doc-'))
  t.after(()=>rmSync(tmp,{recursive:true,force:true}))
  const target = process.env.CARGO_TARGET_DIR || fileURLToPath(new URL('../cli/target',import.meta.url))
  const cli = process.env.JOT_BIN || resolve(target,'release',process.platform === 'win32' ? 'jot.exe' : 'jot')
  writeFileSync(join(tmp,'jotkit.json'),JSON.stringify({edition:'0.6',profile:'document'}))
  writeFileSync(join(tmp,'main.jot'),`>> document:
  > nav [aria.label="Library"]:
    > link [url="#story" aria.current=page]: Read <
  < nav
  > section [id="story" aria.labelledby="heading" aria.describedby="summary"]:
    > heading.1 [id="heading"]: Reader <
    > text [id="summary"]: Two chapters <
    !> image [src="/story.webp" alt="Forest" width=240px height=120px loading=lazy]
  < section
<< document
`)
  execFileSync(cli,['build',tmp,'--target','html','--offline','-o',join(tmp,'assets')])
  const html=readFileSync(join(tmp,'assets/index.html'),'utf8')
  const {window}=new JSDOM(html)
  t.after(()=>window.close())
  const doc=window.document
  assert.equal(doc.querySelector('a').getAttribute('aria-current'),'page')
  assert.equal(doc.querySelector('#story').getAttribute('aria-labelledby'),'heading')
  assert.equal(doc.querySelector('#story').getAttribute('aria-describedby'),'summary')
  assert.equal(doc.querySelector('img').getAttribute('loading'),'lazy')
  assert.ok(!doc.querySelector('script'))
})
