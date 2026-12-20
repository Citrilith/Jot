import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { createRenderers, mountRenderer } from '../host/renderers.mjs'
import { mount } from '../host/dom.mjs'

const flush = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() }

function scene(t) {
  const { window } = new JSDOM('<main><section><p data-part="poster">Accessible description</p></section></main>',{pretendToBeVisual:true})
  t.after(()=>window.close())
  const doc = window.document, root = doc.querySelector('main')
  const el = doc.querySelector('section'), poster = el.firstChild
  const pending = new Map(), listeners = new Set()
  let intersection, resize, serial = 0, width = 320, height = 200, hidden = false
  window.requestAnimationFrame = f=>{ pending.set(++serial,f); return serial }
  window.cancelAnimationFrame = id=>pending.delete(id)
  window.IntersectionObserver = class {
    constructor(f) { intersection=f }
    observe() {}
    disconnect() { intersection=null }
  }
  window.ResizeObserver = class {
    constructor(f) { resize=f }
    observe() {}
    disconnect() { resize=null }
  }
  const motion = {matches:false}
  window.matchMedia = query=>Object.assign(query.includes('motion') ? motion : {},{
    addEventListener(_,f) { listeners.add(f) },
    removeEventListener(_,f) { listeners.delete(f) },
  })
  Object.defineProperties(el,{clientWidth:{get:()=>width},clientHeight:{get:()=>height}})
  Object.defineProperty(doc,'visibilityState',{get:()=>hidden ? 'hidden' : 'visible'})
  return {
    doc,window,el,root,poster,pending,listeners,
    show(value) { intersection?.([{target:el,isIntersecting:value}]) },
    resize(w,h) { width=w; height=h; resize?.() },
    tab(value) { hidden=!value; doc.dispatchEvent(new window.Event('visibilitychange')) },
    reduce() { motion.matches=true; for (const listener of [...listeners]) listener() },
    frame(time=0) {
      const callbacks = [...pending.values()]
      pending.clear()
      for (const f of callbacks) f(time)
    },
    detached() { assert.ok(!intersection && !resize && !pending.size && !listeners.size) },
  }
}

test('visibility gates startup, resize and frame work, pausing on hidden tabs and reduced motion', async t => {
  const s=scene(t)
  const calls=[]
  const app=mountRenderer(s.el,{
    fallback:'poster',
    mount({signal,root}) {
      calls.push('mount')
      root.append(s.doc.createElement('canvas'))
      return {
        visible:()=>calls.push('visible'), hidden:()=>calls.push('hidden'),
        resize:size=>calls.push([size.width,size.height,size.dpr]),
        frame({delta}) { calls.push(delta); return true },
        dispose() { calls.push(signal.aborted ? 'released' : 'leaked') },
      }
    },
  })
  await flush()
  assert.equal(app.status,'waiting')
  assert.equal(s.el.children.length,1)
  s.show(true)
  await flush()
  assert.deepEqual(calls,['mount','visible'])
  assert.ok(!s.poster.hidden)
  s.frame(10)
  assert.ok(s.poster.hidden)
  assert.deepEqual(calls.slice(-2),[[320,200,1],0])
  s.frame(30)
  assert.equal(calls.at(-1),20)
  s.tab(false)
  assert.equal(calls.at(-1),'hidden')
  assert.equal(s.pending.size,0)
  s.show(false)
  s.tab(true)
  s.resize(400,250)
  s.window.devicePixelRatio=2
  assert.equal(s.pending.size,0)
  s.show(true)
  s.frame(500)
  assert.deepEqual(calls.slice(-3),['visible',[400,250,2],0])
  s.reduce()
  s.frame(510)
  assert.equal(s.pending.size,0)
  app.invalidate()
  app.invalidate()
  assert.equal(s.pending.size,1)
  s.frame(550)
  app.dispose()
  app.dispose()
  assert.equal(calls.at(-1),'released')
  assert.equal(app.status,'disposed')
  assert.ok(!s.poster.hidden)
  assert.equal(s.el.children.length,1)
  s.detached()
})

test('a late mount cannot emit events or restore a disposed view, and releases its result once', async t => {
  const s=scene(t)
  let resolve, owned, releases = 0
  const app=mountRenderer(s.el,{
    fallback:'poster', events:{chosen:'string'},
    async mount(ctx) {
      owned=ctx
      await new Promise(done=>{resolve=done})
      return {dispose(){releases++}}
    },
  },{onEvent:()=>assert.fail('stale event')})
  s.show(true)
  await flush()
  assert.equal(app.status,'loading')
  app.dispose()
  assert.ok(owned.signal.aborted)
  assert.equal(owned.emit('chosen','old'),false)
  resolve()
  await flush()
  assert.equal(releases,1)
  assert.equal(s.el.children.length,1)
  assert.ok(!s.poster.hidden)
  s.detached()
})

test('a rejected mount or frame leaves the same poster and explicit retry starts a new lifetime', async t=>{
  const s=scene(t)
  const errors=[]
  let count=0, releases=0
  const app=mountRenderer(s.el,{
    fallback:'poster',props:{zoom:'number'},
    mount(ctx) {
      assert.equal(ctx.props.zoom,1)
      if (++count===1) throw new Error('No adapter')
      return {
        frame() { if (count===2) throw new Error('Draw failure') },
        dispose() { releases++ },
      }
    },
  },{props:{zoom:1},onError:({error})=>errors.push(error.message)})
  s.show(true)
  await flush()
  assert.equal(app.status,'error')
  assert.deepEqual(errors,['No adapter'])
  assert.ok(app.retry())
  await flush()
  s.frame()
  await flush()
  assert.deepEqual(errors,['No adapter','Draw failure'])
  assert.ok(s.el.firstChild===s.poster && !s.poster.hidden)
  assert.equal(releases,1)
  assert.ok(app.retry())
  await flush()
  s.frame()
  assert.equal(app.status,'mounted')
  assert.ok(s.poster.hidden)
  assert.equal(app.update({zoom:'1'}),false)
  assert.ok(!s.poster.hidden)
  assert.equal(releases,2)
  app.dispose()
  s.detached()
})

test('ordinary mounting isolates parts by owner, prioritizes explicit DOM and retires blocked renderers', async t=>{
  const s=scene(t)
  const slot=s.doc.createElement('article')
  const one={tag:'section',attrs:{part:'world',key:1},data:{selection:'ridge'}}
  const two={tag:'flex',attrs:{part:'trusted',key:2}}
  const contexts=[]
  const def={eager:true,props:{selection:'string'},mount(ctx){contexts.push(ctx)}}
  const renderers=createRenderers(new Map([['world',def],['trusted',def]]))
  const app=mount(s.root,()=>({ok:true,revision:0,view:{children:[one,two]}}),{renderers,parts:new Map([['trusted',slot]])})
  await flush()
  assert.equal(contexts.length,1)
  assert.ok(s.root.contains(slot))
  const first=contexts[0]
  one.attrs.disabled=true
  app.resize()
  assert.ok(first.signal.aborted)
  one.attrs.disabled=false
  app.resize()
  await flush()
  assert.equal(contexts.length,2)
  assert.notEqual(contexts[1].root,first.root)
  app.dispose()
  assert.ok(contexts[1].signal.aborted)
  assert.ok(!s.root.childNodes.length)
})

test('a canvas stays on its poster until a successful draw, limits pixel cost and recovers on the same node', async t=>{
  const { canvasRenderer }=await import('../host/canvas.mjs')
  const s=scene(t)
  s.window.devicePixelRatio=3
  const creates=[], frames=[], disposals=[]
  let canvas, captured
  const app=mountRenderer(s.el,canvasRenderer({
    context:'external',maxDpr:2,maxPixels:160000,label:'Terrain',events:{select:'integer'},
    create(ctx) {
      creates.push(ctx.canvas)
      captured=ctx
      return {
        frame({pixelWidth,pixelHeight}) { frames.push([pixelWidth,pixelHeight]) },
        dispose() { disposals.push(ctx.signal.aborted) },
      }
    },
  }))
  s.show(true)
  await flush()
  s.frame()
  await flush()
  assert.ok(!s.poster.hidden)
  s.frame()
  canvas=creates[0]
  assert.equal(canvas.getAttribute('aria-label'),'Terrain')
  assert.ok(s.poster.hidden)
  assert.equal(frames.length,1)
  assert.ok(canvas.width*canvas.height<=160000)
  s.resize(100,50)
  assert.equal(frames.length,1)
  s.frame()
  assert.deepEqual(frames.at(-1),[200,100])
  const lost = new s.window.Event('webglcontextlost',{cancelable:true})
  assert.equal(canvas.dispatchEvent(lost),false)
  assert.equal(captured.emit('select',2),false)
  assert.deepEqual(disposals,[true])
  assert.equal(s.el.firstChild,s.poster)
  assert.ok(!s.poster.hidden)
  s.show(false)
  canvas.dispatchEvent(new s.window.Event('webglcontextrestored'))
  assert.equal(s.pending.size,0)
  s.show(true)
  s.frame()
  await flush()
  s.frame()
  assert.deepEqual(creates,[canvas,canvas])
  assert.ok(s.poster.hidden)
  app.dispose()
  assert.deepEqual(disposals,[true,true])
  assert.ok(!s.poster.hidden)
  s.detached()
})

test('an old factory resolving after context restoration cannot draw or leak the retired GPU', async t=>{
  const { canvasRenderer }=await import('../host/canvas.mjs')
  const s=scene(t)
  const pending=[],frames=[],disposals=[]
  const app=mountRenderer(s.el,canvasRenderer({
    context:'external',
    create(ctx) {
      const id=pending.length
      return new Promise(resolve=>pending.push(()=>{
        resolve({frame:()=>frames.push(id),dispose:()=>disposals.push(id)})
      }))
    },
  }))
  s.show(true)
  await flush()
  s.frame()
  const canvas=s.el.querySelector('canvas')
  canvas.dispatchEvent(new s.window.Event('contextlost',{cancelable:true}))
  canvas.dispatchEvent(new s.window.Event('contextrestored'))
  s.frame()
  pending[1]()
  await flush()
  s.frame()
  pending[0]()
  await flush()
  s.frame()
  assert.deepEqual(frames,[1])
  assert.deepEqual(disposals,[0])
  app.dispose()
  assert.deepEqual(disposals,[0,1])
})

test('unsupported canvas contexts leave the accessible fallback and never run user code', async t=>{
  const { canvasRenderer }=await import('../host/canvas.mjs')
  const s=scene(t)
  const errors=[]
  s.window.HTMLCanvasElement.prototype.getContext=()=>null
  const app=mountRenderer(s.el,canvasRenderer({
    context:'webgl2',create:()=>assert.fail('unexpected factory'),
  }),{onError:({error})=>errors.push(error.message)})
  s.show(true)
  await flush()
  s.frame()
  await flush()
  assert.deepEqual(errors,['Canvas context unavailable.'])
  assert.equal(app.status,'error')
  assert.equal(s.el.children.length,1)
  assert.ok(!s.poster.hidden)
  app.dispose()
  s.detached()
})
