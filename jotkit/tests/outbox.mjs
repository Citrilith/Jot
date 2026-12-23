import {strict as assert} from 'node:assert'
import {test} from 'node:test'
import {createOutbox} from '../host/outbox.mjs'

const turn=()=>new Promise(resolve=>setImmediate(resolve))
const key='festival:account:desk'
const first={id:'1',request:'edit-1',command:{place:'Lobby'}}
const second={id:'2',request:'edit-2',command:{place:'Room 2'}}
const merged={...first,request:'edit-3',command:{place:'Hall'}}
const done={status:'done',value:123}
const conflict={status:'blocked',reason:'Location changed.'}

function fixture(t) {
  const store=new Map(), calls=[], events=[]
  const storage={
    getItem:key=>store.get(key)??null,
    setItem:(key,value)=>store.set(key,value),
    removeItem:key=>store.delete(key),
  }
  const validate=({command})=>Object.keys(command).length===1 && typeof command.place==='string'
  function deliver(item,signal) {
    const {promise,resolve,reject}=Promise.withResolvers()
    calls.push({item,signal,resolve,reject})
    return promise
  }
  function open(options={}) {
    const box=createOutbox({key,storage,validate,deliver,onChange:e=>events.push(e),...options})
    t.after(()=>box.dispose())
    return box
  }
  return {open,store,storage,calls,events}
}

test('durable before dispatch, isolated per key, offline until activated, immutable across retries',async t=>{
  const {open,store,calls,events}=fixture(t)
  const a=open()
  const input=structuredClone(first)
  a.enqueue(input)
  input.command.place='Tampered'
  a.items[0].command.place='Tampered'
  assert.deepEqual(JSON.parse(store.get(key)).items,[first])
  assert.deepEqual(open({key:'festival:account:studio'}).items,[])
  a.dispose()
  const b=open()
  await turn()
  assert.equal(calls.length,0)
  b.setOnline(true)
  b.setOnline(true)
  await turn()
  assert.equal(calls.length,1)
  assert.deepEqual(calls[0].item,first)
  calls[0].item.command.place='Tampered'
  events.at(-1).item.command.place='Tampered'
  b.dispose()
  assert.equal(calls[0].signal.aborted,true)
  const c=open()
  c.setOnline(true)
  calls[0].resolve(done)
  await turn()
  assert.deepEqual(calls[1].item,first)
  assert.deepEqual(c.items,[first])
  calls[1].resolve(done)
  await turn()
  assert.deepEqual(c.items,[])
  assert.equal(store.has(key),false)
  assert.deepEqual(events.map(e=>e.type),['change','sending','sending','done'])
  assert.deepEqual(events.at(-1),{type:'done',item:first,value:123})
})

test('transport errors retry the exact request with bounded backoff, offline cancels retry',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const {open,calls,events}=fixture(t)
  const box=open({retryMs:10000})
  box.enqueue(first)
  box.setOnline(true)
  await turn()
  for (const [i,delay] of [10000,20000,30000,30000].entries()) {
    calls[i].reject(Error('Lost reply'))
    await turn()
    assert.equal(events.at(-1).type,'retry')
    box.setOnline(true)
    t.mock.timers.tick(delay-1)
    await turn()
    assert.equal(calls.length,i+1)
    t.mock.timers.tick(1)
    await turn()
    assert.deepEqual(calls[i+1].item,first)
  }
  calls.at(-1).reject(Error('Unavailable'))
  await turn()
  box.setOnline(false)
  t.mock.timers.tick(60000)
  await turn()
  assert.equal(calls.length,5)
  box.setOnline(true)
  await turn()
  assert.deepEqual(calls[5].item,first)
})

test('a blocked change survives restart without delaying unrelated work',async t=>{
  const {open,calls,events}=fixture(t)
  const a=open()
  a.enqueue(first)
  a.setOnline(true)
  await turn()
  a.enqueue(second)
  assert.equal(calls.length,1)
  calls[0].resolve(conflict)
  await turn()
  assert.equal(events.at(-2).reason,conflict.reason)
  assert.deepEqual(calls[1].item,second)
  calls[1].resolve(done)
  await turn()
  a.dispose()
  const b=open()
  b.setOnline(true)
  await turn()
  assert.equal(calls.length,2)
  assert.deepEqual(b.items,[{...first,reason:conflict.reason}])
  assert.throws(()=>b.replaceBlocked(first))
  assert.throws(()=>b.replaceBlocked(second))
  b.replaceBlocked(merged)
  await turn()
  assert.deepEqual(calls[2].item,merged)
  assert.deepEqual(b.items,[merged])
  assert.throws(()=>b.replaceBlocked(first))
})

test('a safe rebase atomically replaces the request before any new delivery',async t=>{
  const {open,calls,store}=fixture(t)
  const a=open()
  a.enqueue(first)
  a.setOnline(true)
  await turn()
  calls[0].resolve({status:'replace',item:merged})
  await turn()
  assert.deepEqual(JSON.parse(store.get(key)).items,[merged])
  assert.deepEqual(calls[1].item,merged)
  a.dispose()
  const b=open()
  assert.deepEqual(b.items,[merged])
  b.setOnline(true)
  await turn()
  assert.deepEqual(calls[2].item,merged)
})

test('racing rebases yield to the event loop and persist the newest request before backoff',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const {open,calls}=fixture(t)
  const box=open()
  box.enqueue(first)
  box.setOnline(true)
  await turn()
  calls[0].resolve({status:'replace',item:merged})
  await turn()
  const newer={...merged,request:'edit-4'}
  calls[1].resolve({status:'replace',item:newer})
  await turn()
  assert.equal(calls.length,2)
  assert.deepEqual(box.items,[newer])
  t.mock.timers.tick(2000)
  await turn()
  assert.deepEqual(calls[2].item,newer)
})

test('discard, pause, sign-out and dispose fence off scheduled work and late results',async t=>{
  const {open,calls,events,store}=fixture(t)
  const a=open()
  a.enqueue(first)
  a.setOnline(true)
  a.setOnline(false)
  await turn()
  assert.equal(calls.length,0)
  a.setOnline(true)
  await turn()
  assert.equal(a.remove(first.id),true)
  assert.equal(calls[0].signal.aborted,true)
  a.enqueue(merged)
  calls[0].resolve(done)
  await turn()
  assert.deepEqual(a.items,[merged])
  a.clear()
  assert.equal(calls[1].signal.aborted,true)
  calls[1].resolve(conflict)
  await turn()
  assert.equal(store.has(key),false)
  assert.equal(events.some(e=>e.type==='done' || e.type==='blocked'),false)
  a.enqueue(second)
  a.dispose()
  a.setOnline(true)
  await turn()
  assert.equal(calls.length,2)
  assert.throws(()=>a.clear())
  assert.deepEqual(open().items,[second])
})

test('failed persistence never sends an unrecorded edit or blindly repeats a settled one',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const {open,storage,calls,events}=fixture(t)
  const box=open()
  box.setOnline(true)
  const {setItem,removeItem}=storage
  storage.setItem=()=>{throw Error('Full')}
  assert.throws(()=>box.enqueue(first),/Full/)
  await turn()
  assert.deepEqual(box.items,[])
  assert.equal(calls.length,0)
  storage.setItem=setItem
  box.enqueue(first)
  await turn()
  storage.removeItem=()=>{throw Error('Denied')}
  calls[0].resolve(done)
  await turn()
  assert.equal(events.at(-1).type,'error')
  assert.deepEqual(box.items,[first])
  t.mock.timers.tick(120000)
  await turn()
  assert.equal(calls.length,1)
  storage.removeItem=removeItem
  box.setOnline(true)
  await turn()
  assert.deepEqual(calls[1].item,first)
})

test('a failed discard pauses the pending write before it can reach the transport',async t=>{
  const {open,storage,calls}=fixture(t)
  const box=open()
  box.enqueue(first)
  box.setOnline(true)
  storage.removeItem=()=>{throw Error('Storage unavailable')}
  assert.throws(()=>box.remove(first.id),/Storage unavailable/)
  await turn()
  assert.equal(calls.length,0)
  assert.deepEqual(box.items,[first])
})

test('a stale writer cannot dispatch or overwrite work owned by a newer writer',async t=>{
  const {open,store,calls,events}=fixture(t)
  const a=open()
  a.enqueue(first)
  const b=open()
  a.setOnline(true)
  b.clear()
  b.enqueue(merged)
  await turn()
  assert.equal(calls.length,0)
  assert.equal(events.at(-1).type,'error')
  assert.throws(()=>a.clear())
  b.setOnline(true)
  await turn()
  store.delete(key)
  calls[0].resolve(conflict)
  await turn()
  assert.equal(events.at(-1).type,'error')
  assert.equal(store.has(key),false)
})

test('invalid replies and unsafe rebase requests pause delivery and preserve the old command',async t=>{
  const {open,events,calls}=fixture(t)
  const a=open()
  a.enqueue(first)
  for (const result of [null,{status:'blocked',reason:''},
      {status:'replace',item:first},{status:'replace',item:second}]) {
    a.setOnline(true)
    await turn()
    calls.at(-1).resolve(result)
    await turn()
    assert.equal(events.at(-1).type,'error')
    assert.deepEqual(a.items,[first])
  }
})

test('rejects duplicates, invalid JSON commands and malformed or unauthorized saved rows',t=>{
  const {open,store}=fixture(t)
  const box=open()
  box.enqueue(first)
  for (const input of [first,merged,{...second,request:first.request},
      {...second,reason:'blocked'},{...second,token:'PRIVATE'},
      {...second,command:{place:'Anywhere',token:'PRIVATE'}},
      {...second,command:{place:new Date()}},{...second,command:{place:Infinity}},
      {...second,command:{place:'🍵'.repeat(17000)}}]) {
    assert.throws(()=>box.enqueue(input))
    assert.deepEqual(box.items,[first])
  }
  const saved=items=>JSON.stringify({version:1,items})
  for (const value of ['', '{','{}','[]','a'.repeat(262145),saved([first,merged]),
      saved([first,{...second,request:first.request}]),saved([{...first,reason:42}]),
      saved([{...first,command:{kind:'book'}}]),saved([{...first,token:'PRIVATE'}])]) {
    store.set(key,value)
    assert.throws(()=>open())
    assert.equal(store.get(key),value)
  }
})

test('bounds row count and encoded bytes without dropping earlier edits, even near the item limit',async t=>{
  const {open,calls}=fixture(t)
  const box=open()
  const row=i=>({id:String(i),request:'request-'+i,command:{place:'Workshop'}})
  for (let i=1;i<=64;i++) box.enqueue(row(i))
  assert.throws(()=>box.enqueue(row(65)),RangeError)
  assert.equal(box.items.length,64)
  box.clear()
  const large=i=>({...row(i),command:{place:'a'.repeat(65455)}})
  for (let i=1;i<=4;i++) box.enqueue(large(i))
  assert.throws(()=>box.enqueue(large(5)),RangeError)
  box.setOnline(true)
  await turn()
  calls[0].resolve({status:'blocked',reason:'x'.repeat(1024)})
  await turn()
  box.dispose()
  const recovery=open()
  assert.equal(recovery.items[0].reason.length,1024)
  assert.deepEqual(recovery.items.slice(1),[large(2),large(3),large(4)])
})
