// A real JotKit group per guest, with the compiled screen and a fresh
// Rust authority. No browser download, network service or shared data.
import {test} from 'node:test'
import {strict as assert} from 'node:assert'
import {once} from 'node:events'
import {spawn} from 'node:child_process'
import {mkdtempSync, readFileSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {JSDOM} from 'jsdom'
import {openModel} from '../build/public/host/wasm.mjs'
import {mountGroup} from '../build/public/host/dom.mjs'
import {observeGroup} from '../build/public/host/wire.mjs'

test('two compiled Fieldday sessions contest one seat and the loser can reuse the draft', {timeout:15000}, async t=>{
  const build = fileURLToPath(new URL('../build/',import.meta.url))
  const dir = mkdtempSync(join(tmpdir(),'fieldday-smoke-'))
  const server = spawn(join(build,'fieldday-server'), [
    '--site',join(build,'public'),'--data',join(dir,'state.json'),'--port','0',
  ], {stdio:['ignore','pipe','inherit']})
  t.after(async ()=>{
    if (server.pid && server.exitCode === null && server.kill()) await once(server,'exit')
    rmSync(dir,{recursive:true,force:true})
  })
  const url = await new Promise((resolve,reject)=>{
    server.stdout.once('data',chunk=>resolve(String(chunk).trim()))
    server.once('error',reject)
    server.once('exit',()=>reject(new Error('Fieldday closed during startup.')))
  })
  assert.match(url,/^http:\/\/127\.0\.0\.1:\d+\/$/)
  async function post(path,body,token,signal) {
    const r = await fetch(url+path,{
      method:'POST',signal,body:JSON.stringify(body),
      headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{})},
    })
    const value = await r.json()
    return r.ok ? value : {error:value}
  }
  const desk = await post('login',{account:'desk'})
  assert.equal(desk.id,'desk')
  assert.equal(desk.organizer,true)
  const command = {kind:'create',id:0,version:0,name:'',email:'',title:'One seat',place:'Test lawn',
    time:'8:00 AM',category:'Workshop',seats:1,detail:'Test session'}
  const created = await post('commit',{request:'create',command},desk.token)
  assert.equal(created.cursor,2)

  const module = await WebAssembly.compile(readFileSync(join(build,'public','fieldday.wasm')))
  const releases = Promise.withResolvers()
  let bookings = 0, fullReads = 0
  const mount = async account=>{
    const {token} = await post('login',{account})
    const {window} = new JSDOM('<div id="root"></div>',{url})
    const root = window.document.getElementById('root')
    const model = await openModel(module)
    let wire
    const group = mountGroup({fieldday:root},model,{ownModel:true,onResponse:()=>wire?.sync()})
    let settled = Promise.withResolvers()
    wire = observeGroup(group,{
      screen:'fieldday',resource:'live.board',scope:account,layout:'festival-v1',interval:60000,
      async read({after,signal}) {
        if (after === null) fullReads++
        const r = await fetch(url+'snapshot'+(after===null?'':'?after='+after),{signal,headers:{authorization:'Bearer '+token}})
        if (r.status === 204) return null
        return r.json()
      },
      async write({command,request,signal}) {
        if (command.kind === 'book') {
          if (++bookings === 2) releases.resolve()
          await releases.promise
        }
        return post('commit',{command,request},token,signal)
      },
      onStatus(state) {
        if (state === 'live') settled.resolve()
        if (state === 'error' || state === 'offline') settled.reject(new Error(state))
      },
    })
    t.after(()=>{wire.dispose();group.dispose();window.close()})
    group.changeSession(true)
    const ready = group.request({op:'screen',screen:'fieldday',message:{
      op:'wireStatus',revision:group.value.screens.fieldday.revision,generation:group.value.session.generation,
      resource:'live.board',values:{status:'live',error:'',changes:[]},
      props:{durable:true,cached:[],saved:[],received:null},
    }})
    assert.equal(ready.ok,true)
    wire.sync()
    await settled.promise
    const part = name=>root.querySelector('[data-part="'+name+'"]')
    function fill(name,value) {
      const label = [...root.querySelectorAll('label')].find(node=>node.textContent===name)
      const input = label?.control
      assert.ok(input,'Missing '+name)
      input.value = value
      input.dispatchEvent(new window.Event('input',{bubbles:true}))
    }
    const click = name=>{
      const button = part(name)
      assert.ok(button && !button.disabled,'Unavailable action '+name)
      button.click()
    }
    const commit = async name=>{
      settled = Promise.withResolvers()
      click(name)
      await settled.promise
    }
    click('reserve')
    assert.match(root.textContent,/One seat/)
    fill('Full name','Same Name')
    fill('Email',account+'@example.test')
    return {root,part,click,commit,wire,account}
  }
  const both = await Promise.all([mount('rowan'),mount('mira')])
  await Promise.all(both.map(g=>g.commit('confirm')))
  assert.equal(bookings,2)
  assert.equal(fullReads,3,'one first read per guest and a recheck after the refusal')
  const [first,other] = both[0].part('pass') ? both : [both[1],both[0]]
  assert.equal(first.part('number').textContent,'FD-108')
  assert.match(other.part('problem').textContent,/last seat/i)
  assert.equal(other.part('confirm').disabled,true)
  assert.equal(other.part('pass'),null)
  first.click('ask')
  await first.commit('release')
  const refreshed = new Promise(resolve=>{
    const observer = new other.root.ownerDocument.defaultView.MutationObserver(()=>{
      if (!other.part('confirm').disabled) {
        observer.disconnect()
        resolve()
      }
    })
    observer.observe(other.root,{attributes:true,subtree:true})
  })
  other.wire.retry()
  await refreshed
  assert.equal(other.part('problem'),null)
  await other.commit('confirm')
  assert.equal(other.part('number').textContent,'FD-109')
  assert.equal(fullReads,3,'confirmations must not reread the whole board')
  assert.ok(other.part('pass').textContent.includes(other.account+'@example.test'))
})

async function organizer(t) {
  const model=await openModel(readFileSync(new URL('../build/public/fieldday.wasm',import.meta.url)))
  t.after(()=>model.close())
  const seed=JSON.parse(readFileSync(new URL('../seed.json',import.meta.url)))
  const {open,...fields}=seed.events[0]
  const base={...fields,version:1}
  const shared={...base,open,taken:2,arrived:1}
  const board={id:'studio',name:'Studio',organizer:true,events:[shared],tickets:[]}
  let frame=model({op:'view'})
  function send(m) {
    frame=model(m)
    assert.equal(frame.ok,true,JSON.stringify(frame.error))
  }
  const message=payload=>({op:'screen',screen:'fieldday',message:{...payload,revision:frame.screens.fieldday.revision}})
  const local=payload=>send(message(payload))
  const props=(connected,saved,cached=[],changes=[],error='')=>local({
    op:'wireStatus',resource:'live.board',generation:frame.session.generation,
    values:{status:connected?'live':'offline',changes,error},props:{durable:true,cached,saved,received:null}
  })
  function lookup(match,n=frame.screens.fieldday.view) {
    if (match(n)) return n
    for (const node of n.children??[]) {
      const result=lookup(match,node)
      if (result) return result
    }
  }
  const part=name=>lookup(n=>n.attrs?.part===name)
  const field=name=>lookup(n=>n.attrs?.name===name)
  const click=name=>message({op:'press',event:part(name).on.press.event})
  const press=name=>send(click(name))
  const change=(name,value)=>local({op:'edit',field:field(name).field,value})
  const publish=()=>local({op:'submit',form:part('createForm').form})
  const refresh=()=>send({op:'update',watch:frame.observations[0].watch,cursor:shared.version,value:board})
  send({op:'session',active:true,revision:frame.revision})
  return {model,shared,board,base,send,props,part,field,click,press,change,publish,refresh,
    get frame(){return frame},get screen(){return frame.screens.fieldday}}
}

test('JotScript can draft and explicitly enqueue a cached session before the board loads',async t=>{
  const app=await organizer(t)
  const {model,base,props,part,press,click,change,publish,send}=app
  const resource='live.board'
  props(false,[],[base])
  const pending=app.frame.reads
  assert.equal(pending.length,1)
  assert.equal(app.screen.wire,undefined)
  press('editCached')
  assert.equal(part('saveOffline').attrs.disabled,true)
  change('venue','   ')
  assert.equal(app.screen.wire.action,'draft','incomplete edits are drafts, never deliveries')
  assert.equal(part('saveOffline').attrs.disabled,true)
  const disabled=model(click('saveOffline'))
  assert.equal(disabled.error.code,'disabled')
  assert.equal(disabled.screens.fieldday.wire,undefined)
  publish()
  assert.equal(app.screen.error.code,'validation')
  assert.equal(app.screen.wire,undefined)

  const draft={id:1,base,local:{...base,place:'Rooftop'}}
  change('venue','Rooftop')
  assert.deepEqual(app.screen.wire,{action:'draft',resource,draft})
  send({op:'view'})
  assert.equal(app.screen.wire,undefined,'view cannot replay the draft')
  props(false,[draft],[base])
  assert.equal(app.screen.wire,undefined,'host feedback cannot issue a second intent')
  press('draftBack')
  assert.deepEqual(app.screen.wire,{action:'leave',resource})
  press('resume')
  press('discard')
  assert.deepEqual(app.screen.wire,{action:'discard',resource,id:1})

  props(false,[],[base])
  press('editCached')
  change('venue','Rooftop')
  publish()
  assert.equal(app.screen.wire,undefined,'offline form submit is not authorization to sync')
  const request=click('saveOffline')
  send(request)
  assert.deepEqual(app.screen.wire,{action:'enqueue',resource,draft})
  assert.deepEqual(app.frame.reads,pending,'enqueue must not start or replace the pending board request')
  assert.deepEqual(app.frame.writes,[])
  const replay=model(request)
  assert.equal(replay.error.code,'stale-event')
  assert.equal(replay.screens.fieldday.wire,undefined)
  send({op:'view'})
  assert.equal(app.screen.wire,undefined,'the enqueue intent is consumed once')
  props(false,[draft],[base],[{id:1,state:'queued',reason:''}])
  assert.equal(app.screen.wire,undefined)
  assert.ok(part('queued'))
  assert.equal(part('saveOffline'),undefined)
})

test('JotScript reads status before a board, keeps typed IDs and cannot publish through status',async t=>{
  const app=await organizer(t)
  const {base,props,part,press,change,model,send}=app
  const row={id:1,base,local:{...base,place:'River path'}}
  const changes=[{id:1,state:'blocked',reason:'Review the location.'},
    {id:0,state:'queued',reason:''}]
  props(false,[row],[base],changes,'Connection interrupted.')
  assert.match(JSON.stringify(part('pendingSummary').content),/2 pending changes/)
  assert.match(JSON.stringify(part('syncError').content),/Connection interrupted/)
  assert.match(JSON.stringify(part('resumeRow')),/Review changes/)
  press('resume')
  assert.match(JSON.stringify(part('stopped').content),/Review the location/)
  assert.equal(part('saveOffline'),undefined)
  const update=(status,entries=[])=>({op:'screen',screen:'fieldday',message:{
    op:'wireStatus',resource:'live.board',generation:app.frame.session.generation,
    revision:app.screen.revision,values:{status,changes:entries,error:''}
  }})
  const reconnect=update('connecting',[{id:1,state:'confirming',reason:''}])
  const bad=model(update('live',[{id:'1',state:'queued',reason:''}]))
  assert.equal(bad.ok,false)
  assert.equal(bad.error.code,'invalid-wire-status')
  send(reconnect)
  assert.equal(part('syncError'),undefined)
  assert.ok(part('confirming'))
  assert.equal(part('queued'),undefined)
  assert.equal(app.screen.wire,undefined)
  assert.equal(model(reconnect).error.code,'stale-event')
  send(update('connecting'))
  assert.ok(part('connecting'))
  send(update('offline'))
  assert.equal(part('confirming'),undefined)
  change('venue','Keep this')
  send(update('live'))
  assert.equal(app.field('venue').attrs.value,'Keep this')
  assert.equal(app.frame.writes.length,0)
  assert.equal(app.screen.wire,undefined)
  press('draftBack')
  assert.equal(part('pendingSummary'),undefined)
})

test('an offline organizer draft merges against the exact reviewed version',async t=>{
  const app=await organizer(t)
  const {shared,board,base,send,props,part,field,press,change,publish,refresh}=app
  props(true,[])
  send({op:'observe',generation:app.frame.session.generation,scope:'local',layout:'festival-v1',
    request:app.frame.reads[0].request,cursor:1,value:board})
  press('organize')
  press('editSession')
  assert.equal(part('publish').attrs.disabled,true,'an unchanged editor has no draft to stage')
  publish()
  assert.equal(app.frame.writes.length,0,'submitting an unchanged form must not send a command')
  change('venue','Temporary change')
  assert.equal(part('publish').attrs.disabled,false)
  change('venue','Eastbank Landing')
  assert.equal(part('publish').attrs.disabled,true,'reverting the last edit disables saving')
  props(false,[])
  change('venue','Patio')
  change('description','Local instructions')
  const row={id:1,base,local:{...base,place:'Patio',detail:'Local instructions'}}
  assert.deepEqual(app.screen.wire,{action:'draft',resource:'live.board',draft:row})
  assert.equal(part('publish').attrs.disabled,true)
  publish()
  assert.equal(app.screen.wire,undefined)
  assert.equal(app.frame.writes.length,0)
  Object.assign(shared,{version:2,place:'Studio',title:'Updated program'})
  refresh()
  props(true,[row])
  assert.match(JSON.stringify(part('reviewSummary').content),/One field changed/)
  assert.equal(part('merge').attrs.disabled,true)
  press('mine')
  assert.equal(part('merge').attrs.disabled,false)
  const oldReview=app.click('merge')
  Object.assign(shared,{version:3,place:'Annex'})
  refresh()
  const stale=app.model(oldReview)
  assert.equal(stale.error.code,'stale-event')
  assert.equal(stale.screens.fieldday.wire,undefined)
  assert.equal(part('merge').attrs.disabled,true,'a new version requires a fresh choice')
  press('theirs')
  press('merge')
  const reviewed={...base,version:3,place:'Annex',title:'Updated program'}
  assert.deepEqual(app.screen.wire,{action:'draft',resource:'live.board',
    draft:{id:1,base:reviewed,local:{...reviewed,detail:'Local instructions'}}})
  assert.equal(field('venue').attrs.value,'Annex')
  assert.equal(field('title').attrs.value,'Updated program')
  assert.equal(field('description').attrs.value,'Local instructions')
  assert.equal(app.frame.writes.length,0)
  publish()
  assert.equal(app.screen.wire,undefined)
  assert.equal(app.frame.writes.length,1)
  assert.equal(app.frame.writes[0].args[0].version,3)
})

test('review ignores surrounding whitespace and requires a fresh choice after editing',async t=>{
  const app=await organizer(t)
  const {board,base,shared,part,field,press,props,send,change,refresh}=app
  props(true,[])
  send({op:'observe',generation:app.frame.session.generation,scope:'local',layout:'festival-v1',
    request:app.frame.reads[0].request,cursor:1,value:board})
  press('organize')
  press('editSession')
  change('venue','  '+base.place+'  ')
  change('title','My program')
  Object.assign(shared,{version:2,title:'Shared program',place:'Remote room'})
  refresh()
  assert.match(JSON.stringify(part('reviewSummary').content),/One field/)
  press('mine')
  assert.equal(part('merge').attrs.disabled,false)
  change('venue','Another room')
  assert.match(JSON.stringify(part('reviewSummary').content),/2 fields/)
  assert.equal(part('merge').attrs.disabled,true)
  press('mine')
  assert.equal(part('merge').attrs.disabled,true,'one remaining choice is still required')
  change('venue','  '+base.place+'  ')
  assert.equal(part('merge').attrs.disabled,true,'changing a field resets the previous review')
  press('mine')
  press('merge')
  assert.equal(field('venue').attrs.value,'Remote room')
  assert.equal(field('title').attrs.value,'My program')
  assert.equal(app.screen.wire.action,'draft')
  assert.deepEqual(app.frame.writes,[])
})
