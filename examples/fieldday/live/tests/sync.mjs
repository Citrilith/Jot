import {test} from 'node:test'
import assert from 'node:assert/strict'
import {allowed,deliverEdit,intent,reconcile} from '../sync.mjs'
import {openDrafts} from '../draft.mjs'

const base={id:1,version:1,title:'River',time:'9:00 AM',kind:'Outdoors',place:'Pier',seats:12,detail:'Bring water'}
const original={id:1,base,local:{...base,place:'Studio'}}
const scope='desk:event-1'
const queued=intent(scope,original,'save-one')
const later={...base,version:2,title:'River walk'}
const check=(item,call,saved=[original],signal=new AbortController().signal)=>
  deliverEdit(item,signal,{drafts:{saved},call})
const board=(event=base,cursor=event.version)=>({cursor,value:{events:[event],tickets:[],id:'desk',organizer:true}})
const no={applied:false,cursor:1}

test('recovery is scoped to one event and organizer and only editor data can be scheduled',()=>{
  assert.ok(allowed(scope,queued))
  assert.ok(!allowed('studio:event-1',queued))
  assert.ok(!allowed('desk:event-2',queued))
  const stored=()=>JSON.parse(JSON.stringify(queued))
  for (const mutate of [
    row=>row.command.kind='book',row=>row.command.change.local.name='Guest',
    row=>row.command.change.local.title='Altered',row=>row.command.change.base.place='Altered',
    row=>row.command.change.local.id=5,row=>row.command.original.local.id=2,
    row=>row.command.change.local.seats=100000,row=>row.command.change=null,
  ]) {
    const item=stored()
    mutate(item)
    assert.equal(allowed(scope,item),false)
  }
  const {item}=reconcile(stored(),later)
  assert.ok(allowed(scope,item))
  item.command.change.local.title='Unrelated'
  assert.equal(allowed(scope,item),false)
})

test('rebase preserves the original intent across another race, including previously equal changes',()=>{
  const start=intent(scope,{...original,local:{...original.local,detail:'Walk slowly'}})
  const next=reconcile(start,{...later,place:'Studio'})
  assert.equal(next.status,'replace')
  assert.notEqual(next.item.request,start.request)
  assert.deepEqual(next.item.command.original,start.command.original)
  assert.deepEqual(next.item.command.change.local,{...later,place:'Studio',detail:'Walk slowly'})
  assert.equal(reconcile(next.item,{...later,version:3,place:'North'}).status,'blocked')
  assert.throws(()=>reconcile(next.item,later),/Obsolete/)
  assert.equal(reconcile(queued,{...later,place:'Studio'}).status,'done')
  assert.equal(reconcile(queued,undefined).status,'blocked')
  assert.equal(reconcile(queued,{...later,place:'North'}).status,'blocked')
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
  assert.deepEqual(result,{status:'done',cursor:3})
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
  const next=await check(queued,async(path,body)=>{
    if (path==='/snapshot') return board(cursor===1?base:later)
    if (path==='/receipt') return no
    assert.equal(body.command.version,1)
    cursor++
    return {error:{code:'stale-version',message:'Changed'}}
  })
  assert.equal(next.status,'replace')
  const done=await check(next.item,async(path,body)=>{
    if (path==='/snapshot') return board(later)
    if (path==='/receipt') return {applied:false,cursor:2}
    assert.notEqual(body.request,queued.request)
    assert.equal(body.command.title,later.title)
    assert.equal(body.command.place,'Studio')
    return board({...later,version:3,place:'Studio'})
  })
  assert.deepEqual(done,{status:'done',cursor:3})
})

test('invalid acknowledgments stay uncertain and a confirmed refusal stays available for review',async()=>{
  const deliver=result=>check(queued,async path=>path==='/snapshot'?board():path==='/receipt'?no:result)
  await assert.rejects(deliver(board()),/confirmation/)
  await assert.rejects(deliver({cursor:2,value:{id:'desk',organizer:true}}),/confirmation/)
  assert.deepEqual(await deliver({error:{code:'capacity',message:'Too few seats'}}),
    {status:'blocked',reason:'Too few seats'})
  await assert.rejects(check(queued,async p=>p==='/snapshot'?board():{applied:true,cursor:-1}),/receipt/)
})

test('offline creation sends the original request and respects a cancelled owner',async()=>{
  const blank={...base,id:0,version:0,title:'',detail:'',place:''}
  const row={id:0,base:blank,local:{...base,id:0,version:0}}
  const item=intent(scope,row)
  assert.ok(allowed(scope,item))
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
