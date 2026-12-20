import assert from 'node:assert/strict'
import { before, test } from 'node:test'
import { JSDOM } from 'jsdom'
import { hydrate } from '../host/dom.mjs'
import { hydrateWhen } from '../host/lazy.mjs'
import { openModel } from '../host/wasm.mjs'
import { buildFixture } from './hydration-fixture.mjs'

let alpha, beta
before(() => {
  alpha = buildFixture('note', ['--field-scope','alpha'])
  beta = buildFixture('note', ['--field-scope','beta'])
})

function page(t) {
  const {window} = new JSDOM('<main>' + alpha.html + '</main><aside>' + beta.html + '</aside>')
  const doc = window.document
  t.after(()=>window.close())
  const calls = []
  let opens = 0, closes = 0
  async function load() {
    opens++
    const run = await openModel(alpha.wasm)
    function send(msg) {
      calls.push(msg.op)
      return run(msg)
    }
    send.close = () => { closes++; run.close() }
    return {hydrate, send}
  }
  return {doc, window, a:doc.querySelector('main'), b:doc.querySelector('aside'), load,
    get opens(){return opens}, get closes(){return closes}, calls}
}

test('one shared host adopts two isolated form drafts with independent labels and radio choices',async t=>{
  const p = page(t), {a,b,doc,load} = p
  const ids = [...doc.querySelectorAll('[id]')].map(el=>el.id)
  assert.equal(new Set(ids).size,ids.length)
  const A = hydrateWhen(a,load,{when:'interaction'}), B = hydrateWhen(b,load,{when:'interaction'})
  const input = a.querySelector('textarea'), other = b.querySelector('textarea')
  assert.equal(a.querySelector('label').control,input)
  assert.equal(b.querySelector('label').control,other)
  assert.throws(()=>hydrateWhen(a,load),/disjoint/)
  assert.throws(()=>hydrateWhen(b,load),/disjoint/)
  assert.equal(p.opens,0)
  a.querySelector('summary').click()
  input.focus()
  input.value = 'Early draft'
  input.setSelectionRange(1,6)
  a.querySelectorAll('[type=radio]')[1].click()
  other.value = 'Later draft'
  const first = A.start()
  assert.equal(A.start(),first)
  const app = await first
  assert.equal(A.app,app)
  assert.equal(A.state,'ready')
  assert.equal(B.state,'idle')
  assert.equal(p.opens,1)
  assert.deepEqual(p.calls,['view','adopt'])
  assert.equal(a.querySelector('details').open,true)
  assert.equal(a.querySelector('textarea'),input)
  assert.equal(doc.activeElement,input)
  assert.deepEqual([input.selectionStart,input.selectionEnd],[1,6])
  assert.equal(a.querySelector('[data-part=draft]').textContent,'Early draft')
  assert.equal(b.querySelector('[data-part=draft]').textContent,'')
  assert.equal(b.querySelector('[type=radio]').checked,true)
  a.querySelector('button').click()
  assert.equal(a.querySelector('[data-part=count]').textContent,'Saves 1')
  await B.start()
  assert.equal(b.querySelector('[data-part=draft]').textContent,'Later draft')
  assert.equal(b.querySelector('[data-part=count]').textContent,'Saves 0')
  A.dispose()
  A.dispose()
  assert.equal(p.closes,1)
  assert.equal(b.querySelector('textarea'),other)
  B.dispose()
  assert.equal(p.closes,2)
})

test('visible fragments load at most once, and offscreen work can be cancelled',async t=>{
  const p = page(t), {a,b,window,load} = p
  const seen = new Map()
  window.IntersectionObserver = class {
    constructor(callback,options) { this.notify = callback; assert.equal(options.rootMargin,'20px') }
    observe(root) { this.root = root; seen.set(root,this) }
    disconnect() { seen.delete(this.root) }
  }
  const A = hydrateWhen(a,load,{rootMargin:'20px'}), B = hydrateWhen(b,load,{rootMargin:'20px'})
  assert.equal(seen.size,2)
  seen.get(a).notify([{target:a,isIntersecting:false}])
  assert.equal(A.state,'idle')
  const next = seen.get(a).notify
  next([{target:a,isIntersecting:true}])
  next([{target:a,isIntersecting:true}])
  assert.equal(A.state,'loading')
  assert.equal(seen.size,1)
  B.dispose()
  assert.equal(seen.size,0)
  assert.ok(b.firstElementChild.hasAttribute('data-jot-hydrate'))
  await A.start()
  assert.equal(p.opens,1)
  A.dispose()
  assert.equal(p.closes,1)
})

test('automatic failure preserves HTML and requires an explicit retry with a fresh handle',async t=>{
  const p = page(t), {a,load} = p
  const original = a.querySelector('textarea')
  const failures = []
  const A = hydrateWhen(a,load,{onError:e=>failures.push(e.message)})
  a.firstElementChild.dataset.jotFieldScope = 'different'
  await assert.rejects(A.start(),/field label/)
  assert.equal(A.state,'failed')
  assert.equal(failures.length,1)
  assert.equal(A.error.message,failures[0])
  assert.equal(p.closes,1)
  original.focus()
  original.value = 'Still editable'
  a.querySelector('summary').click()
  await Promise.resolve()
  assert.equal(p.opens,1)
  a.firstElementChild.dataset.jotFieldScope = 'alpha'
  await A.start()
  assert.equal(A.error,undefined)
  assert.equal(p.opens,2)
  assert.equal(a.querySelector('textarea'),original)
  assert.equal(a.querySelector('[data-part=draft]').textContent,'Still editable')
  A.dispose()
  assert.equal(p.closes,2)
})

test('late models cannot claim an abandoned or replaced fragment',async t=>{
  const p = page(t), {window,a,b,load} = p
  const before = a.innerHTML, other = b.innerHTML
  const ac = new window.AbortController()
  let release, request
  const wait = new Promise(resolve=>{release=resolve})
  const A = hydrateWhen(a,async ({signal})=>{request=signal; await wait; return load()},{signal:ac.signal})
  const promise = A.start()
  await Promise.resolve()
  ac.abort()
  assert.equal(request.aborted,true)
  release()
  await assert.rejects(promise,{name:'AbortError'})
  await assert.rejects(A.start(),{name:'AbortError'})
  assert.equal(p.closes,1)
  assert.equal(A.state,'disposed')
  assert.equal(a.innerHTML,before)
  const B = hydrateWhen(b,load,{when:'now'})
  b.innerHTML = beta.html
  await assert.rejects(B.start(),/no longer available/)
  assert.equal(p.closes,2)
  assert.equal(p.calls.length,0)
  assert.equal(b.innerHTML,other)
  B.dispose()
})

test('composition and an application abort cannot strand an in-flight form',async t=>{
  const p = page(t), {window,a,b,load} = p
  for (const root of [a,b]) {
    const editor = root.querySelector('textarea')
    const model = await load()
    const active = hydrateWhen(root,async()=>model,{when:'interaction'})
    editor.focus()
    editor.dispatchEvent(new window.CompositionEvent('compositionstart',{bubbles:true}))
    const ready = active.start()
    await new Promise(r=>setTimeout(r,0))
    assert.equal(active.state,'loading')
    if(root === a) {
      editor.value = '春'
      editor.dispatchEvent(new window.CompositionEvent('compositionend',{bubbles:true}))
      await ready
      assert.equal(root.querySelector('[data-part=draft]').textContent,'春')
    } else {
      active.dispose()
      await assert.rejects(ready,{name:'AbortError'})
    }
    active.dispose()
  }
  assert.equal(p.closes,2)
  assert.deepEqual(p.calls,['view','adopt'])
})

test('reject malformed scopes before compiling a fragment',()=>{
  assert.throws(()=>buildFixture('note',['--field-scope','name" onclick="bad']),/--field-scope/)
})
