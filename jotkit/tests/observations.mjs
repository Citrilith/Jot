import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { buildGroup } from './resources/build-group.mjs'
import { openGroup } from './resources/group-check.mjs'

test('one snapshot and a checked continuation across three independent compiled roots',async t=>{
  const app=await openGroup(buildGroup(process.env.JOT_RELEASE==='1',{observe:true}))
  t.after(app.close)
  const {step,screen,login,check}=app
  const user=(name,id='a')=>({id,name})
  const draft=()=>app.frame.screens.profile.view.children[1].children[0].attrs.value
  const note=()=>app.frame.screens.home.view.children[1].attrs.value
  const edit=value=>screen('profile','edit',{field:0,value})
  const observe=(request,cursor,value)=>({
    op:'observe',request,generation:app.frame.session.generation,scope:'team:1',layout:'user-v1',cursor,value,
  })
  async function unchanged(input,code) {
    const old=app.frame
    const out=await step(input,code)
    for(const k of ['revision','session','screens','observations','reads','writes']) {
      assert.deepEqual(out[k],old[k],k+' changed on '+code)
    }
  }
  await step({op:'view'})
  const start=await login()
  assert.equal(start.reads.length,1)
  const first=observe(start.reads[0].request,5,user('Sam'))
  await unchanged({...first,generation:first.generation+1},'stale-watch')
  await unchanged({...first,value:{name:'missing id'}},'invalid-reply')
  await unchanged({...first,scope:''},'bad-observation')
  const snap=await step(first)
  check('Sam')
  assert.equal(snap.observations.length,1)
  const [{watch,resource,cursor}]=snap.observations
  assert.equal(resource,'account.user')
  assert.equal(cursor,5)
  await unchanged(first,'stale-read')
  assert.deepEqual(snap.reads.map(r=>r.args),[['a'],['a']])
  for(const r of snap.reads) await step({op:'resolve',request:r.request,value:[]})
  await screen('home','edit',{field:0,value:'Keep my note'})
  await edit('A draft')
  const old=app.frame.screens.profile.revision
  const patch={op:'patch',watch,base:5,cursor:7,set:{name:'Chris'}}
  for(const delta of [{generation:0},{scope:'team:2'},{layout:'user-v2'},{id:'unknown'}]){
    await unchanged({...patch,watch:{...watch,...delta}},'stale-watch')
  }
  await unchanged({...patch,base:6},'snapshot-required')
  await unchanged({...patch,set:{name:0}},'invalid-reply')
  await unchanged({...patch,set:{unknown:'field'}},'invalid-reply')
  await unchanged({...patch,set:{id:'b'}},'invalid-reply')
  await unchanged({...patch,cursor:2**53},'bad-observation')
  await unchanged({...patch,set:{name:'x'.repeat(65536)}},'observation-limit')
  await unchanged({...patch,action:'submit'},'bad-observation')
  const next=await step(patch)
  assert.equal(next.observations[0].cursor,7)
  check('Chris')
  assert.deepEqual(next.reads,[])
  assert.deepEqual(next.writes,[])
  assert.equal(draft(),'A draft')
  assert.equal(note(),'Keep my note')
  await screen('profile','edit',{field:0,value:'Obsolete',revision:old},'stale-event')
  assert.equal(draft(),'A draft')
  await unchanged(patch,'stale-cursor')
  const ok=await step({op:'check',watch,head:7})
  assert.equal(ok.revision,next.revision)
  await unchanged({op:'check',watch,head:6},'stale-cursor')
  await unchanged({op:'check',watch,head:10},'snapshot-required')
  const snapshot={op:'update',watch,cursor:10,value:user('Kim')}
  await unchanged({...snapshot,value:user('Cross-account','b')},'invalid-reply')
  await step(snapshot)
  check('Kim')
  assert.equal(draft(),'A draft')
  await unchanged({...snapshot,cursor:8},'stale-cursor')
  const writing=await screen('profile','submit',{form:0})
  assert.equal(writing.writes.length,1)
  assert.deepEqual(writing.observations,[])
  await unchanged({...snapshot,cursor:11},'stale-watch')
  await edit('Newer text')
  await step({op:'confirm',request:writing.writes[0].request,value:user('Saved')})
  check('Saved')
  assert.equal(draft(),'Newer text')
  assert.deepEqual(app.frame.reads,[])
  const refresh=()=>screen('settings','refresh',{resource:'account.user'})
  const connect=async cursor=>{
    const v=await refresh()
    assert.equal(v.reads.length,1)
    assert.deepEqual(v.observations,[])
    return (await step(observe(v.reads[0].request,cursor,user('Reconnected')))).observations[0].watch
  }
  const second=await connect(14)
  assert.notDeepEqual(second,watch)
  await unchanged({...snapshot,cursor:15},'stale-watch')
  await step({op:'release',watch:second})
  assert.deepEqual(app.frame.observations,[])
  check('Reconnected')
  assert.equal(draft(),'Newer text')
  await unchanged({...snapshot,watch:second,cursor:15},'stale-watch')
  const third=await connect(16)
  const fourth=await connect(17)
  await unchanged({...snapshot,watch:third,cursor:18},'stale-watch')
  const signedOut=await login(false)
  assert.deepEqual(signedOut.observations,[])
  await unchanged({...snapshot,watch:fourth,cursor:19},'stale-watch')
  assert.doesNotMatch(JSON.stringify(app.frame),/Newer text|Keep my note|Reconnected|team:1/)
  const fresh=await login()
  await unchanged({...snapshot,watch:fourth,cursor:19},'stale-watch')
  await unchanged(first,'stale-watch')
  await step({op:'resolve',request:fresh.reads[0].request,value:user('Another','b')})
  assert.deepEqual(app.frame.observations,[])
  check('Another')
  assert.equal(draft(),'')
  assert.equal(note(),'')
  t.diagnostic(app.count+' identical observed native and WebAssembly responses')
})
