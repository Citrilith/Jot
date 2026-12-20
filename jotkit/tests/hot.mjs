import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { devSession } from '../cli/hot.mjs'

function bridge(t) {
  const {window:win}=new JSDOM('<div id="app"><input></div>',{url:'https://jot.localhost/'})
  const root = win.document.querySelector('#app')
  const snapshot = {schema:'model',model:{count:3}}
  const calls=[],closed=[]
  function create(name) {
    const send = input=>{
      calls.push([name,input.op])
      if (input.op==='save') return {ok:true,saved:snapshot}
      if (input.op==='restore') {
        assert.equal(input.saved,snapshot)
        return response
      }
      return {ok:true,view:{children:[]},name}
    }
    send.close = ()=>closed.push(name)
    return send
  }
  let count=0,response={ok:true,view:{children:[]}}
  const hot=devSession(create('old'),new Uint8Array(),async()=>create(++count),'app',root)
  const app={value:{ok:true,view:{children:[]}},request:hot.send}
  hot.start(app)
  const refresh=win[Symbol.for('jot.dev.session')]
  const update=(current=async()=>true)=>refresh({id:'app',program:{}},current)
  t.after(()=>{if(win[Symbol.for('jot.dev.session')]) hot.send.close();win.close()})
  return {app,hot,win,root,update,refresh,calls,closed,restore:next=>{response=next}}
}

test('the candidate must be current and restored before changing a single live sender',async t=>{
  const {hot,app,update,calls,closed,refresh}=bridge(t)
  assert.equal(await refresh({id:'other'},async()=>true),'shell')
  assert.equal(await update(async()=>false),'retry')
  assert.deepEqual(calls,[[1,'load']])
  assert.equal(await update(),'updated')
  assert.deepEqual(calls.slice(1),[[2,'load'],['old','save'],[2,'restore'],[2,'view']])
  assert.deepEqual(closed,[1,'old'])
  assert.equal(app.request({op:'press'}).name,2)
  const pending=update(async()=>{hot.send.close();return true})
  assert.equal(await pending,'retry')
  assert.deepEqual(closed,[1,'old',2,3])
})

test('account data, writes, composition and form drafts stay with their existing owner',async t=>{
  const {app,win,root,update,calls,closed}=bridge(t)
  const input=root.querySelector('input')
  for (const key of ['session','reads','writes','needsProps']) {
    app.value[key]={}
    assert.equal(await update(),'owner')
    delete app.value[key]
  }
  input.dispatchEvent(new win.Event('compositionstart'))
  assert.equal(await update(),'retry')
  input.dispatchEvent(new win.Event('compositionend'))
  input.type='password'
  assert.equal(await update(),'draft')
  input.type='text'
  const form=root.appendChild(win.document.createElement('form'))
  form.append(input)
  input.dispatchEvent(new win.Event('input',{bubbles:true}))
  assert.equal(await update(),'draft')
  assert.ok(!calls.some(c=>c[1]==='save'))
  assert.equal(closed.length,7)
})

test('rejected snapshots, changed editor values and a failed paint leave the old model usable',async t=>{
  const {app,hot,update,closed,restore}=bridge(t)
  restore({ok:false})
  assert.equal(await update(),'schema')
  restore({ok:true,view:{children:[{tag:'field',attrs:{value:'Lost'}}]}})
  assert.equal(await update(),'draft')
  restore({ok:true,view:{children:[]}})
  app.request=message=>{
    const view=hot.send(message)
    if (view.name!=='old') throw new Error('paint failed')
    return view
  }
  await assert.rejects(update(),/paint failed/)
  assert.deepEqual(closed,[1,2,3])
  assert.equal(app.request({op:'press'}).name,'old')
})
