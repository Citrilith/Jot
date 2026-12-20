import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { mountGroup } from '../host/dom.mjs'
import { openModel } from '../host/wasm.mjs'
import { buildGroup } from './resources/build-group.mjs'

const binary=await WebAssembly.compile(readFileSync(buildGroup().wasm))
const turn=()=>new Promise(resolve=>setImmediate(resolve))
const user=(name,id='a')=>({value:{name,id}})
const denied={error:{code:'taken',message:'That name is taken.'}}

function page() {
  const {window}=new JSDOM('<main><div id="home"></div><div id="profile"></div><div id="settings"></div></main>')
  const doc=window.document
  const roots=Object.fromEntries(['home','profile','settings'].map(id=>[id,doc.getElementById(id)]))
  return {window,roots,doc}
}

async function start(t,options={}) {
  const {window,roots,doc}=page()
  const send=await openModel(binary)
  const work=[],notices=[],responses=[]
  function transport(task,signal){
    return new Promise((resolve,reject)=>work.push({...task,signal,resolve,reject}))
  }
  const titles=()=>Object.values(roots).map(el=>el.querySelector('h1')?.textContent)
  const input=(id='profile')=>roots[id].querySelector('input')
  const submit=()=>roots.profile.querySelector('form button').click()
  const edit=(value,id)=>{
    const el=input(id)
    el.value=value
    el.dispatchEvent(new window.Event('input',{bubbles:true}))
    return el
  }
  const callbacks={
    ownModel:true,load:transport,write:transport,
    onResponse(message,out){responses.push({message,out,titles:titles()})},
    onLoadError(cause){notices.push(cause)},
    onWriteError(cause){notices.push(cause)},
    ...options,
  }
  let app=mountGroup(roots,send,callbacks)
  t.after(()=>{app.dispose();send.close();window.close()})
  async function enter() {
    app.changeSession(true)
    await turn()
    assert.equal(work.length,1)
    assert.equal(work[0].method,'app/api.getCurrentUser')
    work[0].resolve(user('Sam'))
    await turn()
    assert.deepEqual(work.slice(1).map(x=>x.method).sort(),['app/api.activity','app/api.notifications'])
    for (const call of work.slice(1)) call.resolve({value:[{id:'1',title:'One'}]})
    await turn()
    assert.deepEqual(titles(),['Welcome, Sam','Hello, Sam','Settings for Sam'])
    assert.deepEqual(app.value.reads,[])
  }
  return {
    app,window,doc,work,notices,responses,titles,input,edit,submit,roots,enter,
    reopen(){app.dispose();app=mountGroup(roots,send,callbacks);return app},
  }
}

test('shared profile writes move all live screens together and preserve both private editors',async t=>{
  let storageCalls=0
  const storage=new Proxy({}, {get(){storageCalls++;throw Error('Private!')}})
  const {app,work,responses,doc,input,submit,edit,enter,titles,roots}=await start(t,{storage,storageKey:'generic'})
  await enter()
  submit()
  assert.equal(input().getAttribute('aria-invalid'),'true')
  assert.equal(doc.activeElement,input())
  assert.equal(work.length,3)
  assert.equal(roots.home.querySelector('[aria-invalid=true]'),null)
  const note=edit('Private draft','home')
  const name=edit('  Ada  ')
  submit()
  await turn()
  assert.equal(work.length,4)
  assert.deepEqual(work[3].args,[{name:'Ada'}])
  assert.ok(roots.profile.querySelector('button').disabled)
  edit('Keep typing')
  name.focus()
  name.setSelectionRange(2,7)
  work[3].resolve(user('Ada L.'))
  await turn()
  const expected=['Welcome, Ada L.','Hello, Ada L.','Settings for Ada L.']
  assert.deepEqual(titles(),expected)
  assert.deepEqual(responses.find(row=>row.message.op==='confirm').titles,expected)
  assert.equal(doc.activeElement,name)
  assert.equal(name.value,'Keep typing')
  assert.deepEqual([name.selectionStart,name.selectionEnd],[2,7])
  assert.equal(input('home'),note)
  assert.equal(note.value,'Private draft')
  assert.equal(work.length,4)
  edit('Bea')
  submit()
  await turn()
  work[4].resolve(denied)
  await turn()
  assert.deepEqual(titles(),expected)
  assert.equal(name.value,'Bea')
  assert.match(roots.profile.textContent,/That name is taken/)
  for(const root of [roots.home,roots.settings]) assert.doesNotMatch(root.textContent,/That name is taken/)
  assert.equal(work.length,5)
  assert.equal(storageCalls,0)
  assert.deepEqual(app.value.writes,[])
})

test('uncertain saves reconcile once and keep newer text during composition',async t=>{
  const {app,work,input,edit,submit,enter,titles,window,notices}=await start(t)
  await enter()
  edit('Taylor')
  submit()
  await turn()
  const field=input()
  field.dispatchEvent(new window.CompositionEvent('compositionstart',{bubbles:true}))
  edit('花')
  work[3].reject(Error('private transport information'))
  await turn()
  assert.equal(notices.length,1)
  assert.equal(work.length,5)
  assert.equal(work[4].method,'app/api.getCurrentUser')
  assert.equal(field.value,'花')
  assert.doesNotMatch(window.document.body.textContent,/private transport/)
  work[4].resolve(user('Taylor'))
  await turn()
  assert.deepEqual(titles(),['Welcome, Taylor','Hello, Taylor','Settings for Taylor'])
  assert.equal(field.value,'花')
  field.dispatchEvent(new window.CompositionEvent('compositionend',{bubbles:true}))
  assert.equal(app.value.screens.profile.view.children[1].children[0].attrs.value,'花')
  assert.deepEqual(work.filter(x=>x.method.endsWith('.updateUser')).length,1)
  assert.equal(work.length,5)
})

test('a failed request only retries by choice and the last owner cannot publish or edit',async t=>{
  const {app,work,window,doc,roots,edit,submit,titles,notices,input}=await start(t)
  app.changeSession(true)
  await turn()
  work[0].reject(Error('do not display'))
  await turn()
  assert.equal(notices.length,1)
  assert.doesNotMatch(doc.body.textContent,/do not display/)
  assert.equal(doc.querySelectorAll('.jot-load-notice').length,1)
  doc.querySelector('.jot-load-notice button').click()
  await turn()
  assert.equal(work.length,2)
  assert.equal(work[0].request,work[1].request)
  work[1].resolve(user('Sam'))
  await turn()
  assert.equal(doc.querySelector('.jot-load-notice'),null)
  const [first,second]=work.slice(2)
  const field=edit('Late reply')
  submit()
  await turn()
  const write=work[4]
  field.dispatchEvent(new window.CompositionEvent('compositionstart',{bubbles:true}))
  edit('Old name')
  app.changeSession(true)
  await turn()
  for(const task of [first,second,write]) assert.ok(task.signal.aborted)
  assert.ok(!field.isConnected)
  assert.doesNotMatch(doc.body.textContent,/Sam|Late reply|Old name/)
  work[5].resolve(user('Bea','b'))
  await turn()
  field.dispatchEvent(new window.CompositionEvent('compositionend',{bubbles:true}))
  for(const task of [first,second]) task.resolve(denied)
  write.resolve(user('Late reply'))
  await turn()
  assert.equal(work.length,8)
  assert.deepEqual(titles(),['Welcome, Bea','Hello, Bea','Settings for Bea'])
  assert.equal(input().value,'')
  assert.doesNotMatch(doc.body.textContent,/That name is taken|Old name/)
  app.changeSession(false)
  for(const root of Object.values(roots)) assert.match(root.textContent,/Sign in/)
  assert.doesNotMatch(doc.body.textContent,/Bea/)
  assert.equal(doc.querySelectorAll('input').length,0)
  app.dispose()
  assert.throws(()=>app.changeSession(true),/unmounted/)
})

test('disposing a retained group during a write reconciles on remount without replay',async t=>{
  const {reopen,work,enter,edit,submit,titles}=await start(t,{ownModel:false})
  await enter()
  edit('First')
  submit()
  await turn()
  const write=work[3]
  const next=reopen()
  await turn()
  assert.ok(write.signal.aborted)
  assert.equal(work[4].method,'app/api.getCurrentUser')
  write.resolve(user('Obsolete'))
  await turn()
  assert.deepEqual(titles(),['Welcome, Sam','Hello, Sam','Settings for Sam'])
  work[4].resolve(user('Current'))
  await turn()
  assert.deepEqual(titles(),['Welcome, Current','Hello, Current','Settings for Current'])
  assert.equal(work.length,5)
  assert.deepEqual(next.value.writes,[])
})

test('reentrant cancellation cannot repaint a discarded identity or start a new read',async t=>{
  const {app,work,doc}=await start(t)
  app.changeSession(true)
  await turn()
  work[0].signal.addEventListener('abort',()=>app.changeSession(false),{once:true})
  app.changeSession(true)
  await turn()
  assert.equal(work.length,1)
  assert.equal(app.value.session.active,false)
  assert.deepEqual(app.value.reads,[])
  assert.match(doc.body.textContent,/Sign in/)
  work[0].resolve(user('Discarded'))
  await turn()
  assert.doesNotMatch(doc.body.textContent,/Discarded/)
})

test('validates the entire set of target elements and first view before replacing any panel',async t=>{
  const {roots,doc,window}=page()
  const send=await openModel(binary)
  t.after(()=>{send.close();window.close()})
  roots.home.textContent='keep'
  assert.throws(()=>mountGroup({},send),/at least one/)
  assert.throws(()=>mountGroup({home:roots.home,profile:roots.home},send),/separate/)
  assert.throws(()=>mountGroup({home:roots.home,profile:doc.querySelector('main')},send),/separate/)
  assert.throws(()=>mountGroup({...roots,missing:doc.createElement('section')},send),/incompatible/)
  assert.equal(roots.home.textContent,'keep')
  assert.equal(roots.profile.textContent,'')
})
