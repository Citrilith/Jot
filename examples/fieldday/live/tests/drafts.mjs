import {test,after} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {openDrafts,openProgram} from '../draft.mjs'
import {openModel} from '../build/public/host/wasm.mjs'
import {connectWire,createWireSaves} from '../build/public/host/wire-queue.mjs'

const model=await openModel(readFileSync(new URL('../build/public/fieldday.wasm',import.meta.url)))
after(()=>model.close())
function manual(store) {
  return createWireSaves({model,scope:'one',store,draft:original=>store.saved.find(row=>row.id===original.id)})
}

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
  assert.equal(manual(a).stage('req1',command,checkpoint).request,'req1')
  const b=openDrafts(store,'one')
  assert.deepEqual(manual(b).pending,{request:'req1',command})
  assert.equal(manual(b).stage('req2',command,checkpoint).request,'req1')
  const changed={...checkpoint,local:{...local,place:'Later'}}
  b.capture(changed)
  manual(b).finish('req1',true)
  assert.deepEqual(b.saved,[changed])
  assert.equal(manual(b).pending,null)
  assert.equal(b.received,null)
  assert.equal(manual(b).stage('req3',{...command,place:'Later'},changed).request,'req3')
  manual(b).finish('req3',true)
  assert.deepEqual(b.saved,[])
  assert.deepEqual(b.received,changed)
  assert.deepEqual(openDrafts(store,'one').saved,[])
})

test('a refusal, full storage and invalid cached data preserve unsent work or fail closed',()=>{
  const store=mock()
  const a=openDrafts(store,'one')
  a.capture(checkpoint)
  manual(a).stage('req1',command,checkpoint)
  manual(a).finish('req1',false)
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

test('failed discard preserves later edits, other sessions and the original receipt until retry',()=>{
  const store=mock(), drafts=openDrafts(store,'one')
  const later={...checkpoint,local:{...local,place:'Later'}}
  const other={id:2,base:{...base,id:2},local:{...local,id:2}}
  drafts.capture(checkpoint)
  manual(drafts).stage('sent',command,checkpoint)
  drafts.capture(later)
  drafts.capture(other)
  const write=store.setItem
  store.setItem=()=>{throw Error('full')}
  assert.equal(drafts.discard(1),false)
  drafts.leaveEditor()
  assert.equal(drafts.durable,false)
  for (const copy of [drafts,openDrafts(store,'one')]) {
    assert.deepEqual(copy.saved,[later,other])
    assert.deepEqual(copy.pending,{request:'sent',draft:checkpoint})
  }
  store.setItem=write
  assert.equal(drafts.discard(1),true)
  assert.equal(drafts.durable,true)
  const reopened=openDrafts(store,'one')
  assert.deepEqual(reopened.saved,[other])
  assert.equal(reopened.pending,null)
})

test('discard and queued confirmation wait for storage before removing the final draft',()=>{
  for (const [operation,received] of [[drafts=>drafts.discard(1),null],[drafts=>drafts.accept(checkpoint),checkpoint]]) {
    const store=mock(), drafts=openDrafts(store,'one')
    drafts.capture(checkpoint)
    const remove=store.removeItem
    store.removeItem=()=>{throw Error('blocked')}
    assert.equal(operation(drafts),false)
    assert.deepEqual(drafts.saved,[checkpoint])
    assert.deepEqual(openDrafts(store,'one').saved,[checkpoint])
    assert.equal(drafts.received,null)
    store.removeItem=remove
    assert.equal(operation(drafts),true)
    assert.deepEqual(drafts.saved,[])
    assert.equal(store.values.size,0)
    assert.deepEqual(drafts.received,received)
    drafts.leaveEditor()
    assert.equal(drafts.received,null)
  }
})

test('a memory-only editor can still discard and leave without losing another draft',()=>{
  const drafts=openDrafts(null,'one')
  const other={id:2,base:{...base,id:2},local:{...local,id:2}}
  drafts.capture(checkpoint)
  drafts.capture(other)
  assert.equal(drafts.discard(1),true)
  drafts.leaveEditor()
  assert.deepEqual(drafts.saved,[other])
  assert.equal(drafts.durable,false)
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

test('legacy manual receipt waits for the observed revision, handles newer boards and never replays',()=>{
  const store=mock()
  store.setItem('fieldday:edits:v1',JSON.stringify({scope:'one',rows:[checkpoint],sent:{request:'lost',revision:checkpoint}}))
  const drafts=openDrafts(store,'one')
  const saves=manual(drafts)
  assert.deepEqual(saves.pending,{request:'lost',command})
  const ack={applied:true,cursor:5}
  for (const observed of [null,3]) {
    const plan=saves.recover('lost',ack,observed)
    assert.equal(plan.status,'refresh')
    assert.equal(plan.cursor,5)
    assert.equal(plan.next,null)
    assert.equal(plan.body,null)
  }
  assert.equal(saves.recover('lost',{applied:false,cursor:5},5).status,'wait')
  assert.equal(saves.recover('lost',ack,6).status,'done')
  for (const bad of [{applied:true,cursor:-1},{applied:1,cursor:5},{...ack,error:{code:'stale',message:'invalid'}}]) {
    assert.throws(()=>saves.recover('lost',bad,6))
  }
  assert.throws(()=>saves.recover('different',ack,6))
  assert.equal(saves.finish('different',true),false)
  assert.deepEqual(drafts.saved,[checkpoint])
  const retry={...checkpoint,local:{...local,place:' Studio '}}
  drafts.capture(retry)
  assert.equal(saves.stage('other',command,retry).request,'lost')
  assert.throws(()=>saves.stage('other',{...command,place:'Wrong'},retry))
  assert.deepEqual(saves.pending,{request:'lost',command})
  assert.equal(saves.finish('lost',true),true)
  assert.equal(saves.pending,null)
  assert.deepEqual(drafts.saved,[])
})

test('a failed manual stage never authorizes dispatch and failed settlement remains recoverable',()=>{
  const store=mock()
  const drafts=openDrafts(store,'one')
  const saves=manual(drafts)
  drafts.capture(checkpoint)
  const {setItem,removeItem}=store
  store.setItem=()=>{throw Error('quota')}
  assert.throws(()=>saves.stage('lost',command,checkpoint),/device/)
  assert.equal(saves.pending,null)
  assert.deepEqual(drafts.saved,[checkpoint])
  store.setItem=setItem
  saves.stage('good',command,checkpoint)
  store.removeItem=()=>{throw Error('quota')}
  assert.equal(saves.finish('good',true),false)
  assert.equal(drafts.durable,false)
  assert.deepEqual(saves.pending,{request:'good',command})
  assert.deepEqual(drafts.saved,[checkpoint])
  assert.equal(drafts.received,null)
  store.removeItem=removeItem
  const restored=manual(openDrafts(store,'one'))
  assert.deepEqual(restored.pending,{request:'good',command})
  assert.equal(restored.finish('good',true),true)
  assert.equal(store.values.size,0)
})

test('another session cannot displace a lost receipt or consume a newer draft',()=>{
  const storage=mock(), drafts=openDrafts(storage,'one'), saves=manual(drafts)
  const other={id:2,base:{...base,id:2},local:{...local,id:2}}
  drafts.capture(checkpoint)
  saves.stage('original',command,checkpoint)
  drafts.capture(other)
  assert.throws(()=>saves.stage('replacement',{...command,id:2},other),/previous draft/)
  const reopened=openDrafts(storage,'one')
  assert.deepEqual(manual(reopened).pending,{request:'original',command})
  assert.equal(manual(reopened).finish('original',true),true)
  assert.deepEqual(reopened.saved,[other])
})

test('a commit just after a negative receipt is observed and settlement retries without a new write',async t=>{
  const storage=mock(), drafts=openDrafts(storage,'one')
  drafts.capture(checkpoint)
  manual(drafts).stage('late',command,checkpoint)
  const resource='agenda', paths=[], statuses=[]
  let head=1, wire
  const state={session:{active:true,generation:1},reads:[{request:'read',resource,args:[]}],
    observations:[],writes:[]}
  const group={
    value:state,
    request(message) {
      const {cursor,scope,layout,generation}=message
      if (message.op==='observe') {
        state.reads=[]
        state.observations=[{resource,cursor,watch:{id:'watch',scope,layout,generation}}]
      } else {
        assert.equal(message.op,'update')
        state.observations[0].cursor=cursor
      }
      wire.sync(message,{ok:true})
      return {ok:true}
    },
  }
  wire=connectWire(group,{
    model,scope:'one',resource,layout:'test-1',screen:'screen',interval:60000,
    draft:()=>drafts.saved[0],
    manual:{store:drafts,rowId:row=>String(row.id),id:cmd=>String(cmd.id),onChange:s=>statuses.push(s)},
    async call(path,body) {
      paths.push(path)
      if (path==='/receipt') {
        assert.deepEqual(body,{request:'late',command})
        const receipt={applied:head===2,cursor:head}
        head=2 // the original request arrives immediately after the lookup
        return receipt
      }
      if (path==='/snapshot?after='+head) return null
      return {cursor:head,value:{events:[]}}
    },
  })
  t.after(()=>wire.dispose())
  const turn=()=>new Promise(resolve=>setImmediate(resolve))
  wire.sync()
  await turn()
  assert.deepEqual(paths,['/snapshot','/receipt'])
  assert.equal(drafts.pending.request,'late')
  const remove=storage.removeItem
  storage.removeItem=()=>{throw Error('full')}
  wire.retry()
  await turn()
  assert.deepEqual(paths.slice(-2),['/snapshot?after=1','/receipt'])
  assert.deepEqual(statuses,['storage'])
  assert.equal(drafts.pending.request,'late')
  storage.removeItem=remove
  wire.retry()
  await turn()
  assert.deepEqual(statuses,['storage','settled'])
  assert.deepEqual(drafts.saved,[])
  assert.equal(drafts.pending,null)
  assert.ok(!paths.includes('/commit'))
})
