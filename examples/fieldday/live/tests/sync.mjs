import {test,after} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {openModel} from '../build/public/host/wasm.mjs'
import {createWireQueue,queueStep,exchange} from '../build/public/host/wire-queue.mjs'
import {openDrafts} from '../draft.mjs'

// Run the exact Rust and JS in the delivered app. Test inputs cross the
// same exported ABI as the simulator's Swift adapter.
const model=await openModel(readFileSync(new URL('../build/public/fieldday.wasm',import.meta.url)))
after(()=>model.close())
const base={id:1,version:1,title:'River',time:'9:00 AM',kind:'Outdoors',place:'Pier',seats:12,detail:'Bring water'}
const original={id:1,base,local:{...base,place:'Studio'}}
const scope='desk:event-1'
const step=(items,action,fields)=>queueStep(model,scope,items,action,fields)
const intent=(draft,request=crypto.randomUUID())=>step([],'enqueue',{draft,request}).next
const queued=intent(original,'save-one')
const later={...base,version:2,title:'River walk'}
const board=(event=base,cursor=event.version)=>({cursor,value:{events:[event],tickets:[],id:'desk',organizer:true}})
const no={applied:false,cursor:1}
const inspect=(item,event)=>step([item],'receipt',{
  request:item.request, fresh:crypto.randomUUID(), draft:item.command.original,
  snapshot:event?board(event):{cursor:3,value:{events:[],tickets:[]}},
  receipt:{applied:false,cursor:event?.version??3},
})
async function check(item,call,saved=[original],signal=new AbortController().signal) {
  const run=(action,fields)=>step([item],action,fields)
  const {decision}=await exchange(run('read'),signal,{step:run,call,
    draft:id=>saved.find(row=>String(row.id)===id)??null})
  return decision
}

test('recovery is scoped to one event and organizer and only editor data can be scheduled',()=>{
  assert.deepEqual(step([queued],'read').next,queued)
  for (const other of ['studio:event-1','desk:event-2']) {
    assert.throws(()=>queueStep(model,other,[queued],'read'))
  }
  for (const mutate of [
    row=>row.command.kind='book',row=>row.command.change.local.name='Guest',
    row=>row.command.change.local.title='Altered',row=>row.command.change.base.place='Altered',
    row=>row.command.change.local.id=5,row=>row.command.original.local.id=2,
    row=>row.command.change.local.seats=100000,row=>row.command.change=null,
    row=>row.reason=null,row=>row.command.change.base.time='unlisted',
  ]) {
    const item=structuredClone(queued)
    mutate(item)
    assert.throws(()=>step([item],'read'))
  }
  assert.throws(()=>step([[queued.id,queued.request,queued.command]],'read'))
  const item=inspect(queued,later).next
  assert.deepEqual(step([item],'read').next,item)
  item.command.change.local.title='Unrelated'
  assert.throws(()=>step([item],'read'))
})

test('rebase preserves the original intent across another race, including previously equal changes',()=>{
  const start=intent({...original,local:{...original.local,detail:'Walk slowly'}})
  const next=inspect(start,{...later,place:'Studio'})
  assert.equal(next.status,'replace')
  assert.notEqual(next.next.request,start.request)
  assert.deepEqual(next.next.command.original,start.command.original)
  assert.deepEqual(next.next.command.change.local,{...later,place:'Studio',detail:'Walk slowly'})
  assert.equal(inspect(next.next,{...later,version:3,place:'North'}).status,'blocked')
  assert.throws(()=>inspect(next.next,base),/Obsolete/)
  assert.equal(inspect(queued,{...later,place:'Studio'}).status,'done')
  assert.equal(inspect(queued,undefined).status,'blocked')
  assert.equal(inspect(queued,{...later,place:'North'}).status,'blocked')
})

test('a lost reply followed by a newer edit is settled by receipt without overwriting the newer edit',async()=>{
  const calls=[]
  const result=await check(queued,async(path,body)=>{
    calls.push(path)
    if (path==='/snapshot') return board({...later,place:'North'})
    assert.equal(body.request,queued.request)
    assert.equal(body.command.place,'Studio')
    return {applied:true,cursor:3}
  })
  assert.deepEqual(calls,['/snapshot','/receipt'])
  assert.equal(result.status,'done')
  assert.equal(result.cursor,3)
  assert.deepEqual(result.items,[])
})

test('a changed draft, damaged base or conflicting version stops before posting',async()=>{
  for (const [event,rows] of [[base,[]],[{...base,title:'Other'},[original]],[{...later,place:'North'},[original]]]) {
    const result=await check(queued,async path=>{
      assert.notEqual(path,'/commit')
      return path==='/receipt'? {applied:false,cursor:event.version}:board(event)
    },rows)
    assert.equal(result.status,'blocked')
  }
})

test('a new conflict between read and commit is rechecked against fresh data with a new ID',async()=>{
  let cursor=1
  const retry=await check(queued,async(path,body)=>{
    if (path==='/snapshot') return board(cursor===1?base:later)
    if (path==='/receipt') return no
    assert.equal(body.command.version,1)
    cursor++
    return {error:{code:'stale-version',message:'Changed'}}
  })
  assert.equal(retry.status,'retry')
  assert.deepEqual(retry.next,queued)
  const next=await check(retry.next,async path=>path==='/snapshot'?board(later):{applied:false,cursor:2})
  assert.equal(next.status,'replace')
  const done=await check(next.next,async(path,body)=>{
    if (path==='/snapshot') return board(later)
    if (path==='/receipt') return {applied:false,cursor:2}
    assert.notEqual(body.request,queued.request)
    assert.equal(body.command.title,later.title)
    assert.equal(body.command.place,'Studio')
    return board({...later,version:3,place:'Studio'})
  })
  assert.equal(done.status,'done')
  assert.equal(done.cursor,3)
  assert.deepEqual(done.items,[])
})

test('invalid acknowledgments stay uncertain and a confirmed refusal stays available for review',async()=>{
  const deliver=result=>check(queued,async path=>path==='/snapshot'?board():path==='/receipt'?no:result)
  await assert.rejects(deliver(board()),/confirmation/)
  await assert.rejects(deliver({cursor:2,value:{id:'desk',organizer:true}}),/confirmation/)
  const held=await deliver({error:{code:'capacity',message:'Too few seats'}})
  assert.equal(held.status,'blocked')
  assert.equal(held.items[0].reason,'Too few seats')
  assert.equal(held.next,null)
  await assert.rejects(check(queued,async p=>p==='/snapshot'?board():{applied:true,cursor:-1}),/receipt/)
})

test('offline creation sends the original request and respects a cancelled owner',async()=>{
  const blank={...base,id:0,version:0,title:'',detail:'',place:''}
  const row={id:0,base:blank,local:{...base,id:0,version:0}}
  const item=intent(row)
  assert.deepEqual(step([item],'read').next,item)
  const saved=await check(item,async(path,body)=>{
    assert.equal(body.request,item.request)
    assert.equal(body.command.kind,'create')
    if (path==='/receipt') return no
    assert.equal(path,'/commit')
    return board({...row.local,id:2,version:1},2)
  },[row])
  assert.equal(saved.status,'done')
  const cancel=new AbortController()
  await assert.rejects(check(item,async path=>{
    assert.equal(path,'/receipt')
    cancel.abort()
    return no
  },[row],cancel.signal),{name:'AbortError'})
})

test('completing a background row does not unlock the visible saved session or erase later input',()=>{
  const values=new Map()
  const storage={setItem:(k,v)=>values.set(k,v),getItem:k=>values.get(k),removeItem:k=>values.delete(k)}
  const drafts=openDrafts(storage,scope)
  const other={id:2,base:{...base,id:2},local:{...original.local,id:2}}
  drafts.capture(original)
  drafts.capture(other)
  drafts.accept(original,1)
  drafts.accept(other,1)
  assert.deepEqual(drafts.received,original)
  assert.deepEqual(drafts.saved,[])
  drafts.leaveEditor()
  drafts.capture({...original,local:{...original.local,place:'New'}})
  drafts.accept(original,1)
  assert.equal(openDrafts(storage,scope).saved[0].local.place,'New')
})

const turn=()=>new Promise(resolve=>setImmediate(resolve))
function device(t,entries,overrides={}) {
  const events=[]
  const storage={
    getItem:k=>entries.get(k)??null,
    setItem:(k,v)=>entries.set(k,v),
    removeItem:k=>entries.delete(k),
  }
  const box=createWireQueue({model,scope,key:'q',storage,draft:()=>original,
    observe:async()=>{},onChange:e=>events.push(e.type),...overrides})
  t.after(()=>box.dispose())
  return {box,events,storage}
}

test('a v1 browser row survives failed acknowledgement, restart and a later server edit',async t=>{
  // This is the old JavaScript storage representation, not an enqueue result.
  const legacy=JSON.stringify({version:1,items:[{id:'1',request:'pre-upgrade',
    command:{scope,original,change:original}}]})
  const files=new Map([['q',legacy]])
  const requests=[]
  const call=async(path,body)=>{
    if (path==='/snapshot') return board({...later,place:'Another venue'},3)
    requests.push([path,body.request,body.command.place])
    return {applied:true,cursor:3}
  }
  const first=device(t,files,{call})
  first.storage.removeItem=()=>{throw Error('Disk unavailable')}
  first.box.setOnline(true)
  await turn()
  assert.deepEqual(first.events,['sending','error'])
  assert.equal(files.get('q'),legacy)
  assert.equal(first.box.items[0].request,'pre-upgrade')
  first.box.dispose()
  const second=device(t,files,{call})
  second.box.setOnline(true)
  await turn()
  assert.deepEqual(second.events,['sending','done'])
  assert.equal(files.size,0)
  assert.deepEqual(requests,Array(2).fill(['/receipt','pre-upgrade','Studio']))
})

test('a failed enqueue cannot publish or send, and a lost writer lock cancels a pending POST',async t=>{
  const files=new Map()
  const paths=[]
  const {box,storage,events}=device(t,files,{call:async path=>{
    paths.push(path)
    if (path==='/snapshot') return board()
    files.delete('q')
    return no
  }})
  box.setOnline(true)
  const save=storage.setItem
  storage.setItem=()=>{throw Error('Quota')}
  assert.throws(()=>box.enqueue(original),/Quota/)
  await turn()
  assert.deepEqual(paths,[])
  assert.deepEqual(box.items,[])
  storage.setItem=save
  box.enqueue(original)
  await turn()
  assert.deepEqual(paths,['/snapshot','/receipt'])
  assert.equal(events.at(-1),'error')
  assert.equal(files.size,0)
})

test('a save added while awaiting observation survives settlement of the previous item',async t=>{
  const files=new Map()
  const seen=Promise.withResolvers()
  const other={id:2,base:{...base,id:2},local:{...original.local,id:2}}
  const {box,events}=device(t,files,{
    call:async path=>path==='/snapshot'?board():{applied:true,cursor:2},
    observe:()=>seen.promise,
    onChange:e=>{events.push(e.type); if(e.type==='done') box.setOnline(false)},
  })
  box.enqueue(original)
  box.setOnline(true)
  await turn()
  assert.equal(events.at(-1),'sending')
  box.enqueue(other)
  const second=box.items[1]
  seen.resolve()
  await turn()
  assert.deepEqual(box.items,[second])
  assert.deepEqual(JSON.parse(files.get('q')).items,[second])
})

test('a negative receipt from a newer board requires a new read even for a matching edit',async()=>{
  const calls=[]
  await assert.rejects(check(queued,async path=>{
    calls.push(path)
    return path==='/snapshot'?board({...later,place:'Studio'}):{applied:false,cursor:3}
  }),/Obsolete snapshot/)
  assert.deepEqual(calls,['/snapshot','/receipt'])
})
