import {test} from 'node:test'
import {strict as assert} from 'node:assert'
import {createBrowserSession} from '../host/wire-session.mjs'

const event='a'.repeat(48),sessionId='b'.repeat(48),token='c'.repeat(48)
const marker={account:'desk',event,sessionId}
const grant={id:'desk',event,sessionId,token,resumeSeconds:2592000}
function setup(initial=null) {
  let value=JSON.stringify(initial)
  const calls=[]
  const api={
    getItem:()=>value,
    setItem:(_,next)=>{value=next},
    removeItem:()=>{value=null}
  }
  const sessions=createBrowserSession({
    key:'test',acceptAccount:id=>['desk','guest'].includes(id),
    storage:()=>api,post:async(path,body)=>{calls.push({path,body});return grant}
  })
  return {sessions,calls,api}
}

test('a short login writes nothing and a grant saves only its public marker',async()=>{
  const {sessions,calls,api}=setup()
  assert.equal(sessions.accept({id:'desk',event,token}),null)
  assert.equal(sessions.read(),null)
  const saved=sessions.accept({...grant,password:'ignored',resumeToken:'ignored'})
  assert.deepEqual(saved,marker)
  assert.deepEqual(JSON.parse(api.getItem()),marker)
  await sessions.resume(saved)
  sessions.accept({...grant,resumeSeconds:1},saved)
  assert.deepEqual(calls,[{path:'/session/resume',body:marker}])
})

test('a malformed, bearer-shaped or mismatched grant cannot become a saved login',()=>{
  for (const value of [{sessionId:token},{sessionId:event},{sessionId:null},{id:'unknown'},
    {event:'wrong'},...['3600',0,-1,1.5,2592001,undefined].map(resumeSeconds=>({resumeSeconds}))]) {
    const {sessions}=setup()
    assert.throws(()=>sessions.accept({...grant,...value}),/invalid-grant/)
    assert.equal(sessions.read(),null)
  }
  for (const mismatch of [{id:'guest'},{event:'d'.repeat(48)},{sessionId:'e'.repeat(48)}]) {
    const {sessions}=setup(marker)
    assert.throws(()=>sessions.accept({...grant,...mismatch},marker),/invalid-grant/)
    assert.deepEqual(sessions.read(),marker)
  }
})

test('invalid storage cannot initiate resume, and stale tabs cannot clear a replacement',async()=>{
  for (const bad of [{...marker,token},{...marker,account:'unknown'},{...marker,sessionId:null}]) {
    assert.equal(setup(bad).sessions.read(),null)
  }
  const replacement={...marker,sessionId:'d'.repeat(48)}
  const {sessions,calls}=setup(replacement)
  await assert.rejects(sessions.resume(marker),/session-changed/)
  await assert.rejects(sessions.login(()=>assert.fail('Stale tab sent credentials')),/session-changed/)
  assert.throws(()=>sessions.accept(grant,marker),/session-changed/)
  assert.equal(sessions.clear(marker),false)
  await sessions.forget(marker)
  assert.deepEqual(calls,[])
  assert.deepEqual(sessions.read(),replacement)
})

test('forget clears the opt-in synchronously and blocked storage triggers revocation',async()=>{
  const {sessions,calls,api}=setup(marker)
  const done=sessions.forget(marker)
  assert.equal(sessions.read(),null)
  await done
  api.setItem=()=>{throw Error('storage disabled')}
  assert.throws(()=>sessions.accept(grant),/session-storage/)
  assert.deepEqual(calls,Array(2).fill({path:'/session/forget',body:marker}))
  assert.equal(sessions.read(),null)
})
