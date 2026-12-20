// Integration check for a live, ephemeral Rust service. Run the named CLI
// example on loopback only. Do not reuse a user's service or account.
import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { buildGroup } from './resources/build-group.mjs'
import { openGroup } from './resources/group-check.mjs'

if (!process.argv[2]) throw Error('Pass the compiled Rust account example as the first argument.')
const binary=buildGroup()
const service=spawn(process.argv[2],[],{stdio:['ignore','pipe','inherit']})
const exit=once(service,'exit')
const lines=createInterface({input:service.stdout})[Symbol.asyncIterator]()
let app
try {
  const {value:origin}=await lines.next()
  assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/)
  app=await openGroup(binary)
  let account='a'
  const {step,screen,login,check}=app
  async function call(path,data){
    const result=await fetch(origin+path,{method:data?'PATCH':'GET',redirect:'error',
      headers:{'x-jot-example':account,'content-type':'application/json'},
      body:data?JSON.stringify(data):undefined,signal:AbortSignal.timeout(4000)})
    return {ok:result.ok,status:result.status,body:await result.json()}
  }
  async function stats(profiles,lists,saves) {
    const {body}=await call('/stats')
    assert.deepEqual(body,{profiles,lists,saves})
    console.log('Account',account,'HTTP requests',body)
  }
  const resolve=(request,value)=>step({op:'resolve',request,value})
  async function profile(name,first=true){
    assert.equal(app.frame.reads.length,1)
    const read=app.frame.reads[0]
    assert.equal(read.method,'app/api.getCurrentUser')
    const user=await call('/profile')
    assert.equal(user.ok,true)
    await resolve(read.request,user.body)
    check(name)
    if (first) {
      const lists=app.frame.reads
      assert.deepEqual(lists.map(r=>r.resource).sort(),['account.activity','account.notifications'])
      const answers=await Promise.all(lists.map(r=>{
        assert.deepEqual(r.args,[account])
        return call('/'+r.method.split('.').pop())
      }))
      for(const [i,r] of lists.entries()) await resolve(r.request,answers[i].body)
    }
    assert.deepEqual(app.frame.reads,[])
  }
  const edit=value=>screen('profile','edit',{field:0,value})
  const submit=async value=>{
    await edit(value)
    const out=await screen('profile','submit',{form:0})
    const [write]=out.writes
    assert.equal(out.writes.length,1)
    assert.equal(write.method,'app/api.updateUser')
    assert.deepEqual(write.args,[{name:value.trim()}])
    return {request:write.request,...await call('/profile',write.args[0])}
  }
  const draft=()=>app.frame.screens.profile.view.children[1].children[0].attrs.value
  await step({op:'view'})
  await login()
  await profile('Sam')
  await stats(1,2,0)
  await screen('home','edit',{field:0,value:'Private note'})
  const write=await submit(' Ada   L. ')
  assert.equal(write.status,200)
  assert.equal(write.body.name,'Ada L.')
  await edit('Newer draft')
  await step({op:'confirm',request:write.request,value:write.body})
  check('Ada L.')
  assert.equal(draft(),'Newer draft')
  assert.equal(app.frame.screens.home.view.children[1].attrs.value,'Private note')
  assert.deepEqual(app.frame.reads,[])
  await stats(1,2,1)
  const bad=await submit('Bea')
  assert.equal(bad.status,409)
  await step({op:'decline',request:bad.request,error:bad.body})
  check('Ada L.')
  assert.equal(draft(),'Bea')
  assert.match(JSON.stringify(app.frame.screens.profile),/That name is taken/)
  assert.doesNotMatch(JSON.stringify(app.frame.screens.home),/That name is taken/)
  await stats(1,2,2)
  const lost=await submit('Taylor')
  assert.equal(lost.status,200)
  await step({op:'uncertain',request:lost.request})
  assert.deepEqual(app.frame.writes,[])
  await profile('Taylor',false)
  await stats(2,2,3)
  const old=await submit('Late reply')
  account='b'
  await login()
  assert.doesNotMatch(JSON.stringify(app.frame),/Private note|Taylor|Late reply|Ada L\./)
  await profile('Bea')
  await step({op:'confirm',request:old.request,value:old.body},'stale-write')
  check('Bea')
  assert.equal(draft(),'')
  await stats(1,2,0)
  await login(false)
  assert.doesNotMatch(JSON.stringify(app.frame),/Private note|Bea|Late reply/)
  console.log('Native and WebAssembly returned identical results for',app.count,'requests with the live Rust service.')
} finally {
  service.kill()
  await exit
  if(app)await app.close()
}
