import {test} from 'node:test'
import assert from 'node:assert/strict'
import {openDrafts,openProgram} from '../draft.mjs'

const base = {id:1, version:1, title:'Prints', time:'9:00 AM', place:'Old', kind:'Workshop',seats:12,detail:'Watercolors'}
const local = {...base,place:'Studio'}
const checkpoint = {id:1, base, local}
const command = {kind:'edit',id:1,version:1,name:'',email:'',title:'Prints',time:'9:00 AM',place:'Studio',category:'Workshop',seats:12,detail:'Watercolors'}
function mock() {
  const values = new Map()
  return {
    getItem:k=>values.get(k)??null,
    setItem:(k,v)=>values.set(k,v),
    removeItem:k=>values.delete(k),
    values,
  }
}

test('only the selected editor fields survive reload under the same login',()=>{
  const store=mock()
  const a=openDrafts(store,'desk:1')
  a.capture({...checkpoint,extra:'PRIVATE',base:{...base,token:'PRIVATE'},local:{...local,email:'PRIVATE'}})
  assert.deepEqual(openDrafts(store,'desk:1').saved,[checkpoint])
  assert.doesNotMatch([...store.values.values()].join(''),/PRIVATE/)
  assert.deepEqual(openDrafts(store,'studio:1').saved,[])
  assert.deepEqual(openDrafts(store,'desk:2').saved,[])
  a.clear()
  assert.equal(store.values.size,0)
})

test('an interrupted save retains one stable receipt but never erases later input',()=>{
  const store=mock()
  const a=openDrafts(store,'one')
  a.capture(checkpoint)
  assert.equal(a.stage('req1',command),'req1')
  const b=openDrafts(store,'one')
  assert.deepEqual(b.pending,{request:'req1',command})
  assert.equal(b.stage('req2',command),'req1')
  const changed={...checkpoint,local:{...local,place:'Later'}}
  b.capture(changed)
  b.finish('req1',true)
  assert.deepEqual(b.saved,[changed])
  assert.equal(b.pending,null)
  assert.equal(b.received,null)
  assert.equal(b.stage('req3',{...command,place:'Later'}),'req3')
  b.finish('req3',true)
  assert.deepEqual(b.saved,[])
  assert.deepEqual(b.received,changed)
  assert.deepEqual(openDrafts(store,'one').saved,[])
})

test('a refusal, full storage and invalid cached data preserve unsent work or fail closed',()=>{
  const store=mock()
  const a=openDrafts(store,'one')
  a.capture(checkpoint)
  a.stage('req1',command)
  a.finish('req1',false)
  assert.deepEqual(a.saved,[checkpoint])
  assert.equal(a.pending,null)
  const write=store.setItem
  store.setItem=()=>{throw Error('full')}
  const updated={...checkpoint,local:{...local,title:'Unsaved update'}}
  a.capture(updated)
  assert.equal(a.durable,false)
  assert.deepEqual(a.saved,[updated])
  store.setItem=write
  a.capture(updated)
  assert.equal(a.durable,true)
  assert.deepEqual(openDrafts(store,'one').saved,[updated])
  for (const k of store.values.keys()) write(k,'{"saved":[{}],"pending":{"command":{"kind":"book"}}}')
  const invalid=openDrafts(store,'one')
  assert.deepEqual(invalid.saved,[])
  assert.equal(invalid.pending,null)
})

test('discard and reverting a draft remove just that session',()=>{
  const store=mock()
  const drafts=openDrafts(store,'one')
  drafts.capture(checkpoint)
  drafts.capture({id:2,base:{...base,id:2},local:{...local,id:2}})
  drafts.capture({id:1,base,local:base})
  assert.deepEqual(drafts.saved.map(x=>x.id),[2])
  drafts.discard(2)
  assert.deepEqual(openDrafts(store,'one').saved,[])
})

test('cold-start program stores only editable public fields and rejects malformed or cross-owner caches',()=>{
  const store=mock()
  const open=()=>openProgram(store,'event.1')
  assert.equal(open().update([{...base,taken:5,arrived:1,tickets:['Private'],token:'Private',email:'Private'}]),true)
  assert.deepEqual(open().events,[base])
  assert.doesNotMatch([...store.values.values()].join(''),/Private|taken|arrived|tickets|token|email/)
  assert.deepEqual(openProgram(store,'event.2').events,[])
  store.setItem('event.1:program',JSON.stringify({scope:'event.1',events:[base,base]}))
  assert.deepEqual(open().events,[])
  store.setItem('event.1:program',JSON.stringify({scope:'event.2',events:[base]}))
  assert.deepEqual(open().events,[])
  open().clear()
  assert.equal(store.values.size,0)
})
