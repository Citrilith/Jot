import {strict as assert} from 'node:assert'
import {test} from 'node:test'
import {observeGroup} from '../host/wire.mjs'

const turn = () => new Promise(resolve => setImmediate(resolve))
const resource = 'live.board'
const snapshot = cursor => ({cursor,value:{id:'festival',seats:15-cursor}})
const operation = (request, args=[]) => ({request,resource,args})

// Model only the SessionGroup boundary. In particular, a receipt retires the
// watch. All group operations echo through onResponse synchronously.
function fixture(t) {
  const reads=[], writes=[], operations=[], states=[]
  let serial=0, wire
  const current = {
    session:{active:true,generation:1},reads:[operation('initial')],writes:[],observations:[],
  }
  function pending(list, input) {
    const {promise,resolve,reject}=Promise.withResolvers()
    list.push({...input,resolve,reject})
    return promise
  }
  const group = {
    value:current,
    request(m) {
      operations.push(m)
      if (m.value?.seats === 'wrong type') {
        wire.sync()
        return {ok:false,error:{code:'invalid-reply'}}
      }
      if (m.op==='observe') {
        assert.equal(m.request,current.reads[0].request)
        current.reads=[]
        const watch={id:'w:'+m.request,generation:m.generation,scope:m.scope,layout:m.layout}
        current.observations=[{watch,cursor:m.cursor,resource}]
      } else if (m.op==='update') {
        const row=current.observations[0]
        assert.deepEqual(m.watch,row.watch)
        assert.ok(m.cursor>row.cursor)
        row.cursor=m.cursor
      } else {
        assert.ok(['decline','confirm','uncertain'].includes(m.op))
        assert.equal(m.request,current.writes[0].request)
        current.writes=[]
        if (m.op==='uncertain') current.reads=[operation('reconcile')]
      }
      wire.sync()
      return {ok:true,...current}
    },
    refresh(screen,name) {
      assert.equal(screen,'desk')
      assert.equal(name,resource)
      assert.equal(current.reads.length,0)
      current.reads=[operation('refresh-'+ ++serial)]
      current.observations=[]
      wire.sync()
      return {ok:true,...current}
    },
  }
  function submit(request='write-1') {
    current.reads=[]
    current.observations=[]
    current.writes=[operation(request,[{kind:'reserve'}])]
    wire.sync()
  }
  const options={
    screen:'desk',resource,layout:'board-v1',scope:'account-1',interval:500,
    read:input=>pending(reads,input),
    write:input=>pending(writes,input),
    onStatus:state=>states.push(state),
  }
  wire=observeGroup(group,options)
  t.after(()=>wire.dispose())
  wire.sync()
  return {wire,group,current,reads,writes,operations,states,submit,options}
}

async function ready(t) {
  const app=fixture(t)
  await turn()
  assert.equal(app.reads[0].after,null)
  app.reads[0].resolve(snapshot(4))
  await turn()
  assert.deepEqual(app.operations,[{
    op:'observe',request:'initial',generation:1,scope:'account-1',layout:'board-v1',...snapshot(4),
  }])
  assert.equal(app.states.at(-1),'live')
  return app
}

test('one poll per interval, no overlapping polls, no repaint for a quiet head',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const {wire,reads,operations,current}=await ready(t)
  wire.sync()
  t.mock.timers.tick(500)
  await turn()
  assert.equal(reads[1].after,4)
  t.mock.timers.tick(5000)
  wire.retry()
  await turn()
  assert.equal(reads.length,2)
  reads[1].resolve(null)
  await turn()
  assert.equal(operations.length,1)
  t.mock.timers.tick(500)
  await turn()
  reads[2].resolve(snapshot(9))
  await turn()
  assert.deepEqual(operations[1],{op:'update',watch:current.observations[0].watch,...snapshot(9)})
})

test('writing retires pending reads, uses one server receipt ID and resumes with a new watch',async t=>{
  const {wire,current,reads,writes,operations,submit,states}=await ready(t)
  wire.retry()
  await turn()
  submit()
  wire.sync()
  wire.retry()
  await turn()
  assert.equal(reads[1].signal.aborted,true)
  assert.equal(states.at(-1),'saving')
  assert.equal(writes.length,1)
  assert.match(writes[0].request,/^[a-f\d-]{36}$/)
  assert.deepEqual(writes[0].command,{kind:'reserve'})
  writes[0].resolve(snapshot(7))
  await turn()
  assert.deepEqual(operations[1],{op:'confirm',request:'write-1',value:snapshot(7).value})
  assert.equal(operations[2].op,'observe')
  assert.equal(operations[2].cursor,7)
  reads[1].resolve(snapshot(5))
  await turn()
  assert.equal(operations.length,3)
  wire.retry()
  await turn()
  assert.equal(reads[2].after,7)
  reads[2].resolve(snapshot(6))
  await turn()
  assert.equal(states.at(-1),'error')
  assert.equal(current.observations[0].cursor,7)
  assert.equal(current.observations[0].watch.id,'w:refresh-1')
  submit('write-2')
  await turn()
  assert.notEqual(writes[1].request,writes[0].request)
  const error={code:'full',message:'The last seat was taken.'}
  writes[1].resolve({error})
  await turn()
  assert.deepEqual(operations.at(-1),{op:'decline',request:'write-2',error})
  assert.equal(reads[3].after,null)
})

for (const [label,settle] of [
  ['lost reply',w=>w.reject(new Error('timeout'))],
  ['mixed rejection',w=>w.resolve({...snapshot(5),error:{code:'full',message:'Full'}})],
  ['wrong model type',w=>w.resolve({cursor:5,value:{id:'festival',seats:'wrong type'}})],
  ['old receipt',w=>w.resolve(snapshot(3))],
]) test(label+' reconciles without replaying the command',async t=>{
  const {wire,reads,writes,operations,current,submit}=await ready(t)
  submit()
  await turn()
  settle(writes[0])
  await turn()
  assert.deepEqual(operations.at(-1),{op:'uncertain',request:'write-1'})
  wire.retry()
  await turn()
  assert.equal(reads[1].after,null)
  reads[1].resolve(snapshot(5))
  await turn()
  assert.equal(operations.at(-1).request,'reconcile')
  assert.equal(current.observations[0].cursor,5)
  assert.equal(writes.length,1)
})

test('invalid snapshots cannot advance a cursor, even on manual retry',async t=>{
  const {wire,reads,current,states,operations}=await ready(t)
  for (const bad of [{cursor:2**53,value:{}},snapshot(2),{...snapshot(5),op:'session'},
    {cursor:5,value:'🌿'.repeat(17000)}, {cursor:5,value:{id:'festival',seats:'wrong type'}}]) {
    wire.retry()
    await turn()
    assert.equal(reads.at(-1).after,4)
    reads.at(-1).resolve(bad)
    await turn()
    assert.equal(current.observations[0].cursor,4)
    assert.equal(states.at(-1),'error')
  }
  assert.equal(operations.length,2) // Only the typed failure reached the model.
  wire.retry()
  await turn()
  reads.at(-1).resolve(snapshot(5))
  await turn()
  assert.equal(current.observations[0].cursor,5)
})

test('failed bootstrap backs off independently of user edits and retry bypasses the delay',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const {wire,reads,states}=fixture(t)
  await turn()
  reads[0].reject(new Error('disconnected'))
  await turn()
  assert.equal(states.at(-1),'offline')
  wire.sync()
  wire.sync()
  t.mock.timers.tick(500)
  await turn()
  assert.equal(reads.length,1)
  t.mock.timers.tick(500)
  await turn()
  reads[1].resolve(null)
  await turn()
  assert.equal(states.at(-1),'error')
  wire.retry()
  await turn()
  reads[2].resolve(snapshot(4))
  await turn()
  assert.equal(states.at(-1),'live')
})

test('new generation and disposal abort outstanding work and discard late values',async t=>{
  const {wire,reads,operations,current}=fixture(t)
  await turn()
  current.session.generation++
  wire.sync()
  await turn()
  assert.equal(reads[0].signal.aborted,true)
  reads[0].resolve(snapshot(7))
  wire.retry()
  await turn()
  assert.equal(operations.length,0)
  assert.equal(reads.length,1)
  const app=await ready(t)
  app.submit()
  await turn()
  app.wire.dispose()
  assert.equal(app.writes[0].signal.aborted,true)
  app.writes[0].resolve(snapshot(5))
  await turn()
  assert.deepEqual(app.operations.at(-1),{op:'uncertain',request:'write-1'})
})

test('attaching to an established watch retains its cursor across an interrupted read',async t=>{
  const {group,wire,reads,writes,options,submit,operations}=await ready(t)
  wire.dispose()
  const next=observeGroup(group,options)
  t.after(()=>next.dispose())
  next.sync()
  await turn()
  assert.equal(reads.at(-1).after,4)
  submit()
  next.sync()
  await turn()
  writes[0].resolve(snapshot(2))
  await turn()
  assert.deepEqual(operations.at(-1),{op:'uncertain',request:'write-1'})
})

test('a parameterized read cannot accidentally select an unfiltered endpoint',async t=>{
  const {wire,current,reads,states}=fixture(t)
  current.reads=[operation('specific',['secret'])]
  wire.sync()
  await turn()
  assert.equal(reads.length,0)
  assert.equal(states.at(-1),'error')
})

test('a successful command reuses its authorized snapshot and continues from that cursor without another GET',async t=>{
  const {wire,current,reads,writes,submit,states}=await ready(t)
  submit()
  await turn()
  writes[0].resolve(snapshot(8))
  await turn()
  assert.equal(reads.length,1,'a full, confirmed board should not need another snapshot request')
  assert.equal(current.observations[0].cursor,8)
  assert.equal(states.at(-1),'live')
  wire.retry()
  await turn()
  assert.equal(reads[1].after,8)
  reads[1].resolve(snapshot(9))
  await turn()
  assert.equal(current.observations[0].cursor,9)
})
