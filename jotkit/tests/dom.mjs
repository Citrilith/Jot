import './booking-recovery.mjs'
import './table-dom.mjs'
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { openModel } from '../host/wasm.mjs'
import { mount, systemTheme } from '../host/dom.mjs'
import { createSurfaces } from '../host/surfaces.mjs'

function dom() {
  const { window } = new JSDOM('<main></main>', { url: 'https://example.test/' })
  const root = window.document.querySelector('main')
  return { window, root, input: () => root.querySelector('input'), buttons: () => root.querySelectorAll('button') }
}

const model = name => openModel(readFileSync(new URL('../build/' + name + '/screen.wasm', import.meta.url)))

test('appearance follows the device until an explicit choice stops the listener', t => {
  const {window} = dom()
  const original = Object.getOwnPropertyDescriptor(globalThis, 'matchMedia')
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'matchMedia', original)
    else delete globalThis.matchMedia
    window.close()
  })
  const preference = new window.EventTarget()
  preference.matches = true
  globalThis.matchMedia = query => {
    assert.equal(query,'(prefers-color-scheme: dark)')
    return preference
  }
  const changes = []
  const stop = systemTheme(dark => changes.push(dark))
  preference.matches = false
  preference.dispatchEvent(new window.Event('change'))
  stop()
  preference.matches = true
  preference.dispatchEvent(new window.Event('change'))
  assert.deepEqual(changes, [true, false])
})

test('a temporarily hidden carousel keeps its position across a new layout', () => {
  const {root,window} = dom()
  let width = 280
  const slide = {tag:'carousel',variant:'slideshow',attrs:{controls:true,indicators:true,loop:true},
    children:['First','Middle','Last'].map(title=>({tag:'card',children:[{tag:'text',content:[title]}]}))}
  const app = mount(root, () => ({ok:true,revision:0,view:{children:[slide]}}))
  const piece = name => root.querySelector('[data-piece="'+name+'"]')
  const rail = piece('rail')
  Object.defineProperties(rail, {
    clientWidth:{get:()=>width}, scrollWidth:{get:()=>width*3}
  })
  ;[...rail.children].forEach((item,i) => Object.defineProperty(item,'offsetLeft',{get:()=>width*i}))
  app.resize()
  piece('previous').click()
  assert.equal(rail.scrollLeft, 560)
  width = 0
  app.resize()
  rail.scrollLeft = 0
  rail.dispatchEvent(new window.Event('scroll'))
  width = 300
  app.resize()
  assert.equal(rail.scrollLeft, 600)
  assert.equal(piece('indicators').lastElementChild.getAttribute('aria-current'),'true')
  assert.equal(rail.children[0].inert,true)
  assert.equal(rail.children[2].inert,false)
  app.dispose()
  window.close()
})

test('responsive button sizes are removed when the next frame omits them', () => {
  const { root, window } = dom()
  let width = 375, responsive = { size:[{ min:640, value:'lg' }] }
  let attrs = { size:'sm' }
  const send = () => ({ ok:true, revision:0, view:{ children:[
    { tag:'button', attrs, responsive, content:['Add task'] },
  ] } })
  const app = mount(root, send, { width:()=>width })
  const button = root.querySelector('button')
  assert.equal(button.dataset.size, 'sm')
  width = 640
  app.resize()
  assert.equal(button.dataset.size, 'lg')
  attrs = {}
  responsive = {}
  app.request({ op:'view' })
  assert.equal(root.querySelector('button'), button)
  assert.equal(button.dataset.size, undefined)
  app.dispose()
  window.close()
})

test('JotStyle resets responsive text and only styles directly owned triggers', () => {
  const { root, window } = dom()
  let width = 639
  const text = { tag:'text', content:['9'], attrs:{ color:'accent', fontWeight:'bold', fontSize:'lg' },
    responsive:{ fontSize:[{min:640,value:'xl'}], bg:[{min:640,value:'#123456'}] } }
  const layer = { tag:'drawer', attrs:{label:'Outer'}, children:[
    { tag:'disclosure', attrs:{label:'Inner'}, children:[text] }
  ], parts:{ trigger:{ attrs:{ bg:'brand', color:'onBrand', radius:'md', pad:6, borderColor:'line' },
    responsive:{ pad:[{ min:640, value:12 }] } } } }
  const app = mount(root, () => ({ ok:true, revision:0, view:{ children:[layer] } }), { width:()=>width })
  const [outer, inner] = root.querySelectorAll('[data-piece=trigger]')
  const p = root.querySelector('p')
  assert.equal(p.style.fontSize,'var(--jot-font-lg)')
  assert.equal(p.style.fontWeight,'700')
  assert.equal(p.style.color,'var(--jot-color-accent)')
  assert.equal(p.style.backgroundColor,'')
  assert.equal(outer.style.color,'var(--jot-color-onBrand)')
  assert.equal(outer.style.padding,'6px')
  assert.equal(outer.style.borderRadius,'var(--jot-radius-md)')
  assert.equal(inner.style.padding,'')
  outer.click()
  width = 640
  app.resize()
  assert.equal(outer.getAttribute('aria-expanded'),'true')
  assert.equal(outer.style.padding,'12px')
  assert.equal(p.style.fontSize,'var(--jot-font-xl)')
  assert.equal(p.style.backgroundColor,'rgb(18, 52, 86)')
  width = 390
  app.resize()
  assert.equal(p.style.backgroundColor,'')
  delete layer.parts
  delete text.responsive
  text.attrs = { fontSize:18, bg:'url(example.test)', color:'inherit', radius:'bad', fontWeight:'constructor' }
  app.request({op:'view'})
  assert.equal(root.querySelector('[data-piece=trigger]'),outer)
  for (const key of ['color','backgroundColor','padding','borderColor','borderRadius']) assert.equal(outer.style[key], '')
  assert.equal(p.style.fontSize,'1.125rem')
  for (const key of ['color','backgroundColor','backgroundImage','borderRadius','fontWeight']) assert.equal(p.style[key], '')
  app.dispose()
  window.close()
})

test('progress uses a labeled native element and updates without losing identity', () => {
  const { root, window } = dom()
  let value = 0.5
  const send = () => ({ ok:true, revision:0, view:{ children:[
    { tag:'progress', attrs:{ value, max:2 }, aria:{ label:'Task completion' } },
  ] } })
  const rendered = mount(root, send)
  const bar = root.querySelector('progress')
  assert.equal(bar.getAttribute('aria-label'), 'Task completion')
  assert.equal(bar.position, 0.25)
  value = 2
  rendered.request({op:'view'})
  assert.equal(root.querySelector('progress'), bar)
  assert.equal(bar.position, 1)
  rendered.dispose()
  window.close()
})

test('a mounted model can be released explicitly, including duplicate disposal', async () => {
  const { window, root } = dom()
  const send = await model('counter')
  const app = mount(root, send, { ownModel: true })
  app.dispose()
  app.dispose()
  assert.throws(() => send({ op: 'view' }), /closed/)
  const another = await model('counter')
  mount(root, another).dispose()
  assert.equal(another({ op: 'view' }).ok, true)
  another.close()
  window.close()
})

test('a browser adapter can mount, persist, remount and undo using compiled Wasm', async () => {
  const { window, root, buttons } = dom()
  const opts = { storage: window.localStorage, storageKey: 'test', ownModel:true }
  const app = mount(root, await model('pairs'), opts)
  buttons()[0].click()
  assert.equal(buttons()[0].getAttribute('aria-pressed'), 'true')
  buttons()[6].click()
  assert.equal(buttons()[0].disabled, true)
  assert.match(root.textContent, /Pairs left\s+5/)
  app.dispose()
  const restored = mount(root, await model('pairs'), opts)
  assert.equal(buttons()[6].disabled, true)
  buttons()[12].click()
  assert.equal(buttons()[0].disabled, false)
  assert.match(root.textContent, /Pairs left\s+6/)
  restored.dispose()
  const afterUndo = mount(root, await model('pairs'), opts)
  assert.equal(buttons()[0].disabled, false)
  assert.equal(buttons()[6].disabled, false)
  assert.equal(buttons()[12].disabled, true)
  assert.match(root.textContent, /Pairs left\s+6/)
  afterUndo.dispose()
  window.close()
})

test('an edit stays focused and is treated as plain text, even after a failed action', async () => {
  const { window, root, input, buttons } = dom()
  const app = mount(root, await model('profile'))
  function type(text) {
    input().value = text
    input().dispatchEvent(new window.Event('input', { bubbles: true }))
  }
  const editor = input()
  editor.focus()
  type('🌊')
  assert.equal(window.document.activeElement, editor)
  buttons()[0].click()
  assert.equal(editor.value, '🌊')
  assert.match(root.querySelector('[role=alert]').textContent, /at least two/)
  type('<em>Text</em>')
  buttons()[0].click()
  assert.equal(root.querySelector('h1').textContent, 'Hello, <em>Text</em>')
  assert.equal(root.querySelector('em'), null)
  assert.equal(root.querySelector('[role=alert]').textContent, '')
  app.dispose()
  window.close()
})

test('forms validate on blur, focus errors and keep a typed draft through a failed submit', async () => {
  const { window, root, buttons, input } = dom()
  const app = mount(root, await model('registration'), { ownModel: true })
  const submit = () => root.querySelector('form').requestSubmit()
  const type = text => {
    input().value = text
    input().dispatchEvent(new window.Event('input', { bubbles: true }))
  }
  input().focus()
  type('ada')
  assert.equal(input().getAttribute('aria-invalid'), null)
  input().blur()
  assert.equal(input().getAttribute('aria-invalid'), 'true')
  assert.equal(window.document.getElementById(input().getAttribute('aria-errormessage')).textContent, 'Enter an email address.')
  submit()
  assert.equal(window.document.activeElement, input())
  type('A@B.C')
  assert.equal(input().hasAttribute('aria-errormessage'), false)
  buttons()[0].click()
  assert.equal(app.value.view.children[1].children[0].content[0], 'Step 2 of 2')
  const team = input()
  submit()
  assert.equal(window.document.activeElement, team)
  type('A B')
  assert.match(root.textContent, /name without spaces/)
  buttons()[1].click()
  submit()
  assert.equal(input().value, 'A B')
  submit()
  assert.match(root.textContent, /name without spaces/)
  type('reserved')
  const select = root.querySelector('select')
  select.selectedIndex = 1
  select.dispatchEvent(new window.Event('change'))
  root.querySelector('[type=checkbox]').click()
  buttons()[0].click()
  assert.match(root.textContent, /name is taken/)
  assert.equal(input().value, 'reserved')
  buttons()[1].click()
  assert.equal(input().value, 'A@B.C')
  buttons()[0].click()
  assert.equal(root.querySelector('select').selectedOptions[0].text, 'South')
  assert.equal(root.querySelector('[type=checkbox]').checked, true)
  type('Ada')
  submit()
  assert.equal(root.querySelector('h1').textContent, 'Welcome, Ada')
  assert.match(root.textContent, /South region/)
  assert.match(root.textContent, /Updates enabled/)
  app.dispose()
  window.close()
})

test('number and radio choices round trip with their types and reset the model and editors', async () => {
  const { window, root, input, buttons } = dom()
  const app = mount(root, await model('preferences'), { ownModel: true })
  const code = input()
  code.value = 'SS'
  code.dispatchEvent(new window.Event('input'))
  root.querySelectorAll('[type=radio]')[1].click()
  const seats = root.querySelector('[type=number]')
  seats.value = '9'
  seats.dispatchEvent(new window.Event('input'))
  assert.equal(seats.getAttribute('aria-invalid'), null)
  buttons()[0].click()
  assert.equal(seats.getAttribute('aria-invalid'), 'true')
  assert.equal(window.document.activeElement, seats)
  seats.value = '4'
  seats.dispatchEvent(new window.Event('input'))
  buttons()[0].click()
  assert.match(root.textContent, /SS \/ Medium \/ 10 \/ 4/)
  buttons()[1].click()
  assert.equal(root.querySelectorAll('[type=radio]')[0].checked, true)
  assert.equal(seats.value, '2')
  assert.equal(code.value, '')
  app.dispose()
  window.close()
})

test('a compiled guest list keeps focus on the same named row and preserves collection presence', async () => {
  const { window, root, input, buttons } = dom()
  const app = mount(root, await model('guests'), { ownModel: true })
  const first = input()
  first.focus()
  first.value = 'Ava'
  first.dispatchEvent(new window.Event('input'))
  first.setSelectionRange(1, 2)
  buttons()[1].click()
  assert.equal(root.querySelectorAll('input')[1], first)
  assert.equal(window.document.activeElement, first)
  assert.deepEqual([first.selectionStart, first.selectionEnd], [1,2])
  buttons()[0].click()
  assert.match(root.textContent, /Ben, Ava/)
  buttons()[2].click()
  buttons()[0].click()
  assert.match(root.textContent, /Empty guest list/)
  buttons()[3].click()
  buttons()[0].click()
  assert.match(root.textContent, /Guest list absent/)
  app.dispose()
  window.close()
})

test('a rejected edit restores the last valid value and stale input listeners are inert', async () => {
  const { window, root, input } = dom()
  const messages = []
  const app = mount(root, req => {
    messages.push(req)
    return req.op === 'edit' ? { ok: false, error: { code: 'rejected', detail: 'Try again.' } } :
      { ok: true, revision: 0, view: { children: [{ tag: 'field', field: 0, attrs: { value: 'Ada' } }] } }
  })
  const field = input()
  field.value = 'New'
  field.dispatchEvent(new window.Event('input'))
  assert.equal(field.value, 'Ada')
  assert.match(root.textContent, /Try again/)
  app.dispose()
  field.dispatchEvent(new window.Event('input'))
  assert.equal(messages.length, 2)
  window.close()
})

test('disabled descendants never activate a pressable parent, and nested controls fire once', () => {
  const { window, root, buttons } = dom()
  const events = []
  const on = event => ({ press: { event } })
  const view = { children: [{ tag: 'card', on: on(0), children: [
    { tag: 'text', content: ['Order'] },
    { tag: 'button', on: on(1), attrs: { disabled: true }, content: ['No'] },
    { tag: 'button', on: on(2), content: ['Yes'] },
  ] }] }
  const app = mount(root, msg => {
    if (msg.op === 'press') events.push(msg.event)
    return { ok: true, revision: events.length, view }
  })
  const card = root.querySelector('[role=button]')
  buttons()[0].dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
  buttons()[1].click()
  card.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  assert.deepEqual(events, [2, 0])
  app.dispose()
  window.close()
})

test('keyed reorder retains the editor, focus, selection and text', () => {
  const { window, root, input } = dom()
  const field = (key, name) => ({ tag: 'field', field: key, attrs: { key, label: name, value: name, bind: name } })
  const fields = [field(1, 'Ada'), field(2, 'Ben')]
  const app = mount(root, req => {
    if (req.op === 'edit') fields.find(n => n.field === req.field).attrs.value = req.value
    return { ok: true, revision: 1, view: { children: fields } }
  })
  const ada = input()
  ada.focus()
  ada.value = 'Ada Lovelace'
  ada.dispatchEvent(new window.Event('input'))
  ada.setSelectionRange(1, 3)
  fields.reverse()
  app.request({ op: 'view' })
  assert.equal(window.document.activeElement, ada)
  assert.equal(root.querySelectorAll('input')[1], ada)
  assert.equal(ada.value, 'Ada Lovelace')
  assert.deepEqual([ada.selectionStart, ada.selectionEnd], [1, 3])
  app.dispose()
  window.close()
})

test('a host part preserves editor identity and yields to ordinary Jot children', () => {
  const { window, root } = dom()
  const input = window.document.createElement('textarea')
  const parts = new Map([['editor', input]])
  const node = { tag: 'flex', attrs: { part: 'editor' }, children: [] }
  const send = () => ({ ok: true, revision: 0, view: { children: [node] } })
  const app = mount(root, send, { parts })
  input.value = 'user draft'
  input.focus()
  input.setSelectionRange(1, 5)
  app.request({ op: 'view' })
  app.resize()
  assert.equal(root.querySelector('textarea'), input)
  assert.equal(window.document.activeElement, input)
  assert.equal(input.selectionStart, 1)
  assert.equal(input.selectionEnd, 5)
  node.children = [{ tag: 'text', content: ['ordinary text'] }]
  app.request({ op: 'view' })
  assert.equal(root.textContent, 'ordinary text')
  assert.equal(root.querySelector('textarea'), null)
  node.children = []
  app.request({ op: 'view' })
  assert.equal(root.querySelector('textarea').value, 'user draft')
  app.dispose()
  window.close()
})

test('offline previews never follow a link or fetch an image', () => {
  const { window, root } = dom()
  const nodes = [
    { tag: 'image', attrs: { src: 'https://example.org/remote.png', alt: 'Hidden' } },
    { tag: 'link', attrs: { url: 'https://example.org/' }, content: ['Text'] },
  ]
  const app = mount(root, () => ({ ok: true, view: { children: nodes } }), { offline: true })
  assert.equal(root.querySelector('img').getAttribute('src'), null)
  assert.equal(root.querySelector('a').getAttribute('href'), null)
  app.dispose()
  window.close()
})

test('the same compiled WebAssembly module can start independent models', async () => {
  const module = await WebAssembly.compile(readFileSync(new URL('../build/counter/screen.wasm', import.meta.url)))
  const a = await openModel(module)
  const b = await openModel(module)
  assert.equal(a({ op: 'press', revision: 0, event: 1 }).view.children[0].content[0], '2')
  assert.equal(b({ op: 'view' }).view.children[0].content[0], '0')
  a.close()
  b.close()
})

test('a touch drag works on the card title and keeps a fast vertical swipe for scrolling', async () => {
  const { root, window } = dom()
  const sent = []
  const host = mount(root,await model('launch'), { ownModel:true, onResponse:m=>sent.push(m) })
  const card = root.querySelector('[data-drag][aria-label="Polish the board"]')
  const title = card.querySelector('strong')
  const done = root.querySelector('[data-drop][aria-label="Done"]')
  assert.ok(done)
  window.document.elementFromPoint = () => done
  const pointer = (type,x,y) => {
    const e = Object.assign(new window.Event('pointer'+type,{bubbles:true,cancelable:true}),{
      button:0, isPrimary:true, pointerId:4, pointerType:'touch', clientX:x, clientY:y,
    })
    return (type === 'down' ? title : window).dispatchEvent(e)
  }
  const initial = sent.length
  pointer('down',40,90)
  assert.equal(pointer('move',44,35),true)
  pointer('up',44,35)
  assert.equal(sent.length,initial)
  assert.equal(root.querySelector('[data-lifted]'),null)
  pointer('down',40,90)
  assert.equal(pointer('move',84,94),false)
  assert.ok(card.hasAttribute('data-lifted') && done.hasAttribute('data-over'))
  pointer('cancel',86,94)
  assert.equal(root.querySelector('[data-lifted],[data-over],[data-can-drop]'),null)
  assert.equal(sent.length,initial)
  pointer('down',40,90)
  pointer('move',84,94)
  pointer('up',122,90)
  assert.deepEqual(sent.slice(initial).map(m=>m.op),['drop'])
  assert.equal(root.querySelector('progress').value,12)
  assert.ok(done.querySelector('[aria-label="Move Polish the board"]'))
  host.dispose()
  window.close()
})

test('the move popover invokes a typed drop or a custom action and never repeats a stale request', async () => {
  const { root, window } = dom()
  const sent = []
  const host = mount(root,await model('launch'), { ownModel:true, onResponse:m=>sent.push(m) })
  const grip = () => root.querySelector('[aria-label="Move Polish the board"]')
  const choices = () => [...root.querySelectorAll('[data-piece=destination]')].filter(button => !button.closest('[hidden]'))
  grip().click()
  assert.deepEqual(choices().map(e=>e.textContent), ['To do','Done'])
  const older = choices()[0]
  choices()[1].click()
  assert.equal(sent.at(-1).op,'drop')
  assert.equal(root.querySelector('progress').value,12)
  assert.equal(window.document.activeElement,grip())
  const total = sent.length
  older.click()
  assert.equal(sent.length,total)
  grip().click()
  const action = root.querySelector('[data-layer=move]:not([hidden]) [data-piece=actions] button')
  assert.equal(action.textContent,'Clear priority')
  action.click()
  assert.equal(sent.at(-1).op,'press')
  assert.equal(root.querySelectorAll('[data-layer]:not([hidden])').length,0)
  assert.equal(grip().getAttribute('aria-expanded'),'false')
  host.dispose()
  window.close()
})

test('tooltip help is separate from the action and never revives an old description', async () => {
  const {root,window}=dom()
  const attrs={tooltip:'<em>plain</em>', 'tooltip.title':'Trail updates','tooltip.help':true,
    'tooltip.delay':20,'tooltip.placement':'top'}
  const node={tag:'button',content:['Follow'],on:{press:{event:9}},attrs,
    parts:{help:{attrs:{radius:'xl'}},tooltip:{attrs:{bg:'brand',color:'onBrand'}}}}
  let children=[node]
  const requests=[]
  const host=mount(root,m=>{
    if(m.op==='press') requests.push(m)
    return {ok:true,revision:requests.length,view:{children}}
  })
  const follow=root.querySelector('[data-jot=button]')
  const help=root.querySelector('[data-piece=help]')
  const tip=()=>root.querySelector('[role=tooltip]')
  assert.equal(help.parentElement,follow.parentElement)
  assert.equal(help.getAttribute('aria-label'),'Help for Follow')
  assert.equal(help.style.borderRadius,'var(--jot-radius-xl)')
  assert.equal(root.querySelector('button button'),null)
  help.click()
  assert.equal(help.getAttribute('aria-expanded'),'true')
  assert.equal(tip().querySelector('em'),null)
  assert.equal(tip().textContent,'Trail updates <em>plain</em>')
  assert.equal(tip().style.backgroundColor,'var(--jot-color-brand)')
  assert.equal(help.getAttribute('aria-describedby'),tip().id)
  assert.equal(requests.length,0)
  help.click()
  assert.equal(tip(),null)
  assert.equal(help.hasAttribute('aria-describedby'),false)
  follow.focus()
  assert.ok(tip())
  assert.equal(follow.getAttribute('aria-describedby'),tip().id)
  window.dispatchEvent(new window.KeyboardEvent('keydown',{key:'Escape',cancelable:true}))
  assert.equal(tip(),null)
  assert.equal(window.document.activeElement,follow)
  follow.click()
  assert.deepEqual(requests,[{op:'press',revision:0,event:9}])
  help.click()
  attrs.tooltip='Edited note'
  host.request({op:'view'})
  assert.equal(tip(),null)
  help.click()
  assert.equal(tip().textContent,'Trail updates Edited note')
  attrs.disabled=true
  host.request({op:'view'})
  assert.equal(tip(),null)
  assert.ok(help.disabled)
  help.click()
  assert.equal(tip(),null)
  attrs.disabled=false
  host.request({op:'view'})
  follow.blur()
  follow.dispatchEvent(new window.Event('pointerover',{bubbles:true}))
  assert.equal(tip(),null)
  children=[]
  host.request({op:'view'})
  help.click()
  await new Promise(resolve=>window.setTimeout(resolve,40))
  assert.equal(tip(),null)
  host.dispose()
  window.close()
})

test('anchored surfaces flip, respect preview bounds and hide a pointer on a scrolled panel', () => {
  const {root,window} = dom()
  const glass = window.document.createElement('div')
  root.append(glass)
  const shadow = glass.attachShadow({mode:'open'})
  const screen = window.document.createElement('div')
  shadow.append(screen)
  const {place,dispose} = createSurfaces({root:screen,screen})
  const box = (left,top,width,height) => ({left,top,width,height,right:left+width,bottom:top+height})
  glass.getBoundingClientRect = () => box(100,100,380,345)
  const button = window.document.createElement('button')
  const panel = window.document.createElement('div')
  screen.append(button,panel)
  panel.getBoundingClientRect = () => box(0,0,230,160)
  button.getBoundingClientRect = () => box(130,120,144,44)
  assert.ok(place(panel,button,{preferred:'top'}))
  assert.equal(panel.dataset.placement,'bottom')
  assert.equal(panel.style.left,'108px')
  assert.equal(panel.style.top,'176px')
  assert.equal(panel.style.getPropertyValue('--jot-pointer'),'94px')
  assert.ok(panel.hasAttribute('data-pointer'))
  button.getBoundingClientRect = () => box(380,350,80,44)
  place(panel,button)
  assert.equal(panel.dataset.placement,'top')
  assert.equal(panel.style.left,'242px')
  place(panel,button,{preferred:'right'})
  assert.equal(panel.dataset.placement,'left')
  Object.defineProperty(panel,'scrollHeight',{value:600})
  place(panel,button)
  assert.ok(!panel.hasAttribute('data-pointer'))
  button.getBoundingClientRect = () => box(0,0,60,40)
  assert.equal(place(panel,button),false)
  dispose()
  window.close()
})

test('an accordion preserves the expanded keyed item across reorder, a popup closes on Escape', () => {
  const {root,window} = dom()
  const row = (key,open=false) => ({ tag:'disclosure', attrs:{key,label:key,open}, children:[{tag:'text',content:[key]}] })
  const rows = [row('First',true),row('Second')]
  const host=mount(root,()=>({ok:true,revision:0,view:{children:[
    {tag:'accordion',children:rows},
    {tag:'popover',attrs:{label:'Action'}, children:[{tag:'button',content:['Save']}]},
  ]}}))
  const [first,second,trigger] = root.querySelectorAll('[data-piece=trigger]')
  assert.equal(first.getAttribute('aria-expanded'),'true')
  second.click()
  assert.equal(first.getAttribute('aria-expanded'),'false')
  rows.reverse()
  host.request({op:'view'})
  assert.equal(root.querySelector('[data-piece=trigger]'),second)
  assert.equal(second.getAttribute('aria-expanded'),'true')
  trigger.click()
  assert.equal(window.document.activeElement.textContent,'Save')
  window.document.dispatchEvent(new window.KeyboardEvent('keydown',{key:'Escape',bubbles:true}))
  assert.equal(window.document.activeElement,trigger)
  assert.equal(trigger.getAttribute('aria-expanded'),'false')
  host.dispose()
  window.close()
})

test('tab keys skip disabled tabs and preserve the active keyed panel across reorder', () => {
  const { root, window } = dom()
  const tab = (key,disabled=false)=>({tag:'tab',attrs:{key,label:key,disabled},children:[{tag:'text',content:[key]}]})
  const rows=[tab('A'),tab('B',true),tab('C')]
  const host=mount(root,()=>({ok:true,revision:0,view:{children:[{tag:'tabs',children:rows}]}}))
  const [first,disabled,last]=root.querySelectorAll('[role=tab]')
  assert.equal(first.tabIndex,0)
  assert.equal(disabled.disabled,true)
  first.dispatchEvent(new window.KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}))
  assert.equal(window.document.activeElement,last)
  const panel = window.document.getElementById(last.getAttribute('aria-controls'))
  assert.equal(panel.textContent,'C')
  assert.equal(panel.hidden,false)
  rows.reverse()
  host.request({op:'view'})
  assert.equal(last,root.querySelector('[role=tab]'))
  assert.equal(root.querySelector('[role=tabpanel]:not([hidden])'),panel)
  rows.shift()
  host.request({op:'view'})
  assert.equal(first.getAttribute('aria-selected'),'true')
  host.dispose()
  window.close()
})

test('breadcrumbs transfer focus to the current page only when the active parent disappears', () => {
  const {root,window} = dom()
  const parent = {tag:'button',variant:'link',on:{press:{event:1}},children:['Coast']}
  const current = {tag:'text',children:['Opal Cove']}
  let items = [parent,current]
  const host = mount(root,msg=>{
    if (msg.op === 'press') items = [{tag:'text',children:['Coast']}]
    return {ok:true,revision:0,view:{children:[{tag:'breadcrumbs',children:items},{tag:'button',on:{press:{event:2}},children:['Next']}]}}
  })
  const location = () => root.querySelector('[aria-current=page]')
  const link = root.querySelector('nav button')
  assert.equal(root.querySelector('nav [data-piece=separator]:not([aria-hidden=true])'),null)
  assert.equal(location().tabIndex,-1)
  link.focus()
  host.request({op:'view'})
  assert.equal(window.document.activeElement,link)
  link.click()
  assert.equal(location().querySelector('[data-piece=label]').textContent,'Coast')
  assert.equal(window.document.activeElement,location())
  const outside = root.querySelectorAll('button')[0]
  outside.focus()
  items = [parent,current]
  host.request({op:'view'})
  assert.equal(window.document.activeElement,outside)
  assert.equal(root.querySelector('li:not([aria-current])').hasAttribute('tabindex'),false)
  host.dispose()
  window.close()
})

test('an explicit page window preserves endpoints and moves around the active page', () => {
  const {root,window} = dom()
  const attrs={value:1,pages:24,window:3}
  const host=mount(root,msg=>{
    if(msg.op==='page') attrs.value=msg.page
    return {ok:true,revision:0,view:{children:[{tag:'pagination',pager:5,attrs}]}}
  })
  const entries = () => [...root.querySelectorAll('[data-page]')].map(n=>n.textContent).join(' ')
  assert.equal(entries(),'1 2 3 … 24')
  root.querySelector('[data-page="24"]').click()
  assert.equal(entries(),'1 … 22 23 24')
  assert.equal(root.querySelector('[data-piece=next]').disabled,true)
  for (const [value, size, expected] of [
    [12,3,'1 … 11 12 13 … 24'], [1,1,'1 … 24'], [2,1,'1 2 … 24'],
    [12,1,'1 … 12 … 24'], [24,1,'1 … 24'], [23,2,'1 … 23 24'],
  ]) {
    Object.assign(attrs,{value, window:size})
    host.request({op:'view'})
    assert.equal(entries(),expected)
    assert.equal(root.querySelector('[aria-current=page]').textContent,String(value))
    assert.equal(root.querySelector('[data-piece=ellipsis]:not([aria-hidden=true])'),null)
  }
  for (const pages of [1,2,3,4,8,15,24,2147483647,Number.MAX_SAFE_INTEGER]) {
    for (const value of new Set([1,Math.ceil(pages/2),pages])) {
      for (let width=1; width<=7; width++) {
        Object.assign(attrs,{pages,value,window:width})
        host.request({op:'view'})
        const items=[...root.querySelectorAll('[data-piece=number]')].map(e=>Number(e.textContent))
        assert.ok(items.length<=width+2 && items.includes(value))
        assert.equal(items[0],1)
        assert.equal(items.at(-1),pages)
        assert.ok(items.slice(1).every((n,i)=>n>items[i]))
        assert.equal(items.filter((n,i)=>i && n-items[i-1]>1).length, root.querySelectorAll('[data-piece=ellipsis]').length)
      }
    }
  }
  host.dispose()
  window.close()
})

test('the pager stays bounded for large counts and disabled or detached widgets cannot send', () => {
  const { root,window } = dom()
  const sent=[]
  const attrs={pages:2147483647,value:100}
  let children=[{tag:'pagination',pager:42,attrs}]
  const host=mount(root,msg=>{
    if(msg.op==='page'){ sent.push(msg);attrs.value=msg.page }
    return {ok:true,revision:sent.length,view:{children}}
  })
  const next = root.querySelector('[data-piece=next]')
  assert.ok(root.querySelectorAll('[data-page]').length<=7)
  next.click()
  assert.deepEqual(sent,[{op:'page',pager:42,revision:0,page:101}])
  root.querySelector('[aria-current=page]').click()
  attrs.disabled=true
  host.request({op:'view'})
  assert.equal(next.disabled,true)
  next.click()
  attrs.disabled=false
  host.request({op:'view'})
  children=[]
  host.request({op:'view'})
  next.click()
  assert.equal(sent.length,1)
  host.dispose()
  window.close()
})

test('a dismissed status stays dismissed through repaint, new keys and new messages reopen it', () => {
  const {root,window}=dom()
  const notice={tag:'toast',attrs:{key:5,duration:0},variant:'success',children:[{tag:'text',content:['Saved']}]}
  const host=mount(root,()=>({ok:true,revision:0,view:{children:[notice]}}))
  const visible=()=>root.querySelector('[data-piece=notice]:not([hidden])')
  const dismiss=()=>visible().querySelector('[data-piece=dismiss]').click()
  assert.equal(visible().querySelector('[role=status]').textContent,'Saved')
  dismiss()
  host.resize()
  assert.equal(visible(),null)
  notice.attrs.key=6
  host.request({op:'view'})
  dismiss()
  notice.children[0].content[0]='Saved again'
  host.request({op:'view'})
  assert.equal(visible().querySelector('[role=status]').textContent,'Saved again')
  host.dispose()
  window.close()
})

test('a drag grip can be restyled without replacing it or styling the menu destinations', () => {
  const {root,window} = dom()
  const card = { tag:'flex', drag:{id:0,kind:'String'}, aria:{label:'Map'}, children:[],
    parts:{ handle:{attrs:{bg:'#16589b',color:'onBrand'}} } }
  const zone = { tag:'card',drop:{id:0,kind:'String'}, aria:{label:'Done'}, children:[] }
  const app = mount(root, () => ({ok:true,revision:0,view:{children:[card,zone]}}))
  const handle = root.querySelector('[data-piece=handle]')
  const face = handle.querySelector('[data-grip]')
  assert.equal(handle.style.backgroundColor,'')
  assert.equal(face.style.backgroundColor,'rgb(22, 88, 155)')
  assert.equal(face.style.color,'var(--jot-color-onBrand)')
  assert.equal(handle.querySelectorAll('svg circle').length,6)
  assert.equal(handle.querySelector('svg').getAttribute('aria-hidden'),'true')
  handle.click()
  assert.equal(root.querySelector('[data-piece=destination]').style.backgroundColor,'')
  delete card.parts
  app.resize()
  assert.equal(root.querySelector('[data-piece=handle]'),handle)
  assert.equal(handle.querySelectorAll('svg circle').length,6)
  assert.equal(handle.style.backgroundColor,'')
  assert.equal(face.style.color,'')
  assert.equal(face.style.backgroundColor,'')
  app.dispose()
  window.close()
})

test('only a plain two-line drag card reserves its caption for the grip', () => {
  const { root, window } = dom()
  const children = [{ tag:'text', content:['Gear'] }, { tag:'text', content:['Fill bottles'] }]
  const card = { tag:'flex', attrs:{}, drag:{id:0,kind:'String'}, aria:{label:'Fill bottles'}, children }
  const app = mount(root, () => ({ ok:true, revision:0, view:{children:[card]} }))
  const summary = root.querySelector('[data-drag-card]')
  assert.ok(summary)
  const grip = summary.querySelector('[data-piece=handle]')
  for (const attrs of [{dir:'row'}, {gap:0}, {gap:'md'}]) {
    card.attrs = attrs
    app.resize()
    assert.equal(summary.hasAttribute('data-drag-card'),false)
  }
  card.attrs = {}
  card.children = [...children,{tag:'slot',variant:'actions',children:[]}]
  app.resize()
  assert.ok(summary.hasAttribute('data-drag-card'))
  assert.equal(summary.querySelector('[data-piece=handle]'),grip)
  card.children = [...children,{tag:'button',content:['Open']}]
  app.resize()
  assert.equal(summary.hasAttribute('data-drag-card'),false)
  card.children = children
  delete card.drag
  app.resize()
  assert.equal(summary.hasAttribute('data-drag-card'),false)
  assert.equal(summary.querySelector('[data-piece=handle]'),null)
  app.dispose()
  window.close()
})

test('drawer configuration changes in place and keepOpen only delays dismissal', () => {
  const {root,window} = dom()
  let presses = 0
  const attrs = {label:'Filter',title:'Distance',cancel:'Done',edge:'end',width:336,presentation:'floating',keepOpen:true}
  const drawer = {tag:'drawer',attrs,children:[{tag:'button',content:['Short'],on:{press:{event:1}}}]}
  const app = mount(root,message=>{
    if (message.op==='press') presses++
    return {ok:true,revision:presses,view:{children:[drawer]}}
  })
  const panel = root.querySelector('[data-layer=drawer]')
  const trigger = root.querySelector('[data-piece=trigger]')
  trigger.click()
  assert.equal(panel.dataset.presentation, 'floating')
  assert.equal(panel.style.getPropertyValue('--jot-panel-width'), '336px')
  const choose = () => panel.querySelector('[data-piece=content] button').click()
  choose()
  assert.equal(presses,1)
  assert.equal(panel.hidden,false)
  panel.querySelector('[data-piece=dismiss]').click()
  assert.equal(panel.hidden,true)
  assert.equal(window.document.activeElement,trigger)
  delete attrs.keepOpen
  delete attrs.width
  attrs.presentation='full'
  app.request({op:'view'})
  trigger.click()
  assert.equal(panel.dataset.presentation,'full')
  assert.equal(panel.style.getPropertyValue('--jot-panel-width'),'')
  choose()
  assert.equal(presses,2)
  assert.equal(panel.hidden,true)
  app.dispose()
  window.close()
})

test('switching to a compact pager keeps the count live without hidden number buttons', () => {
  const {root,window} = dom()
  const pager = {tag:'pagination',pager:0,attrs:{pages:24,value:23}}
  const app = mount(root,message=>{
    if (message.op==='page') pager.attrs.value=message.page
    return {ok:true,revision:0,view:{children:[pager]}}
  })
  pager.variant='compact'
  app.request({op:'view'})
  const count = root.querySelector('[data-piece=page-count]')
  const next = root.querySelector('[data-piece=next]')
  assert.equal(root.querySelector('[data-page]'),null)
  assert.equal(count.getAttribute('aria-live'),'polite')
  assert.equal(count.textContent,'23 / 24')
  next.click()
  assert.equal(count.textContent,'24 / 24')
  assert.equal(next.disabled,true)
  delete pager.variant
  app.request({op:'view'})
  assert.equal(root.querySelector('[aria-current=page]').textContent,'24')
  app.dispose()
  window.close()
})

test('a gallery without images uses numbers and a spotlight retains its slide', () => {
  const {root,window} = dom()
  const slides = {tag:'carousel',variant:'gallery',children:['First','Next','Last'].map(title=>
    ({tag:'card',children:[{tag:'text',content:[title]}]}))}
  const app = mount(root,()=>({ok:true,revision:0,view:{children:[slides]}}))
  const piece = name => root.querySelector('[data-piece="'+name+'"]')
  const rail = piece('rail')
  Object.defineProperties(rail,{clientWidth:{value:240},scrollWidth:{value:720}})
  ;[...rail.children].forEach((child,i)=>Object.defineProperty(child,'offsetLeft',{value:i*240}))
  app.resize()
  const dots = piece('indicators')
  assert.equal(dots.textContent,'123')
  dots.children[1].click()
  assert.equal(rail.scrollLeft,240)
  assert.equal(rail.children[1].inert,false)
  slides.variant='spotlight'
  app.request({op:'view'})
  assert.equal(dots.childElementCount,0)
  assert.equal(piece('counter').hidden,false)
  assert.equal(piece('counter').textContent,'2 / 3')
  assert.equal(piece('next').hidden,false)
  assert.equal(piece('announcement').textContent,'2 of 3')
  app.dispose()
  window.close()
})

test('image viewer follows the picture, handles keys and preserves the original image and focus', () => {
  const {root,window} = dom()
  const photo = (src,alt) => ({tag:'image',attrs:{src,alt}})
  const initial = photo('coast.jpg','The shore')
  const node = {tag:'carousel',variant:'gallery',attrs:{fullscreen:true},children:[
    initial,{tag:'card',children:[{tag:'text',content:['Notes']}]},
    {tag:'card',children:[photo('ridge.jpg','Mountain lake'),{tag:'heading',variant:'2',content:['Ridge']}]},
  ]}
  const app = mount(root,()=>({ok:true,revision:0,view:{children:[node]}}))
  const part = name => root.querySelector('[data-piece="'+name+'"]')
  const rail = part('rail')
  Object.defineProperties(rail,{clientWidth:{value:300},scrollWidth:{value:900}})
  ;[...rail.children].forEach((child,i)=>Object.defineProperty(child,'offsetLeft',{value:i*300}))
  app.resize()
  const expand = part('expand'), viewer = part('viewer')
  assert.equal(expand.hidden,false)
  assert.equal(part('previous').childNodes.length,0)
  assert.equal(part('next').childNodes.length,0)
  assert.equal(viewer.hidden,true)
  assert.equal(part('image').hasAttribute('src'),false)
  expand.click()
  assert.equal(viewer.hidden,false)
  assert.equal(window.document.activeElement,part('close'))
  assert.equal(part('image').src,'https://example.test/coast.jpg')
  assert.equal(part('image').alt,'The shore')
  assert.equal(part('position').textContent,'1 / 2')
  assert.equal(part('back').disabled,true)
  assert.equal(viewer.querySelector('[data-jot]'),null)
  const key = key=>viewer.dispatchEvent(new window.KeyboardEvent('keydown',{key,bubbles:true}))
  key('ArrowRight')
  assert.equal(part('image').alt,'Mountain lake')
  assert.equal(part('caption').textContent,'Ridge')
  assert.equal(part('forward').disabled,true)
  assert.equal(rail.scrollLeft,600)
  key('+')
  assert.equal(part('image-area').hasAttribute('data-zoom'),true)
  key('Escape')
  assert.equal(viewer.hidden,true)
  assert.equal(part('image').hasAttribute('src'),false)
  assert.equal(window.document.activeElement,expand)
  part('previous').click()
  assert.equal(expand.hidden,true)
  part('previous').click()
  rail.children[0].click()
  assert.equal(viewer.hidden,false)
  node.attrs.disabled=true
  app.request({op:'view'})
  assert.equal(viewer.hidden,true)
  assert.equal(expand.disabled,true)
  rail.children[0].click()
  assert.equal(viewer.hidden,true)
  node.attrs.disabled=false
  node.attrs.fullscreen=false
  app.request({op:'view'})
  assert.equal(expand.hidden,true)
  assert.equal(rail.children[0].hasAttribute('data-cover'),false)
  assert.equal(rail.children[0].alt,'The shore')
  app.dispose()
  window.close()
})

test('an offline image or a slide without a photo never offers an empty viewer', () => {
  for (const child of [{tag:'image',attrs:{src:'https://example.org/hidden.jpg',alt:'Hidden'}},
    {tag:'card',attrs:{part:'no-art'},children:[{tag:'text',content:['Just text']}]}]) {
    const {root,window} = dom()
    const carousel = {tag:'carousel',attrs:{fullscreen:true},children:[child]}
    const app = mount(root,()=>({ok:true,revision:0,view:{children:[carousel]}}),{offline:true})
    const rail = root.querySelector('[data-piece=rail]')
    Object.defineProperty(rail,'clientWidth',{value:300})
    app.resize()
    assert.equal(root.querySelector('[data-piece=expand]').hidden,true)
    rail.children[0].click()
    assert.equal(root.querySelector('dialog[open]'),null)
    assert.equal(root.querySelector('img[src]'),null)
    app.dispose()
    window.close()
  }
})

test('viewer layouts follow the carousel by default and accept independent overrides', () => {
  const {root,window} = dom()
  const card = {tag:'card', children:[
    {tag:'image',attrs:{src:'harbor.jpg',alt:'Boats in a harbor'}},
    {tag:'text',content:['Coastal walk']},
    {tag:'heading',variant:'2',content:['Harbor']},
    {tag:'text',content:['5 km']},
    {tag:'text',aria:{hidden:true},content:['Hidden notes']},
    {tag:'button',children:[{tag:'text',content:['Remove']}]},
  ]}
  const carousel = {tag:'carousel',variant:'snap',attrs:{fullscreen:true},children:[
    card,{tag:'image',attrs:{src:'hills.jpg',alt:'Hills'}}
  ]}
  const app = mount(root,()=>({ok:true,revision:0,view:{children:[carousel]}}))
  const part = key=>root.querySelector('[data-piece="'+key+'"]')
  const rail = part('rail')
  Object.defineProperties(rail,{clientWidth:{value:300},scrollWidth:{value:600}})
  Object.defineProperty(rail.lastElementChild,'offsetLeft',{value:300})
  app.resize()
  part('expand').click()
  const viewer = part('viewer')
  assert.equal(viewer.dataset.viewer,'lightbox')
  part('screen').click()
  assert.equal(viewer.dataset.viewer,'full')
  part('screen').click()
  assert.equal(viewer.dataset.viewer,'lightbox')
  viewer.click()
  assert.equal(viewer.hidden,true)
  part('expand').click()
  for (const [variant,mode] of [['slideshow','full'],['gallery','filmstrip'],['spotlight','details']]) {
    carousel.variant = variant
    app.request({op:'view'})
    assert.equal(viewer.dataset.viewer,mode)
    assert.equal(part('caption').textContent,'Harbor')
  }
  assert.equal(part('image-kicker').textContent,'Coastal walk')
  assert.equal(part('image-details').textContent,'5 km')
  assert.doesNotMatch(viewer.textContent,/Hidden notes|Remove/)
  carousel.attrs = {viewer:'filmstrip'}
  app.request({op:'view'})
  const thumbs = part('filmstrip').children
  assert.equal(thumbs.length,2)
  thumbs[1].click()
  assert.equal(part('caption').textContent,'Hills')
  assert.equal(thumbs[1].getAttribute('aria-current'),'true')
  assert.equal(thumbs[0].tabIndex,-1)
  assert.equal(thumbs[1].tabIndex,0)
  carousel.attrs.viewer = 'details'
  app.request({op:'view'})
  assert.equal(part('image-details').hidden,true)
  assert.equal(part('image-kicker').hidden,true)
  assert.equal(thumbs.length,0)
  assert.equal(part('caption').textContent,'Hills')
  carousel.attrs.fullscreen = false
  app.request({op:'view'})
  assert.equal(viewer.hidden,true)
  assert.equal(part('expand').hidden,true)
  app.dispose()
  window.close()
})

test('auth transitions discard detached DOM editors and never touch unscoped storage', async t => {
  const { root, window, input, buttons } = dom()
  const operations = []
  const app = mount(root, await model('session-test'), {
    ownModel: true, storageKey: 'shared',
    storage: {
      getItem() { operations.push('read') },
      setItem() { operations.push('write') },
    },
  })
  t.after(() => { app.dispose(); window.close() })
  assert.equal(root.textContent, 'Sign in to continue.')
  assert.equal(input(), null)
  assert.ok(app.changeSession(true).ok)
  const draft = input()
  const earn = buttons()[0]
  const edit = value => {
    draft.value = value
    draft.dispatchEvent(new window.Event('input', { bubbles:true }))
  }
  edit('private text')
  earn.click()
  buttons()[1].click()
  draft.focus()
  assert.equal(window.document.activeElement, draft)
  assert.equal(input(), draft)
  assert.equal(input().value, 'private text')
  assert.match(root.textContent, /Points 10Dark true/)
  draft.dispatchEvent(new window.CompositionEvent('compositionstart'))
  draft.value = 'unfinished text'
  const owner = app.changeSession(true)
  assert.ok(owner.ok)
  assert.notEqual(input(), draft)
  assert.equal(input().value, '')
  assert.ok(!draft.isConnected && !earn.isConnected)
  assert.notEqual(window.document.activeElement, input())
  draft.dispatchEvent(new window.CompositionEvent('compositionend'))
  edit('late editor')
  earn.click()
  assert.equal(owner.revision, app.value.revision)
  assert.match(root.textContent, /Points 0Dark true/)
  buttons()[0].click()
  assert.match(root.textContent, /Points 10/)
  app.changeSession(false)
  assert.equal(root.textContent, 'Sign in to continue.')
  assert.equal(buttons().length, 0)
  assert.deepEqual(operations, [])
})

test('a typed host update retains focus, selection and drafts, ignoring obsolete frames', async t => {
  const { root, window, input, buttons } = dom()
  const effects = [], writes = []
  const app = mount(root, await model('board-test'), {
    ownModel:true, onEffect: e => effects.push(e), storageKey:'board',
    storage:{ getItem:()=>null, setItem:(_, text)=>writes.push(JSON.parse(text)) },
  })
  t.after(() => { app.dispose(); window.close() })
  assert.equal(app.value.needsProps, true)
  assert.equal(buttons().length, 0)
  assert.ok(app.replaceProps({round:1, players:[]}).ok)
  assert.equal(writes.length, 0)
  const field = input()
  field.focus()
  field.value = 'My answer'
  field.dispatchEvent(new window.Event('input', { bubbles:true }))
  field.setSelectionRange(3, 9)
  const prior = app.value.revision
  const before = writes.length
  const amber = {id:1, name:'Amber', score:10}
  const updated = app.replaceProps({round:2, players:[amber], winner:amber}, prior)
  assert.ok(updated.ok && app.value === updated)
  assert.equal(writes.length, before)
  assert.equal(input(), field)
  assert.equal(window.document.activeElement, field)
  assert.deepEqual([field.value, field.selectionStart, field.selectionEnd], ['My answer',3,9])
  assert.equal(app.replaceProps({round:1, players:[]}, prior).error.code, 'stale-event')
  assert.equal(app.value, updated)
  assert.doesNotMatch(root.textContent, /stale-event/i)
  assert.match(root.textContent, /Round 2Points 10 · Amber/)
  buttons()[1].click()
  assert.deepEqual(effects, [{action:'server.post',args:['/buzz',2]}])
  buttons()[0].click()
  assert.deepEqual(writes.at(-1).model, {draft:'My answer',last:2})
})

test('K-08 · preserve unreadable saves and keep playing in memory after failed restores', async t => {
  const { window, root, buttons } = dom()
  t.after(() => window.close())
  const source = await model('pairs')
  const valid = source({ op:'save' }).saved
  source.close()
  const cases = [
    ['empty', ''],
    ['truncated', JSON.stringify(valid).slice(0,-3)],
    ['invalid', 'null'],
    ['future', JSON.stringify({ ...valid, schema:'pairs-next' })],
    ['wrong model', JSON.stringify({ ...valid, model:{ count:99 } })],
    ['read denied', 'existing copy'],
  ]
  for (const [key, bytes] of cases) {
    let saved = bytes, writes = 0
    const errors = []
    const app = mount(root, await model('pairs'), {
      ownModel:true, storageKey:key,
      storage:{
        getItem() {
          if (key === 'read denied') throw new Error('Access denied')
          return saved
        },
        setItem(_, value) { writes++; saved = value },
      },
      onStorageError:(error, issue)=>errors.push({ error, issue }),
    })
    try {
      buttons()[0].click()
      buttons()[6].click()
      assert.match(root.textContent, /Pairs left\s+5/)
      buttons()[12].click()
      assert.match(root.textContent, /Pairs left\s+6/)
      assert.ok(app.request({op:'reset'}).ok)
      assert.equal(saved, bytes, 'overwrote ' + key)
      assert.equal(writes, 0)
      assert.equal(errors.length, 1)
      assert.ok(errors[0].error instanceof Error)
      const expected = key === 'future' ? 'incompatible' : key === 'read denied' ? 'unavailable' : 'unreadable'
      assert.equal(errors[0].issue.code, expected, key)
      assert.match(errors[0].issue.message, /Saving paused/)
      assert.doesNotMatch(errors[0].issue.message, /existing copy|pairs-next|Access denied/)
    } finally { app.dispose() }
  }
})

test('a session never even reads the localStorage getter and an oversized save leaves the old copy alone', async t => {
  const { root, window, buttons } = dom()
  const storage = window.localStorage
  let reads = 0
  Object.defineProperty(window, 'localStorage', { get() { reads++; return storage } })
  t.after(() => window.close())
  const opts = { ownModel:true, storage:'local', storageKey:'check' }
  const auth = mount(root, await model('session-test'), opts)
  auth.changeSession(true)
  auth.dispose()
  assert.equal(reads, 0)
  const run = await model('pairs')
  let saves = 0
  const send = command => {
    if (command.op === 'save' && ++saves > 1) return { ok:false, error:{ code:'save-too-large' } }
    return run(command)
  }
  const app = mount(root, send, { ...opts, ownModel:false })
  try {
    buttons()[0].click()
    const saved = storage.getItem('check')
    assert.ok(saved)
    buttons()[6].click()
    assert.match(root.querySelector('[role=status]').textContent, /save is too large/)
    buttons()[12].click()
    assert.equal(storage.getItem('check'), saved)
    assert.equal(saves, 2)
    assert.equal(reads, 1)
  } finally { app.dispose(); run.close() }
})

test('K-08 · a write denial leaves the last acknowledged save alone', async t => {
  const { window, root, buttons } = dom()
  let saved = null, writes = 0
  const storage = {
    getItem:()=>saved,
    setItem(_, text) {
      if (++writes > 1) throw new Error('Full')
      saved = text
    },
  }
  const app = mount(root, await model('pairs'), { ownModel:true, storage, storageKey:'offline' })
  t.after(()=>{app.dispose();window.close()})
  buttons()[0].click()
  const original = saved
  assert.ok(original)
  buttons()[6].click()
  assert.match(root.textContent,/Pairs left\s+5/)
  assert.match(root.querySelector('[role=status]').textContent,/memory/)
  buttons()[12].click()
  assert.equal(saved, original)
  assert.equal(writes,2)
  assert.match(root.querySelector('[role=status]').textContent,/memory/)
})

test('K-08 · a second browser handle cannot overwrite a copy another tab already changed', async t => {
  const { window, root, buttons } = dom()
  const storage = window.localStorage
  const other = window.document.createElement('main')
  window.document.body.append(other)
  const opts = { storage, storageKey:'same-key', ownModel:true }
  const first = mount(root, await model('pairs'), opts)
  const second = mount(other, await model('pairs'), opts)
  t.after(() => {first.dispose(); second.dispose(); window.close()})
  buttons()[0].click()
  buttons()[6].click()
  const newest = storage.getItem('same-key')
  other.querySelectorAll('button')[1].click()
  assert.equal(storage.getItem('same-key'), newest)
  assert.match(other.querySelector('[role=status]').textContent,/Another tab changed.*memory/)
  assert.match(root.textContent,/Pairs left\s+5/)
  assert.match(other.textContent,/Pairs left\s+6/)
})

test('a composing editor stays attached through keyed moves and commits once to its new handle', async t => {
  for (const index of [1, 0]) {
    const { window, root, buttons } = dom()
    const sent = []
    const app = mount(root, await model('guests'), { ownModel: true, onResponse: m => sent.push(m) })
    t.after(() => { app.dispose(); window.close() })
    const inputs = () => root.querySelectorAll('input')
    const field = inputs()[index]
    const blur = []
    field.addEventListener('blur', () => blur.push(true))
    field.focus()
    field.select()
    field.dispatchEvent(new window.CompositionEvent('compositionstart', { bubbles: true }))
    field.value = 'にほ'
    field.dispatchEvent(new window.InputEvent('input', { bubbles: true, isComposing: true }))
    field.setSelectionRange(1, 2, 'backward')
    sent.length = 0
    buttons()[0].click()
    field.form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
    assert.deepEqual(sent, [])
    buttons()[1].click()
    app.resize()
    assert.deepEqual(sent.map(m => m.op), ['press'])
    assert.equal(inputs()[1 - index], field)
    assert.equal(window.document.activeElement, field)
    assert.equal(field.value, 'にほ')
    assert.deepEqual([field.selectionStart, field.selectionEnd, field.selectionDirection], [1, 2, 'backward'])
    assert.deepEqual(blur, [])
    field.value = '日本'
    field.dispatchEvent(new window.InputEvent('input', { bubbles: true, isComposing: false }))
    assert.equal(sent.length, 1)
    const revision = app.value.revision
    field.dispatchEvent(new window.CompositionEvent('compositionend', { data: '日本', bubbles: true }))
    field.dispatchEvent(new window.InputEvent('input', { data: '日本', bubbles: true }))
    assert.deepEqual(sent.slice(1), [{ op: 'edit', revision, field: 1 - index, value: '日本' }])
    buttons()[0].click()
    assert.ok(root.textContent.endsWith(index ? '日本, Ada' : 'Ben, 日本'))
  }
})

test('cancelled, locked, removed and retired editors cannot leak composition into the next draft', async t => {
  const { window, root, input, buttons } = dom()
  const edits = []
  const app = mount(root, await model('guests'), {
    ownModel: true, onResponse: m => { if (m.op === 'edit') edits.push(m.value) },
  })
  t.after(() => { app.dispose(); window.close() })
  function start() {
    const field = input()
    field.focus()
    field.dispatchEvent(new window.CompositionEvent('compositionstart'))
    field.value = 'にほ'
    field.dispatchEvent(new window.InputEvent('input', { isComposing: true }))
    return value => {
      field.value = value
      field.dispatchEvent(new window.CompositionEvent('compositionend'))
      field.dispatchEvent(new window.InputEvent('input'))
    }
  }
  start()('Ada')
  const lock = start()
  buttons()[4].click()
  assert.equal(input().value, 'Ada')
  buttons()[4].click()
  lock('obsolete')
  assert.equal(input().value, 'Ada')
  const hide = start()
  buttons()[3].click()
  buttons()[3].click()
  hide('removed')
  const reset = start()
  assert.ok(app.request({ op: 'reset' }).ok)
  reset('late')
  assert.deepEqual(edits, [])
  assert.equal(input().value, 'Ada')
  start()('日本')
  input().value = 'Ava'
  input().dispatchEvent(new window.InputEvent('input'))
  assert.deepEqual(edits, ['日本', 'Ava'])
})

test('declarative loaders share demand, abort obsolete callbacks and keep the active editor', async t => {
  const { root, window, input, buttons } = dom()
  const requests = []
  const settle = () => new Promise(resolve => setImmediate(resolve))
  const app = mount(root, await model('feed-test'), { ownModel:true, load: (item,signal) =>
    new Promise(resolve => requests.push({ ...item, signal, resolve })) })
  t.after(() => { app.dispose(); window.close() })
  assert.equal(requests.length,0)
  assert.ok(app.changeSession(true).ok)
  assert.equal(root.textContent,'Loading profile…')
  await settle()
  assert.deepEqual(requests.map(r=>r.method),['app/api.getCurrentUser'])
  requests[0].resolve({error:{code:'lost',message:'Lost connection'}})
  await settle()
  assert.equal(root.textContent,'Lost connectionRetry profile')
  buttons()[0].click()
  await settle()
  requests[1].resolve({value:{id:'sam',name:'Sam'}})
  await settle()
  assert.deepEqual(requests.slice(2).map(r=>r.method),['app/api.notifications','app/api.activity'])
  const note = input()
  note.focus()
  note.value = 'Draft'
  note.dispatchEvent(new window.Event('input'))
  note.setSelectionRange(1,3)
  app.resize()
  buttons()[0].click()
  assert.ok(requests[3].signal.aborted)
  assert.ok(!requests[2].signal.aborted)
  requests[3].resolve({value:[{id:'old',title:'Expired'}]})
  requests[2].resolve({value:[{id:'1',title:'Booking confirmed'}]})
  await settle()
  assert.equal(requests.length,4)
  assert.match(root.textContent,/Booking confirmed/)
  assert.doesNotMatch(root.textContent,/Expired/)
  assert.ok(app.refresh('account.user').ok)
  assert.ok(app.refresh('account.user').ok)
  await settle()
  assert.equal(requests.length,5)
  requests[4].resolve({value:{id:'sam',name:'Sammy'}})
  await settle()
  assert.match(root.textContent,/Sammy/)
  assert.equal(requests.length,5)
  assert.equal(input(), note)
  assert.equal(input().value,'Draft')
  assert.equal(window.document.activeElement, note)
  assert.deepEqual([note.selectionStart,note.selectionEnd],[1,3])
  assert.ok(app.changeSession(true).ok)
  await settle()
  assert.equal(requests.length,6)
  app.changeSession(false)
  assert.ok(requests[5].signal.aborted)
  requests[5].resolve({value:{id:'sam',name:'Sammy'}})
  await settle()
  assert.equal(root.textContent,'Sign in to continue.')
  app.changeSession(true)
  await settle()
  app.dispose()
  assert.ok(requests[6].signal.aborted)
  requests[6].resolve({value:{id:'sam',name:'Sammy'}})
  await settle()
  assert.equal(root.textContent,'')
})

test('unexpected adapter failures stay private and require an explicit retry', async t => {
  const {root,window} = dom()
  const calls = [], faults = []
  const settle = () => new Promise(resolve => setImmediate(resolve))
  const app = mount(root, await model('feed-test'), { ownModel:true,
    load: async ({method}) => {
      calls.push(method)
      if (calls.length === 1) throw new Error('Raw service detail')
      if (calls.length === 2) return {value:['id','name']}
      if (calls.length === 3) return {value:null,error:'ambiguous'}
      return method.endsWith('getCurrentUser') ? {value:{id:'live',name:'Sam'}} : {value:[]}
    },
    onLoadError: error => faults.push(error),
  })
  t.after(() => { app.dispose(); window.close() })
  app.changeSession(true)
  for (let i=1;i<=3;i++) {
    await settle()
    app.resize()
    assert.equal(calls.length,i)
    assert.equal(faults.length,i)
    assert.doesNotMatch(root.textContent,/Raw service|ambiguous/)
    assert.match(root.textContent,/Couldn’t load data/)
    root.querySelector('.jot-load-notice button').click()
    app.retryLoads()
  }
  await settle()
  assert.equal(calls.length,6)
  assert.match(root.textContent,/Hello, Sam/)
  assert.equal(root.querySelector('.jot-load-notice'),null)
})

const flushServices = () => new Promise(resolve => setImmediate(resolve))

async function mountEditor(t,options = {}) {
  const controls = dom()
  const {root,window,input,buttons} = controls
  const calls = [], writes = [], faults = []
  const service = await model('edit-test')
  const config = {
    ownModel:true,
    load:async item => {
      calls.push(item)
      return {value:item.resource === 'account.user' ? {id:'s',name:'Sam'} : []}
    },
    write:(item,signal) => new Promise((resolve,reject)=>writes.push({...item,signal,resolve,reject})),
    onWriteError:(error,item)=>faults.push({error,item}),
    ...options,
  }
  const app = mount(root,service,config)
  t.after(()=>{ app.dispose(); if (!config.ownModel) service.close(); window.close() })
  function type(name) {
    input().value = name
    input().dispatchEvent(new window.Event('input'))
  }
  async function save(name) {
    type(name)
    buttons()[0].click()
    await flushServices()
  }
  app.changeSession(true)
  await flushServices()
  return {...controls, service, config, app, type, save, calls, writes, faults}
}

test('one write per submit, no redundant GET, and a confirmed name never destroys a newer draft', async t => {
  const {app,root,window,input,buttons,type,save,calls,writes,faults} = await mountEditor(t)
  const field = input()
  buttons()[0].click()
  await flushServices()
  assert.equal(writes.length,0)
  await save('  Ada  ')
  assert.equal(writes[0].method,'app/api.updateUser')
  assert.deepEqual(writes[0].args,[{name:'Ada'}])
  assert.ok(buttons()[0].disabled)
  assert.match(root.textContent,/Hello, Sam/)
  assert.match(root.textContent,/Saving…/)
  field.focus()
  type('New draft')
  field.setSelectionRange(1,3)
  root.querySelector('form').dispatchEvent(new window.Event('submit',{cancelable:true}))
  app.resize()
  await flushServices()
  assert.equal(writes.length,1)
  writes[0].resolve({value:{id:'s',name:'Ada L.'}})
  await flushServices()
  assert.equal(app.value.writes,undefined)
  assert.match(root.textContent,/Hello, Ada L\./)
  assert.equal(input().value,'New draft')
  assert.equal(field,window.document.activeElement)
  assert.deepEqual([field.selectionStart,field.selectionEnd],[1,3])
  assert.ok(!buttons()[0].disabled)
  await save('Bea')
  writes[1].resolve({error:{code:'taken',message:'That name is taken.'}})
  await flushServices()
  assert.match(root.textContent,/Hello, Ada L\./)
  assert.match(root.textContent,/That name is taken/)
  assert.doesNotMatch(root.textContent,/Retry profile|Retry lists/)
  assert.equal(input().value,'Bea')
  await save('Bella')
  assert.doesNotMatch(root.textContent,/That name is taken/)
  writes[2].resolve({value:{id:'s',name:'Bella L.'}})
  await flushServices()
  assert.equal(input().value,'Bella L.')
  assert.equal(calls.length,3)
  assert.equal(writes.length,3)
  assert.equal(faults.length,0)
})

test('lost and invalid write replies trigger reconciliation, never an invisible retry', async t => {
  const {app,root,window,input,save,calls,writes,faults} = await mountEditor(t)
  const cases = [
    w=>w.reject(new Error('Private adapter details')),
    w=>w.resolve({value:{id:'other',name:'Wrong owner'}}),
    w=>w.resolve({error:{code:'missing'}}),
    w=>w.resolve({value:null,error:'ambiguous'}),
    w=>w.resolve({uncertain:true}),
  ]
  for (const [i,finish] of cases.entries()) {
    await save('Name '+i)
    finish(writes[i])
    await flushServices()
    assert.equal(writes.length,i+1)
    assert.equal(calls.length,i+4)
    assert.equal(calls.at(-1).resource,'account.user')
    assert.equal(input().value,'Name '+i)
    assert.match(root.textContent,/Could not confirm the save/)
    assert.doesNotMatch(root.textContent,/Wrong owner|Private adapter|ambiguous|missing|invalid-reply|Try again/)
    input().dispatchEvent(new window.Event('focus'))
    app.retryLoads()
    app.resize()
    await flushServices()
    assert.equal(writes.length,i+1)
    assert.equal(app.value.writes,undefined)
  }
  assert.equal(faults.length,4)
  assert.equal(faults[0].item.request,writes[0].request)
  assert.equal(faults[0].item.args,undefined)
})

test('logout, immediate owner changes and disposal retire writes before late completions', async t => {
  const {app,root,buttons,type,save,writes,faults} = await mountEditor(t)
  type('Private draft')
  buttons()[0].click()
  app.changeSession(true)
  await flushServices()
  assert.equal(writes.length,0)
  await save('Private draft')
  writes[0].signal.addEventListener('abort', () => app.changeSession(true))
  app.changeSession(false)
  assert.ok(writes[0].signal.aborted)
  writes[0].resolve({value:{id:'s',name:'Old account'}})
  await flushServices()
  assert.match(root.textContent,/Hello, Sam/)
  assert.doesNotMatch(root.textContent,/Old account|Private draft/)
  await save('Another name')
  app.dispose()
  assert.ok(writes[1].signal.aborted)
  writes[1].reject(new Error('Already closed'))
  await flushServices()
  assert.equal(root.textContent,'')
  assert.equal(faults.length,0)
})

test('remounting the same model after an interrupted write never sends it twice', async t => {
  const {app,root,save,writes,calls,config,service} = await mountEditor(t,{ownModel:false})
  await save('Offline')
  app.dispose()
  assert.ok(writes[0].signal.aborted)
  const replacement = mount(root,service,config)
  try {
    writes[0].resolve({value:{id:'s',name:'Old response'}})
    await flushServices()
    assert.equal(writes.length,1)
    assert.equal(calls.length,4)
    assert.equal(replacement.value.writes,undefined)
    assert.match(root.textContent,/Hello, Sam/)
    assert.doesNotMatch(root.textContent,/Old response|Saving…/)
  } finally { replacement.dispose() }
})
