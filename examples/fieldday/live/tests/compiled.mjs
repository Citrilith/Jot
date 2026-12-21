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
