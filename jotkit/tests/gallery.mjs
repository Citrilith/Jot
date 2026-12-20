import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { attachGalleries } from '../host/gallery.mjs'

const ridge = { id:'ridge', src:'/ridge.webp', title:'Ridge', alt:'Lake on a ridge', caption:'<script> is just text', width:1600, height:800 }
const coast = { id:'coast', src:'/coast.webp', title:'Coast', alt:'Rocky sea stacks', caption:'A coastal walk' }
const lists = { walks:[coast,ridge], pins:[{ ...ridge, title:'Map pin' }] }

function reader(t) {
  const { window } = new JSDOM(`<main>
    <a href="/coast.webp" data-gallery="walks" data-photo="coast"><em>First</em></a>
    <button data-gallery="walks" data-photo="ridge">Second</button>
    <button data-gallery="walks" data-photo="ridge">Also second</button>
    <button data-gallery="pins" data-photo="ridge">Pin</button>
  </main>`, { url:'https://reader.test/' })
  t.after(() => window.close())
  const doc = window.document, root = doc.querySelector('main')
  window.HTMLDialogElement.prototype.showModal = function() { this.open = true }
  window.HTMLDialogElement.prototype.close = function() { this.open = false }
  const part = name => root.querySelector('[data-piece="'+name+'"]')
  const key = key => part('viewer').dispatchEvent(new window.KeyboardEvent('keydown',{ key,bubbles:true }))
  const click = (el,init) => !el.dispatchEvent(new window.MouseEvent('click',{ bubbles:true, cancelable:true, ...init }))
  const [first, second, also, pin] = root.children
  return { doc, window, root, part, click, key, first, second, also, pin }
}

test('named galleries open one modal at a stable ID, with text-only captions and exact focus return', t => {
  const { doc,root,part,click,key,first,also,pin } = reader(t)
  const events = []
  const app = attachGalleries(root,lists, {
    onChange:value=>events.push(['change',value.id]), onClose:value=>events.push(['close',value.id]),
  })
  assert.equal(part('viewer'),null)
  assert.ok(click(also))
  assert.equal(doc.activeElement,part('close'))
  assert.equal(part('image').alt,ridge.alt)
  assert.equal(part('image').width,1600)
  assert.equal(part('image-details').textContent,ridge.caption)
  assert.equal(root.querySelector('script'),null)
  assert.deepEqual(app.value,{gallery:'walks',id:'ridge'})
  assert.equal(app.open('walks','coast',first),false)
  key('ArrowRight')
  assert.equal(part('caption').textContent,'Coast')
  assert.ok(!part('image').hasAttribute('width'))
  key('ArrowLeft')
  key('+')
  assert.ok(part('image-area').hasAttribute('data-zoom'))
  key('0')
  assert.ok(!part('image-area').hasAttribute('data-zoom'))
  key('Escape')
  assert.deepEqual(events,[['change','ridge'],['change','coast'],['change','ridge'],['close','ridge']])
  assert.equal(doc.activeElement,also)
  assert.equal(app.value,undefined)
  assert.equal(part('image').hasAttribute('src'),false)
  assert.ok(click(first.firstChild))
  assert.equal(part('image').getAttribute('src'),coast.src)
  part('viewer').click()
  assert.equal(doc.activeElement,first)
  assert.ok(click(pin))
  assert.equal(part('caption').textContent,'Map pin')
  assert.ok(part('forward').hidden && part('back').hidden)
  part('close').click()
  assert.equal(doc.activeElement,pin)
  app.dispose()
  assert.equal(part('viewer'),null)
  assert.equal(click(also),false)
})

test('controlled selection only commits approved transitions and ignores obsolete approvals', t => {
  const { root,click,key,first,second,part } = reader(t)
  const requests = [], changes = []
  const app = attachGalleries(root,lists, {
    loop:false, onRequest:(value,accept)=>requests.push({value,accept}), onChange:value=>changes.push(value),
  })
  click(first)
  assert.ok(part('back').disabled)
  key('ArrowRight')
  assert.equal(requests[0].value.id,'ridge')
  assert.equal(app.value.id,'coast')
  assert.equal(requests[0].accept(),true)
  assert.equal(requests[0].accept(),false)
  assert.equal(app.value.id,'ridge')
  assert.ok(part('forward').disabled)
  app.update({walks:[{...ridge,title:'New caption'},coast]})
  assert.equal(part('caption').textContent,'New caption')
  assert.equal(part('position').textContent,'1 / 2')
  app.update({walks:[{...ridge,src:'/sharper.webp'},coast]})
  assert.equal(part('image').getAttribute('src'),'/sharper.webp')
  assert.equal(changes.length,2)
  key('End')
  app.close()
  click(second)
  assert.equal(requests[1].accept(),false)
  assert.equal(app.select('unknown'),false)
  assert.equal(app.select('coast'),true)
  assert.equal(app.value.id,'coast')
  assert.equal(changes.length,4)
  app.update({walks:[ridge]})
  assert.equal(app.value,undefined)
  assert.ok(part('viewer').hidden)
  app.dispose()
  app.dispose()
  assert.equal(app.open('walks','ridge',first),false)
})

test('failed attachment and unrelated clicks preserve ordinary links and controls', t => {
  const { root,window,click,first,second } = reader(t)
  const app = attachGalleries(root,lists)
  assert.throws(()=>attachGalleries(root,lists),/available/)
  // Stop jsdom navigation after recording whether the delegated handler claimed it.
  let intercepted
  root.addEventListener('click',e=>{ intercepted=e.defaultPrevented; e.preventDefault() })
  for (const init of [{ctrlKey:true},{metaKey:true},{shiftKey:true},{button:1}]) {
    click(first,init)
    assert.equal(intercepted,false)
  }
  second.disabled = true
  click(second)
  assert.equal(intercepted,false)
  first.setAttribute('download','')
  click(first)
  assert.equal(intercepted,false)
  first.removeAttribute('download')
  first.dataset.photo='not-in-list'
  click(first)
  assert.equal(intercepted,false)
  first.dataset.photo='ridge'
  window.HTMLDialogElement.prototype.showModal = () => { throw new Error('Disabled') }
  click(first)
  assert.equal(intercepted,false)
  assert.equal(app.value,undefined)
  assert.equal(first.getAttribute('href'),'/coast.webp')
  app.dispose()
  attachGalleries(root,lists).dispose()
})

test('reject invalid data before intercepting clicks, and update only after validating the whole catalog', t => {
  const { root,second } = reader(t)
  for (const item of [{id:''},{alt:' '},{src:'javascript:alert(1)'},{src:'//other.test/img'},{caption:{}},{width:42}]) {
    assert.throws(()=>attachGalleries(root,{list:[{...coast,...item}]}),TypeError)
  }
  assert.throws(()=>attachGalleries(root,{list:[coast,coast]}),/unique/)
  const app = attachGalleries(root,lists)
  assert.ok(app.open('walks','ridge',second))
  assert.throws(()=>app.update({walks:[]}),/nonempty/)
  assert.equal(app.select('coast'),true)
  app.dispose()
})

test('a gallery portal leaves a prerendered root available for hydration and handles late pins', t => {
  const { root,doc,click,first }=reader(t)
  const container=doc.createElement('div')
  container.className='jot-screen'
  root.append(container)
  container.append(first)
  const app=attachGalleries(root,lists)
  const before=root.innerHTML
  click(first)
  assert.equal(root.innerHTML,before)
  assert.ok(doc.body.querySelector(':scope > dialog[open]'))
  app.close()
  const pin=doc.createElement('button')
  pin.dataset.gallery='pins'
  pin.dataset.photo='ridge'
  root.append(pin)
  assert.ok(click(pin))
  app.close()
  assert.equal(doc.activeElement,pin)
  app.dispose()
})
