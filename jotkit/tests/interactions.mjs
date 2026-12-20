import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { bindInteractions } from '../host/interactions.mjs'

function setup(t) {
  const {window}=new JSDOM('<section><button id="pin">Pin</button><button id="play">Play</button></section>',{pretendToBeVisual:true})
  t.after(()=>window.close())
  const doc=window.document, el=doc.querySelector('section'), pin=el.firstChild, play=el.lastChild
  const captured = new Set(), events = [], swipes = [], timers = new Map()
  const motion = new window.EventTarget()
  let serial = 0
  window.matchMedia = q=>q.includes('motion') ? motion : {matches:false}
  window.setTimeout = (f,ms) => {timers.set(++serial,{f,ms});return serial}
  window.clearTimeout = id => timers.delete(id)
  el.getBoundingClientRect = ()=>({left:0,top:0,right:400,bottom:200,width:400,height:200})
  el.setPointerCapture = id => captured.add(id)
  el.hasPointerCapture = id => captured.has(id)
  el.releasePointerCapture = id => captured.delete(id)
  const pointer = (name,x,y,id=1,target=el,type='touch')=>{
    const event = new window.MouseEvent('pointer'+name,{clientX:x,clientY:y,bubbles:true,button:0})
    Object.assign(event,{pointerId:id,pointerType:type,isPrimary:id===1})
    target.dispatchEvent(event)
  }
  const key = (key,init={},target=el)=>!target.dispatchEvent(new window.KeyboardEvent('keydown',{key,cancelable:true,bubbles:true,...init}))
  const wheel = (init={})=>!el.dispatchEvent(new window.WheelEvent('wheel',{deltaY:-200,cancelable:true,...init}))
  const bind = options=>bindInteractions(el,{onTransform:v=>events.push(v),onSwipe:d=>swipes.push(d),...options})
  function advance(ms) {
    for (const [id,timer] of [...timers]) {
      if (timer.ms<=ms) { timers.delete(id); timer.f() }
    }
  }
  return {window,doc,el,pin,play,captured,events,swipes,pointer,key,wheel,bind,advance,motion,timers}
}

test('drag honors the threshold, scroll axis, pin clicks and cancellation', t=>{
  const {window,el,pin,play,captured,events,swipes,pointer,bind}=setup(t)
  const drags=[]
  const c=bind({dragFrom:el=>el===pin,onDrag:x=>drags.push(x)})
  const click = detail=>pin.dispatchEvent(new window.MouseEvent('click',{detail,bubbles:true,cancelable:true}))
  assert.equal(el.style.touchAction,'pan-y pinch-zoom')
  pointer('down',30,40,1,pin)
  assert.equal(captured.size,0)
  pointer('move',32,40)
  pointer('up',32,40)
  assert.ok(click(1))
  pointer('down',30,40,1,play)
  pointer('move',120,45)
  assert.equal(events.length,0)
  pointer('down',30,40,1,pin)
  pointer('move',110,42)
  assert.ok(captured.has(1))
  assert.ok(c.dragging)
  pointer('move',125,44)
  pointer('up',125,44)
  assert.deepEqual(events.map(e=>[e.dx,e.dy]),[[80,0],[15,0]])
  assert.equal(captured.size,0)
  assert.ok(click(0))
  assert.ok(!click(1))
  assert.deepEqual(swipes,['right'])
  pointer('down',40,60)
  pointer('move',42,10)
  pointer('up',42,10)
  assert.equal(events.length,2)
  pointer('down',40,60)
  pointer('move',180,60)
  pointer('cancel',190,60)
  assert.equal(captured.size,0)
  assert.deepEqual(swipes,['right'])
  assert.deepEqual(drags,[true,false,true,false])
  c.dispose()
  assert.equal(el.style.touchAction,'')
  assert.ok(!el.hasAttribute('tabindex'))
})

test('two-finger scale and rotation are incremental, without a jump or a swipe on release', t=>{
  const {el,events,pointer,swipes,bind}=setup(t)
  const app=bind({axis:'both',transform:true})
  assert.equal(el.style.touchAction,'none')
  pointer('down',10,10)
  pointer('down',50,10,2)
  pointer('move',10,90,2)
  const first=events[0]
  assert.equal(first.pointers,2)
  assert.equal(first.scale,2)
  assert.equal(first.rotation,Math.PI/2)
  assert.equal(first.x,10)
  assert.equal(first.y,50)
  pointer('up',10,90,2)
  pointer('move',15,20)
  assert.deepEqual(events.slice(1).map(v=>[v.dx,v.dy]),[[5,10]])
  pointer('up',190,95)
  assert.deepEqual(swipes,[])
  app.dispose()
})

test('hover and drag defer automatic motion without overruling deliberate pauses or reduced motion', t=>{
  const {window,pointer,bind,advance,motion,timers}=setup(t)
  const changes=[]
  const app=bind({playing:true,onRunning:x=>changes.push(x),resumeDelay:2500})
  assert.ok(app.playing && app.running)
  pointer('enter',50,50,1,undefined,'mouse')
  assert.ok(!app.running && app.playing)
  pointer('leave',430,50,1,undefined,'mouse')
  advance(2000)
  assert.ok(!app.running)
  pointer('down',30,30)
  advance(2600)
  assert.ok(!app.running)
  pointer('up',30,30)
  advance(2600)
  assert.ok(app.running)
  assert.deepEqual(changes,[true,false,true])
  motion.matches=true
  motion.dispatchEvent(new window.Event('change'))
  assert.ok(!app.playing && !app.running)
  app.setPlaying(true)
  pointer('down',30,30)
  pointer('up',30,30)
  app.setPlaying(false)
  advance(2600)
  assert.ok(!app.running)
  app.dispose()
  assert.equal(timers.size,0)
  assert.equal(bind({playing:true}).playing,false)
})

test('the keyboard stays scoped, wheel is opt-in and focused, Ctrl zoom is never consumed', t=>{
  const {el,pin,events,wheel,key,bind}=setup(t)
  let resets=0
  const c=bind({wheel:true,onReset:()=>resets++,onPlaying:()=>{},label:'Rotate the globe'})
  assert.equal(el.getAttribute('role'),'group')
  assert.equal(el.getAttribute('aria-label'),'Rotate the globe')
  assert.ok(!wheel())
  el.focus()
  assert.ok(wheel())
  assert.ok(!wheel({ctrlKey:true}))
  assert.equal(events[0].source,'wheel')
  assert.ok(events[0].scale>1)
  assert.ok(!key('ArrowDown'))
  assert.ok(!key('ArrowLeft',{metaKey:true}))
  assert.ok(!key('ArrowLeft',{},pin))
  assert.ok(key('ArrowLeft',{shiftKey:true}))
  assert.equal(events.at(-1).dx,-80)
  assert.ok(key('Home'))
  assert.equal(resets,1)
  assert.ok(key(' '))
  assert.ok(c.playing)
  c.dispose()
  assert.ok(!el.hasAttribute('aria-label'))
  assert.ok(!key('Home'))
})

test('fullscreen rejection is recoverable, Escape and disposal exit only the owning surface', async t=>{
  const {doc,window,el,pin,bind,key}=setup(t)
  const signal=new window.AbortController()
  const results=[]
  const app=bind({fullscreen:true,signal:signal.signal,onFullscreen:x=>results.push(x),onFullscreenError:()=>results.push('denied')})
  assert.equal(await app.toggleFullscreen(),false)
  const change=x=>{doc.fullscreenElement=x;doc.dispatchEvent(new window.Event('fullscreenchange'))}
  el.requestFullscreen=async()=>change(el)
  doc.exitFullscreen=async()=>change(null)
  assert.ok(await app.toggleFullscreen())
  assert.ok(app.fullscreen)
  assert.ok(key('Escape'))
  await Promise.resolve()
  assert.deepEqual(results,['denied',true,false])
  change(pin)
  assert.ok(!key('Escape'))
  signal.abort()
  assert.equal(doc.fullscreenElement,pin)
  assert.ok(!key('f'))
})
