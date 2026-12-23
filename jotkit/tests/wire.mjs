import {strict as assert} from 'node:assert'
import {test} from 'node:test'
import {observeGroup} from '../host/wire.mjs'
import {connectWire} from '../host/wire-queue.mjs'

const turn = () => new Promise(resolve => setImmediate(resolve))
const resource = 'live.board'
const snapshot = cursor => ({cursor,value:{id:'festival',seats:15-cursor}})
const operation = (request, args=[]) => ({request,resource,args})

// Keep queue policy in Rust. The adapter only sees the already checked rows
// and an opaque model handle, just as it would after an offline restart.
function statusBinding(t,{items=[],pending=null,idType,call,start=true}={}) {
  const store={pending},requests=[]
  const group={
    value:{session:{active:true,generation:8},screens:{desk:{revision:3,ok:true}},
      reads:call?[operation('initial')]:[],observations:[],writes:[]},
    request(message) {
      const {screens}=this.value
      if (message.op==='observe') {
        const {cursor,scope,layout,generation}=message
        this.value.reads=[]
        this.value.observations=[{resource,cursor,watch:{id:'watch',scope,layout,generation}}]
      } else {
        requests.push(message)
        if (this.reject) return {ok:false}
        screens.desk.revision++
      }
      const response={...this.value,ok:true}
      wire.sync(message,response)
      if (message.op==='screen') this.again?.()
      return response
    },
  }
  const wire=connectWire(group,{
    screen:'desk',resource,scope:'private-scope',layout:'board',idType,call,
    model:({action})=>{
      if (action==='retry') return {ok:true,delayMs:30000}
      assert.equal(action,'read')
      return {ok:true,items}
    },
    storage:{getItem:()=>null},
    manual:{store,rowId:row=>String(row.id)},
  })
  t.after(()=>wire.dispose())
  if (start) wire.sync()
  return {wire,group,store,requests}
}

test('status projects typed queue and receipt IDs together with props and survives reentry',t=>{
  const {wire,group,store,requests}=statusBinding(t,{
    idType:'Int',items:[{id:'0',request:'private',command:{secret:1}},{id:'2',reason:'Review this edit.'}],
    pending:{request:'secret',draft:{id:5,title:'private'}},
  })
  wire.setOnline(false)
  const publish=()=>wire.publishStatus({durable:true},{error:'Storage is full.'})
  group.again=publish
  assert.equal(publish(),true)
  assert.equal(publish(),true)
  assert.deepEqual(requests,[{op:'screen',screen:'desk',message:{
    op:'wireStatus',generation:8,revision:3,resource,props:{durable:true},
    values:{status:'offline',error:'Storage is full.',changes:[
      {id:0,state:'queued',reason:''},
      {id:2,state:'blocked',reason:'Review this edit.'},
      {id:5,state:'confirming',reason:''},
    ]},
  }}])
  store.pending=null
  group.again=undefined
  group.reject=true
  assert.equal(wire.publishStatus(),false)
  group.reject=false
  assert.equal(wire.publishStatus(),true)
  assert.equal(requests.length,3)
  assert.equal(wire.publishStatus(null),false)
  assert.equal(wire.publishStatus(undefined,{error:{token:'private'}}),false)
  assert.equal(requests.length,3)
  const {message}=requests[2]
  assert.equal(message.revision,4)
  assert.equal(message.props,undefined)
  assert.equal(message.values.error,'')
  assert.equal(message.values.changes.length,2)
})

test('status keeps string IDs distinct and rejects collisions, obsolete owners and disposal',t=>{
  const items=[{id:'01'},{id:'1'}]
  const {wire,group,store,requests}=statusBinding(t,{items})
  assert.equal(wire.publishStatus(),true)
  assert.deepEqual(requests[0].message.values.changes.map(row=>row.id),['01','1'])
  store.pending={draft:{id:'1'}}
  assert.equal(wire.publishStatus(),false)
  store.pending=null
  group.value.session.generation++
  assert.equal(wire.publishStatus({private:true}),false)
  assert.equal(requests.length,1)
  const numeric=statusBinding(t,{items,idType:'Int'})
  assert.equal(numeric.wire.publishStatus(),false)
  const retired=statusBinding(t)
  retired.wire.dispose()
  assert.equal(retired.wire.publishStatus(),false)
  assert.equal(retired.requests.length,0)
  const replaced=statusBinding(t,{start:false})
  replaced.group.value.session.generation++
  replaced.wire.sync()
  assert.equal(replaced.wire.publishStatus(),false)
  assert.equal(replaced.requests.length,0)
})

test('failed polls surface a safe error and reconnect clears it without exposing transport data',async t=>{
  let broken=true
  const {wire,requests}=statusBinding(t,{call:async()=>{
    if (broken) throw Error('private credential')
    return snapshot(1)
  }})
  const status=()=>{
    assert.equal(wire.publishStatus(),true)
    return requests.at(-1).message.values
  }
  assert.equal(status().status,'connecting')
  await turn()
  assert.equal(status().status,'offline')
  assert.match(status().error,/Sync interrupted/)
  assert.doesNotMatch(JSON.stringify(requests),/private/)
  broken=false
  wire.retry()
  await turn()
  assert.deepEqual(status(),{status:'live',changes:[],error:''})
  wire.setOnline(false)
  assert.deepEqual(status(),{status:'offline',changes:[],error:''})
})

// Model only the SessionGroup boundary. In particular, a receipt retires the
// watch. All group operations echo through onResponse synchronously.
function fixture(t,overrides={}) {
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
    ...overrides,
  }
  wire=observeGroup(group,options)
  t.after(()=>wire.dispose())
  wire.sync()
  return {wire,group,current,reads,writes,operations,states,submit,options}
}

test('only a fresh local response reaches its bound JotWire handler, once and even offline', t=>{
  const calls=[]
  const {wire,group,current,operations}=fixture(t,{onIntent:intent=>{
    calls.push(structuredClone(intent))
    if (intent.draft) intent.draft.id='handler-local'
  }})
  wire.setOnline(false)
  const message={op:'screen',screen:'desk',message:{op:'press'}}
  const intent={resource,action:'enqueue',draft:{id:'local'}}
  const frame=(value,ok=true)=>({...current,ok,screens:{desk:{ok:true,wire:value}}})
  const response=group.value=frame(intent)
  wire.sync({op:'update'},response)
  wire.sync({...message,screen:'other'},response)
  wire.sync({...message,message:{op:'wireStatus'}},response)
  wire.sync(message,frame(intent))
  wire.sync()
  assert.deepEqual(calls,[])
  wire.sync(message,response)
  wire.sync(message,response)
  assert.deepEqual(calls,[intent])
  assert.equal(intent.draft.id,'local')
  assert.deepEqual(operations,[])
  wire.sync(message,group.value=frame(intent,false))
  for (const issue of [{ok:false},{error:{code:'failed'}},{actionError:{code:'failed'}}]) {
    group.value=frame(intent)
    Object.assign(group.value.screens.desk,issue)
    wire.sync(message,group.value)
  }
  for (const invalid of [
    {...intent,resource:'other.board'}, {...intent,action:'send'}, {...intent,id:1},
    {...intent,draft:{id:''}}, {...intent,draft:{id:2**31}}, {resource,action:'leave',id:1},
  ]) wire.sync(message,group.value=frame(invalid))
  assert.equal(calls.length,1)
  const next=[{resource,action:'draft',draft:{id:0}},{resource,action:'discard',id:0},{resource,action:'leave'}]
  for (const value of next) wire.sync(message,group.value=frame(value))
  group.value=frame(intent)
  group.value.session.generation++
  wire.sync(message,group.value)
  wire.sync(message,group.value=frame(intent))
  assert.deepEqual(calls,[intent,...next])
})

async function ready(t,overrides) {
  const app=fixture(t,overrides)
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

const offlineError = {code:'offline',message:'Reconnect before publishing.'}

test('a failed poll blocks opt-in writes until a fresh response verifies the board',async t=>{
  const {wire,reads,operations,states,submit,writes}=await ready(t,{offlineError})
  wire.retry()
  await turn()
  reads[1].reject(new Error('connection reset'))
  await turn()
  assert.equal(states.at(-1),'offline')
  submit()
  await turn()
  assert.equal(writes.length,0)
  assert.deepEqual(operations.at(-1),{op:'decline',request:'write-1',error:offlineError})
  wire.retry()
  await turn()
  const checking=reads.at(-1)
  assert.equal(checking.after,null)
  submit('too-soon')
  await turn()
  assert.equal(checking.signal.aborted,true)
  assert.equal(writes.length,0)
  assert.deepEqual(operations.at(-1),{op:'decline',request:'too-soon',error:offlineError})
  checking.resolve(snapshot(9))
  reads.at(-1).resolve(snapshot(6))
  await turn()
  assert.equal(states.at(-1),'live')
  submit('explicit-resubmit')
  await turn()
  assert.equal(writes.length,1)
})

test('offline edits never poll, dispatch or replay on reconnect, even for a queued microtask',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const {wire,reads,writes,states,submit,operations}=await ready(t,{offlineError})
  submit('queued')
  wire.setOnline(false)
  assert.equal(states.at(-1),'offline')
  await turn()
  submit('offline')
  await turn()
  wire.sync()
  t.mock.timers.tick(60000)
  await turn()
  assert.equal(reads.length,1)
  assert.equal(writes.length,0)
  assert.deepEqual(operations.slice(1),['queued','offline'].map(request=>({op:'decline',request,error:offlineError})))
  wire.setOnline(true)
  wire.setOnline(true)
  await turn()
  assert.equal(reads.length,2)
  assert.equal(reads[1].after,null)
  assert.notEqual(states.at(-1),'live')
  reads[1].resolve(snapshot(5))
  await turn()
  assert.equal(states.at(-1),'live')
  assert.equal(writes.length,0)
})

test('flapping connectivity retires old polls and verifies a quiet head before going live',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const {wire,reads,states,operations}=await ready(t,{offlineError})
  t.mock.timers.tick(500)
  await turn()
  wire.setOnline(false)
  assert.equal(reads[1].signal.aborted,true)
  t.mock.timers.tick(120000)
  await turn()
  assert.equal(reads.length,2)
  wire.setOnline(true)
  await turn()
  assert.equal(reads[2].after,4)
  wire.setOnline(false)
  assert.equal(reads[2].signal.aborted,true)
  reads[1].resolve(snapshot(9))
  reads[2].resolve(snapshot(8))
  await turn()
  assert.equal(operations.length,1)
  assert.equal(states.at(-1),'offline')
  wire.retry()
  await turn()
  assert.notEqual(states.at(-1),'live')
  assert.equal(reads[3].after,4)
  reads[3].resolve(null)
  await turn()
  assert.equal(states.at(-1),'live')
  assert.equal(operations.length,1)
  t.mock.timers.tick(500)
  await turn()
  assert.equal(reads.length,5)
})

test('a disconnect after dispatch is uncertain once, even if the old transport later succeeds',async t=>{
  const {wire,reads,writes,operations,states,submit}=await ready(t,{offlineError})
  submit()
  await turn()
  assert.equal(states.at(-1),'saving')
  wire.setOnline(false)
  wire.setOnline(false)
  assert.equal(writes[0].signal.aborted,true)
  assert.equal(states.at(-1),'offline')
  await turn()
  assert.deepEqual(operations.slice(1),[{op:'uncertain',request:'write-1'}])
  assert.equal(reads.length,1)
  wire.setOnline(true)
  await turn()
  assert.equal(reads[1].after,null)
  reads[1].resolve(snapshot(6))
  await turn()
  writes[0].resolve(snapshot(5))
  await turn()
  assert.equal(operations.at(-1).request,'reconcile')
  assert.equal(operations.at(-1).cursor,6)
  assert.equal(writes.length,1)
  assert.equal(states.at(-1),'live')
})

test('suspended bootstrap and its callbacks cannot cross a session boundary',async t=>{
  const {wire,reads,operations,current}=fixture(t,{offlineError})
  wire.setOnline(false)
  await turn()
  assert.equal(reads.length,0)
  wire.retry()
  await turn()
  assert.equal(reads.length,1)
  current.session.generation++
  wire.sync()
  wire.setOnline(false)
  wire.setOnline(true)
  reads[0].resolve(snapshot(5))
  await turn()
  assert.equal(operations.length,0)
  assert.equal(reads.length,1)
  assert.equal(reads[0].signal.aborted,true)
})

test('an online notification after a quiet tab rechecks even without a preceding offline event',async t=>{
  const {wire,reads,writes,states,submit,operations}=await ready(t,{offlineError})
  wire.setOnline(true)
  await turn()
  assert.equal(reads[1].after,4)
  assert.equal(states.at(-1),'connecting')
  submit()
  await turn()
  assert.equal(writes.length,0)
  assert.equal(operations.at(-1).op,'decline')
})

for (const online of [true,false]) test('disposing before dispatch retires unsent edits when '+(online?'online':'offline'),async t=>{
  const {wire,group,current,submit,writes,operations,options}=await ready(t,{offlineError})
  if (!online) wire.setOnline(false)
  submit()
  wire.dispose()
  const next=observeGroup(group,{...options,offlineError:undefined})
  t.after(()=>next.dispose())
  next.sync()
  await turn()
  assert.equal(writes.length,0)
  assert.equal(current.writes.length,0)
  assert.equal(current.reads.length,1)
  assert.deepEqual(operations.at(-1),{op:'decline',request:'write-1',error:offlineError})
})

test('automatic delivery runs only behind a verified watch and stops synchronously on a new owner',async t=>{
  const states=[]
  const {reads,wire,current,submit,writes}=fixture(t,{outbox:{setOnline:on=>states.push(on)}})
  await turn()
  assert.deepEqual(states,[false])
  reads[0].resolve(snapshot(1))
  await turn()
  assert.deepEqual(states,[false,true])
  wire.retry()
  assert.equal(states.at(-1),false)
  await turn()
  reads[1].resolve(null)
  await turn()
  assert.equal(states.at(-1),true)
  submit()
  assert.equal(states.at(-1),false,'the foreground write retires this watch before dispatch')
  await turn()
  writes[0].resolve(snapshot(2))
  await turn()
  assert.equal(states.at(-1),true)
  current.session.generation++
  wire.sync()
  assert.equal(states.at(-1),false)
  wire.setOnline(true)
  assert.equal(states.at(-1),false)
})

test('failed polls, suspension and teardown stop the outbox until a fresh read succeeds',async t=>{
  const transitions=[]
  const {wire,reads}=await ready(t,{outbox:{setOnline:on=>transitions.push(on)}})
  wire.setOnline(false)
  wire.setOnline(true)
  await turn()
  assert.deepEqual(transitions,[false,true,false])
  reads[1].reject(Error('no route'))
  await turn()
  assert.equal(transitions.at(-1),false)
  wire.retry()
  await turn()
  reads[2].resolve(snapshot(7))
  await turn()
  assert.equal(transitions.at(-1),true)
  wire.dispose()
  assert.equal(transitions.at(-1),false)
})

test('release without a pending read immediately pauses scheduled delivery',async t=>{
  const states=[]
  const {wire,current}=await ready(t,{outbox:{setOnline:on=>states.push(on)}})
  current.observations=[]
  wire.sync()
  assert.deepEqual(states,[false,true,false])
})
