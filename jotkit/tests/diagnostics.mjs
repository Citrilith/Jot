import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync,mkdtempSync,rmSync } from 'node:fs'
import { join,resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { JSDOM } from 'jsdom'
import { openModel } from '../host/wasm.mjs'
import { hydrate } from '../host/dom.mjs'
import { buildFixture } from './hydration-fixture.mjs'

const path = name=>fileURLToPath(new URL('./hydration/'+name,import.meta.url))
const props = JSON.parse(readFileSync(path('route-props.json')))
const flags = ['--diagnostics','--props',path('route-props.json')]
async function mismatch(build,select,edit,expected,options={}) {
  const {window:win}=new JSDOM('<div id="root">'+build.html+'</div>',{url:'https://jot.localhost/'})
  const root=win.document.querySelector('#root')
  const owner=root.querySelector(select)
  assert.ok(owner,select)
  edit(owner)
  const before = root.innerHTML
  const send=await openModel(build.wasm)
  try {
    assert.doesNotMatch(JSON.stringify(send({op:'view'})),/_jot_position|\.jot"/)
    assert.throws(()=>hydrate(root,send,{diagnostics:build.diagnostics,...options}),error=>{
      assert.equal(error.code,'hydration-mismatch')
      assert.ok(error.path.startsWith('screen/'))
      assert.ok(error.reason)
      assert.deepEqual(error.location,expected)
      if (expected) assert.ok(error.message.endsWith('('+expected.file+':'+expected.line+':'+expected.column+')'))
      assert.doesNotMatch(error.message,/SENSITIVE|Local draft|\/Users\/|[\r\n]/)
      return true
    })
    assert.equal(root.innerHTML,before)
    assert.ok(owner.isConnected)
  } finally {send.close();win.close()}
}
function spot(file,line) {
  const src=readFileSync(path(file),'utf8').split('\n')[line-1]
  const tag=src.lastIndexOf('/> ')>=0 ? src.lastIndexOf('/> ')+3 : src.indexOf('> ')+2
  return {file:file.split('/').pop(),line,column:tag+1}
}

test('imported tags, generated paragraphs and real screen text report the nearest authored position',async()=>{
  const route=buildFixture('route',flags)
  assert.doesNotMatch(route.html,/_jot_position|Header\.jot/)
  assert.doesNotMatch(JSON.stringify(route.diagnostics),/Clouds|script>|\/Users\/|\/guides|\.\/layout/)
  for (const entry of Object.values(route.diagnostics.nodes)) assert.deepEqual(Object.keys(entry).sort(),['column','file','line'])
  await mismatch(route,'header button',el=>el.removeAttribute('disabled'),spot('layout/Header.jot',12),{props})
  await mismatch(route,'header a p',el=>el.textContent='SENSITIVE',spot('layout/Header.jot',11),{props})
  await mismatch(route,'#story',el=>el.textContent='SENSITIVE',spot('route.jot',14),{props})
  const invalid={version:1,nodes:{'screen/0/2':{file:'/Users/SENSITIVE/main.jot',line:1,column:1}}}
  await mismatch(route,'header button',el=>el.removeAttribute('disabled'),undefined,{props,diagnostics:invalid})
  await mismatch(route,'header button',el=>el.removeAttribute('disabled'),undefined,{props,diagnostics:undefined})
})

test('field, disclosure and radio mismatches retain the original controls and omit draft text',async()=>{
  const note=buildFixture('route-note',flags)
  await mismatch(note,'textarea',el=>{el.value='Local draft';el.id='SENSITIVE'},spot('route-note.jot',22),{props})
  await mismatch(note,'input[type=radio]',el=>el.name='SENSITIVE',spot('route-note.jot',23),{props})
  await mismatch(note,'summary',el=>el.textContent='SENSITIVE',spot('route-note.jot',18),{props})
  await mismatch(note,'details p',el=>el.textContent='SENSITIVE',spot('route-note.jot',19),{props})
})

test('loop positions, slotted triggers and branch-specific children have stable locations',async()=>{
  const home=buildFixture('home',['--diagnostics'])
  for (const index of [1,2]) await mismatch(home,'article:nth-of-type('+index+') a',el=>el.setAttribute('href','/wrong'),spot('home.jot',26))
  for (const [select,line] of [['[data-jot=dialog] p',34],['details[open] summary p',43],['details[open] a p',45]]) {
    await mismatch(home,select,el=>el.textContent='SENSITIVE',spot('home.jot',line))
  }
})

test('the map is opt-in, reported separately and cannot outlive a normal rebuild',t=>{
  const temp=mkdtempSync(join(tmpdir(),'jot-locations-'))
  t.after(()=>rmSync(temp,{recursive:true,force:true}))
  const cli=process.env.JOT_BIN || resolve(process.env.CARGO_TARGET_DIR || fileURLToPath(new URL('../cli/target',import.meta.url)),'release',process.platform==='win32'?'jot.exe':'jot')
  const build=args=>spawnSync(cli,['build',path('home.jot'),'--offline','--report','-o',join(temp,'build'),...args],{encoding:'utf8'})
  const read=name=>readFileSync(join(temp,'build',name),'utf8')
  const run=args=>{const out=build(args);assert.equal(out.status,0,out.stderr)}
  assert.match(build(['--target','html','--diagnostics']).stderr,/--prerender/)
  run(['--target','web','--prerender','--diagnostics'])
  assert.ok(read('index.html').includes('diagnostics:'+read('hydration.map.json')))
  const item=JSON.parse(read('bundle.json')).files.find(row=>row.path==='hydration.map.json')
  assert.equal(item.role,'diagnostics')
  const fragment=read('initial.html')
  run(['--target','web','--prerender'])
  assert.equal(read('initial.html'),fragment)
  assert.equal(read('hydration.map.json'),'{}')
  assert.ok(!read('index.html').includes('"file":"home.jot"'))
  assert.ok(!read('bundle.json').includes('hydration.map.json'))
})
