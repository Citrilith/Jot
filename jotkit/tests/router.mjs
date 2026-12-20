import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { JSDOM } from 'jsdom'
import { attachRouter, routeTable } from '../host/router.mjs'
import { hydrate } from '../host/dom.mjs'
import { openModel } from '../host/wasm.mjs'
import { buildFixture } from './hydration-fixture.mjs'

const definitions = [
  {path:'/',name:'home'},
  {path:'/guides',name:'index',children:[
    {path:':slug',name:'guide',children:[{path:'notes/:note',name:'note'}]},
    {path:'recent',name:'recent'},
  ]},
]
const path = name=>fileURLToPath(new URL('./hydration/'+name,import.meta.url))
const props = JSON.parse(readFileSync(path('route-props.json')))
const flags = ['--props',path('route-props.json'),'--page-meta',path('route-meta.json')]

test('nested route matching decodes once, prefers literal paths and refuses ambiguous input',()=>{
  const match = routeTable(definitions)
  assert.equal(match('/').name,'home')
  assert.equal(match('/guides/').name,'index')
  assert.equal(match('/guides/recent').name,'recent')
  assert.deepEqual(match('/guides/caf%C3%A9/notes/a+b'),{name:'note',params:{slug:'café',note:'a+b'}})
  assert.deepEqual(match('/guides/%252F').params,{slug:'%2F'})
  for (const invalid of ['','//','/guides//','/guides/.','/guides/%2e%2E','/guides/%2f','/guides/%5c','/guides/%00','/guides/%','/else']) {
    assert.equal(match(invalid),undefined,invalid)
  }
  for (const invalid of [
    [{path:'/a/:slug',name:'a'},{path:'/a/:other',name:'b'}],
    [{path:'/a/:slug',name:'a',children:[{path:':slug',name:'b'}]}],
    [{path:'a',name:'a'}], [{path:'/a',name:'a',children:[{path:'/b',name:'b'}]}],
    [{path:'/',name:'a'},{path:'/b',name:'a'}], [{path:'/guides//a',name:'x'}],
  ]) assert.throws(()=>routeTable(invalid))
})

test('first prop delivery can adopt an early draft exactly once, later prop changes cannot',async t=>{
  const build = buildFixture('route-note',flags)
  const {root,win} = setup(t,build.html)
  const field = root.querySelector('textarea')
  field.value = 'On the coast'
  field.focus()
  field.setSelectionRange(2,6,'backward')
  const send = await openModel(build.wasm)
  t.after(send.close)
  const calls = []
  const app = hydrate(root,operation=>{calls.push(operation);return send(operation)},{props})
  assert.deepEqual(calls.map(m=>m.op),['props','adopt'])
  assert.equal(calls[1].revision,1)
  assert.equal(app.value.revision,2)
  assert.equal(win.document.activeElement,field)
  assert.equal(field.value,'On the coast')
  assert.deepEqual([field.selectionStart,field.selectionEnd,field.selectionDirection],[2,6,'backward'])
  assert.equal(root.querySelector('[data-part=draft]').textContent,field.value)
  assert.equal(root.querySelector('[data-part=count]').textContent,'Saves 0')
  assert.equal(send({...calls[1],revision:2}).error.code,'invalid-adoption')
  assert.equal(app.replaceProps({...props,title:'Changed'}).ok,true)
  assert.equal(send({...calls[1],revision:3}).error.code,'invalid-adoption')
  assert.equal(field.value,'On the coast')
  app.dispose()
  const second = await openModel(build.wasm)
  try {
    assert.ok(second(calls[0]).ok)
    assert.ok(second({...calls[0],revision:1}).ok)
    assert.equal(second({...calls[1],revision:2}).error.code,'invalid-adoption')
  } finally { second.close() }
})

function setup(t, markup='<header></header><main id="guide"></main>') {
  const {window:win} = new JSDOM('<!doctype html><html lang="en"><head><title>Start</title></head><body><div id="app">'+markup+'</div></body></html>',{url:'https://jot.localhost/guides/clouds'})
  const root = win.document.querySelector('#app')
  win.scrollTo = ()=>{}
  win.HTMLElement.prototype.scrollIntoView = ()=>{}
  win.history.replaceState({unrelated:1},'')
  t.after(()=>win.close())
  return {win,root}
}

test('native route inputs and metadata hydrate at the same revision and retain a shared layout',async t=>{
  const build = buildFixture('route',flags)
  const {root,win} = setup(t,build.html)
  const nodes = [...root.querySelectorAll('*')]
  const send = await openModel(build.wasm)
  const app = hydrate(root,send,{props,ownModel:true})
  assert.equal(app.value.revision,1)
  assert.ok(nodes.every(e=>e.isConnected))
  assert.equal(root.querySelector('#story').textContent,props.title)
  assert.equal(root.querySelector('main p').textContent,props.body)
  assert.equal(root.querySelector('script'),null)
  const menu = root.querySelector('button')
  menu.click()
  let loads=0
  const router = attachRouter(root,{routes:definitions,app,load({params}) {
    loads++
    return {props:{...props,title:params.slug,page:params.slug},meta:{title:'Reading '+params.slug,lang:'fr'}}
  }})
  try {
    assert.equal(loads,0)
    assert.equal(await router.navigate('/guides/stars'),true)
    assert.equal(loads,1)
    assert.equal(root.querySelector('#story').textContent,'stars')
    assert.equal(root.querySelector('button'),menu)
    assert.equal(menu.textContent,'Close')
    assert.equal(win.document.title,'Reading stars')
    assert.equal(win.document.documentElement.lang,'fr')
    assert.equal(win.location.pathname,'/guides/stars')
  } finally { router.dispose();app.dispose() }
})

test('a different route or rejected typed input leaves the prerendered links intact',async t=>{
  const build = buildFixture('route',flags)
  const {root} = setup(t,build.html)
  const before = root.innerHTML
  for (const candidate of [undefined,{...props,title:'Different'},{page:1}]) {
    const send = await openModel(build.wasm)
    assert.throws(()=>hydrate(root,send,{props:candidate,ownModel:true}))
    assert.equal(root.innerHTML,before)
    assert.equal(root.querySelector('main a').getAttribute('href'),props.next)
  }
})

test('only matching unmodified local links are handled, with one history owner per window',async t=>{
  const {win,root} = setup(t)
  const calls=[]
  const opts = {routes:definitions,app:{replaceProps:()=>({ok:true})},
    load:dest=>{calls.push(dest.name);return {props:{},meta:{title:dest.name}}}}
  const router = attachRouter(root,opts)
  assert.throws(()=>attachRouter(root,opts))
  assert.equal(win.history.state.unrelated,1)
  function click(href,attributes='',init={},preempt=false) {
    root.innerHTML='<a href="'+href+'" '+attributes+'><b>Next</b></a>'
    const link=root.firstChild
    if (preempt) link.addEventListener('click',e=>e.preventDefault())
    let caught
    win.document.addEventListener('click',e=>{caught=e.defaultPrevented;e.preventDefault()},{once:true})
    link.firstChild.dispatchEvent(new win.MouseEvent('click',{bubbles:true,cancelable:true,...init}))
    return caught
  }
  for (const attr of ['download','target="_blank"','data-native','data-gallery="x"','rel="external"']) assert.equal(click('/guides',attr),false)
  for (const href of ['https://elsewhere.test/','mailto:test@example.org','javascript:void(0)','/unknown','/guides/%2F','https://user@jot.localhost/']) assert.equal(click(href),false)
  for (const key of ['metaKey','ctrlKey','shiftKey','altKey','button']) assert.equal(click('/guides','',{[key]:1}),false)
  click('/guides','',{},true)
  assert.equal(calls.length,0)
  assert.equal(click('/guides'),true)
  await Promise.resolve()
  assert.deepEqual(calls,['index'])
  assert.equal(await router.navigate('/guides#guide'),true)
  assert.deepEqual(calls,['index'])
  router.dispose()
  assert.equal(click('/guides/stars'),false)
  assert.equal(await router.navigate('/'),false)
  attachRouter(root,opts).dispose()
})

test('superseded and disposed work cannot commit; metadata and history change only after successful inputs',async t=>{
  const {win,root} = setup(t)
  const seen=[],errors=[],pending=[]
  const router = attachRouter(root,{
    routes:definitions,
    app:{replaceProps(data){seen.push(data);return {ok:data!=='invalid'}}},
    load({params,signal}) {
      const slug=params.slug
      if (slug==='slow') return new Promise(r=>pending.push({signal,finish:()=>r({props:slug,meta:{title:slug}})}))
      if (slug==='timeout') throw new Error('offline')
      const meta = slug==='first' ? {title:'<script>',image:'https://jot.localhost/photo',imageAlt:'&',canonical:'https://jot.localhost/first',description:'"quoted"',lang:'de'}
        : slug==='unsafe' ? {title:slug,canonical:'javascript:evil()'} : {title:slug}
      return {props:slug,meta}
    },
    onError:(e,r)=>errors.push([e.message,r.kind]),
  })
  const a=router.navigate('/guides/slow')
  assert.equal(await router.navigate('/guides/first'),true)
  assert.equal(pending[0].signal.aborted,true)
  pending[0].finish()
  assert.equal(await a,false)
  const {document:doc,history}=win
  assert.equal(doc.title,'<script>')
  assert.equal(doc.querySelector('script'),null)
  assert.equal(doc.querySelector('[property="og:image:alt"]').content,'&')
  assert.equal(doc.querySelector('link').href,'https://jot.localhost/first')
  const length=history.length
  for (const value of ['timeout','unsafe','invalid']) assert.equal(await router.navigate('/guides/'+value),false)
  assert.equal(errors.length,3)
  assert.equal(history.length,length)
  assert.equal(win.location.pathname,'/guides/first')
  assert.equal(doc.title,'<script>')
  assert.deepEqual(seen,['first','invalid'])
  assert.equal(await router.navigate('/guides/second',{replace:true}),true)
  assert.equal(doc.querySelector('[property="og:image"],[name="description"],[name="twitter:card"],link'),null)
  assert.equal(doc.documentElement.lang,'en')
  assert.equal(history.length,length)
  const b=router.navigate('/guides/slow')
  router.dispose()
  pending[1].finish()
  assert.equal(await b,false)
  assert.equal(pending[1].signal.aborted,true)
  assert.deepEqual(seen,['first','invalid','second'])
})

test('standalone web and static builds escape metadata and public props, invalid inputs fail before writing a new page',t=>{
  const temp = mkdtempSync(join(tmpdir(),'jot-route-'))
  t.after(()=>rmSync(temp,{recursive:true,force:true}))
  const cli = process.env.JOT_BIN || resolve(process.env.CARGO_TARGET_DIR || fileURLToPath(new URL('../cli/target',import.meta.url)),'release',process.platform==='win32'?'jot.exe':'jot')
  const build = (file,args)=>spawnSync(cli,['build',file,'--offline','-o',join(temp,'dist'),...args],{encoding:'utf8'})
  const entry=path('route.jot')
  const result=build(entry,['--target','web','--prerender','--report',...flags])
  assert.equal(result.status,0,result.stderr)
  const html=()=>readFileSync(join(temp,'dist/index.html'),'utf8')
  const page=html()
  assert.ok(page.includes(readFileSync(join(temp,'dist/head.html'),'utf8')))
  assert.ok(page.includes('<html lang="en-GB">'))
  const {window:win}=new JSDOM(page)
  assert.equal(win.document.title,'Clouds & coastlines | Field notes')
  assert.equal(win.document.querySelector('meta[name=description]').content,'Field guides & essays')
  assert.equal(win.document.querySelectorAll('script').length,1)
  assert.equal(win.document.querySelector('meta[property="og:image:alt"]').content,'A cloud above the "bay"')
  win.close()
  const bad=join(temp,'bad.json')
  for (const [value,args,pattern] of [
    ['[]',['--target','web','--prerender','--props',bad],/JSON object/],
    ['{}',['--prerender','--props',bad],/Cannot prerender/],
    ['{}',['--target','wasm','--props',bad],/--prerender/],
    ['{"canonical":"javascript:bad()"}',['--prerender','--props',flags[1],'--page-meta',bad],/HTTP/],
  ]) {
    writeFileSync(bad,value)
    const out=build(entry,args)
    assert.notEqual(out.status,0)
    assert.match(out.stderr,pattern)
    assert.equal(html(),page)
  }
  const source=join(temp,'reader.jot')
  writeFileSync(source,'>> props:\n  title: String\n  page: String\n  body: String\n  next: String\n<< props\n>> document:\n  > heading.1: &title <\n  > text: &body <\n  > link [url=&next]: &page <\n<< document\n')
  const plain = spawnSync(cli,['build',source,'--target','html','--offline',...flags,'-o',join(temp,'plain')],{encoding:'utf8'})
  assert.equal(plain.status,0,plain.stderr)
  const staticHtml = readFileSync(join(temp,'plain/index.html'),'utf8')
  assert.match(staticHtml,/<h1[^>]*>Clouds &amp; coastlines<\/h1>/)
  assert.ok(!staticHtml.includes('<script'))
  assert.ok(!staticHtml.includes('screen.wasm'))
})
