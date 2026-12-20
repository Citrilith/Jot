import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { spawnSync } from 'node:child_process'
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join,resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openModel } from '../host/wasm.mjs'
import { hydrate,mount } from '../host/dom.mjs'
import { imageCatalog } from '../host/images.mjs'
import { buildFixture } from './hydration-fixture.mjs'

const fixture=name=>fileURLToPath(new URL('./hydration/'+name,import.meta.url))
const manifest=fixture('images.json')
const images=JSON.parse(readFileSync(manifest,'utf8'))
const coast=images['/coast.svg']
const srcset=coast.sources.map(({src,width})=>src+' '+width+'w').join(', ')
const root=(t,html='')=>{
  const {window}=new JSDOM('<div>'+html+'</div>',{url:'https://jot.localhost/'})
  t.after(()=>window.close())
  return window.document.body.firstChild
}

test('attach to checked sources with the original node, remove and restore candidates as src changes',async t=>{
  const build=buildFixture('photos',['--images',manifest])
  assert.match(build.html,/v=1&amp;crop=sea/)
  const el=root(t,build.html)
  const image=el.querySelector('img')
  const send=await openModel(build.wasm)
  const app=hydrate(el,send,{images,ownModel:true})
  t.after(app.dispose)
  assert.equal(image,el.querySelector('img'))
  assert.equal(image.srcset,srcset)
  assert.equal(image.sizes,coast.sizes)
  el.querySelector('button').click()
  assert.equal(image,el.querySelector('img'))
  assert.equal(image.getAttribute('sizes'),null)
  assert.equal(image.getAttribute('srcset'),null)
  assert.equal(image.src,'https://jot.localhost/harbor.svg')
  el.querySelector('button').click()
  assert.equal(image.srcset,srcset)
  assert.equal(image.sizes,coast.sizes)
})

test('missing manifest or mismatched selection hints fail before hydration can change anything',async t=>{
  const build=buildFixture('photos',['--images',manifest])
  for (const key of [null,'sizes','srcset']) {
    const el=root(t,build.html)
    const img=el.querySelector('img')
    if (key) img.setAttribute(key,key==='sizes'?'1px':'/other.svg 800w')
    const send=await openModel(build.wasm)
    const before=el.innerHTML
    assert.throws(()=>hydrate(el,send,{images:key?images:undefined,ownModel:true}),/hydration mismatch/)
    assert.equal(el.innerHTML,before)
    assert.equal(el.querySelector('img'),img)
    assert.equal(el.querySelector('button').disabled,true)
  }
})

test('fresh mounts apply only known manifest URLs and offline screens get no requests',t=>{
  const send=()=>({ok:true,view:{jotl:'0.6',children:[{tag:'image',attrs:{src:'/coast.svg',alt:'Coast'}}]}})
  for (const offline of [false,true]) {
    const el=root(t)
    const app=mount(el,send,{offline,images})
    const img=el.querySelector('img')
    assert.equal(img.getAttribute('srcset'),offline?null:srcset)
    assert.equal(img.getAttribute('sizes'),offline?null:coast.sizes)
    if (offline) assert.equal(img.getAttribute('src'),null)
    app.dispose()
  }
  const el=root(t,'<p>Old page</p>')
  assert.throws(()=>mount(el,send,{images:{'/x':{sizes:'url(bad)',sources:[]}}}))
  assert.equal(el.textContent,'Old page')
})

test('host and CLI reject ambiguous URLs, candidate ordering and invalid sizes',t=>{
  const tmp=mkdtempSync(join(tmpdir(),'jot-images-'))
  t.after(()=>rmSync(tmp,{recursive:true,force:true}))
  const target=process.env.CARGO_TARGET_DIR || fileURLToPath(new URL('../cli/target',import.meta.url))
  const cli=process.env.JOT_BIN || resolve(target,'release',process.platform==='win32'?'jot.exe':'jot')
  const file=join(tmp,'page.jot'),catalog=join(tmp,'catalog.json')
  const setProfile=profile=>writeFileSync(join(tmp,'jotkit.json'),JSON.stringify({edition:'0.6',profile}))
  const build=(dir,...args)=>spawnSync(cli,['build',file,'--images',catalog,'--offline','-o',join(tmp,dir),...args],{encoding:'utf8'})
  const markup='>> document:\n  !> image [src="/coast.svg" alt="Coast" loading=lazy]\n<< document\n'
  writeFileSync(file,markup)
  setProfile('document')
  const bad=[
    ...['//site/path','javascript:alert(1)','file:///private','https://user@site/path','/a b','/a,b','/a\\b','/x\n','/x#test','/x"'].map(src=>({...coast,sources:[{src,width:1}]})),
    ...['','100%','auto','url(bad)','(max-width: 400px) 50vw','(min-width: -2px) 10vw, 5px'].map(sizes=>({...coast,sizes})),
    ...[0,1.1,-4,65536].map(width=>({...coast,sources:[{src:'/x',width}]})),
    {...coast,sources:[]}, {...coast,sources:[...coast.sources].reverse()},
    {...coast,sources:[coast.sources[0],coast.sources[0]]},{...coast,extra:'ignored'},
  ]
  for (const invalid of bad) {
    const map={'/coast.svg':invalid}
    assert.throws(()=>imageCatalog(map))
    writeFileSync(catalog,JSON.stringify(map))
    assert.notEqual(build('bad','--target','html').status,0,JSON.stringify(invalid))
  }
  writeFileSync(catalog,JSON.stringify(images))
  assert.match(build('bad','--target','wasm').stderr,/--images/)
  for(const profile of ['document','local']){
    setProfile(profile)
    if(profile==='local') writeFileSync(file,'>> script:\n<< script\n'+markup)
    const result=build(profile,'--target','html')
    assert.equal(result.status,0,result.stderr)
    const el=root(t,readFileSync(join(tmp,profile,'index.html'),'utf8'))
    assert.equal(el.querySelector('img').srcset,srcset)
    assert.equal(el.querySelector('img').getAttribute('loading'),'lazy')
    assert.equal(el.querySelector('script'),null)
  }
})
