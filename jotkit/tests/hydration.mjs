import { strict as assert } from 'node:assert'
import { before, test } from 'node:test'
import { buildFixture } from './hydration-fixture.mjs'
import { JSDOM } from 'jsdom'
import { hydrate, mount } from '../host/dom.mjs'
import { openModel } from '../host/wasm.mjs'

import { attachGalleries } from '../host/gallery.mjs'
import { createRenderers } from '../host/renderers.mjs'

let html, wasm, contact, gallery, islands

before(() => {
  const home = buildFixture('home')
  html = home.html
  wasm = home.wasm
  contact = buildFixture('contact')
  gallery = buildFixture('gallery')
  islands = buildFixture('islands')
})

function page(t) {
  const { window } = new JSDOM('<div id="app">' + html + '</div>', { url:'https://example.test/#projects' })
  t.after(() => window.close())
  const doc = window.document
  const root = doc.getElementById('app')
  const [maps, puzzle] = root.querySelectorAll('article a')
  const [all, games] = root.querySelectorAll('[data-part="filters"] button')
  return { root, doc, maps, puzzle, all, games }
}

test('the initial HTML supports fragment navigation and escaped links without a model', t => {
  const { root, maps, puzzle, all, games } = page(t)
  assert.equal(root.querySelector('header a').getAttribute('href'), '#projects')
  assert.ok(root.querySelector('section#projects[data-id="projects"]:target'))
  assert.equal(maps.getAttribute('href'), '/maps?view=all&sort=name')
  assert.equal(maps.textContent, 'Maps & Trails')
  assert.equal(puzzle.href, 'https://example.test/puzzle')
  assert.equal(puzzle.textContent, 'Sam\'s "<Puzzle>"')
  assert.equal(puzzle.getAttribute('aria-label'), puzzle.textContent)
  assert.equal(root.querySelector('puzzle,script'), null)
  assert.match(html, /&lt;Puzzle&gt;/)
  assert.match(html, /view=all&amp;sort=name/)
  assert.ok(all.disabled && games.disabled)
})

test('hydration keeps focused links and keyed rows and sends one press per click', async t => {
  const { doc, root, maps, puzzle, all, games } = page(t)
  const before = [...root.querySelectorAll('*')].map(node => [node, node.parentNode])
  const text = puzzle.firstChild
  const send = await openModel(wasm)
  t.after(send.close)
  const presses = []
  puzzle.focus()
  const app = hydrate(root, message => {
    if (message.op === 'press') presses.push(message)
    return send(message)
  })
  assert.ok(app.value.ok)
  before.forEach(([node, parent]) => {
    assert.ok(node.isConnected)
    assert.equal(node.parentNode, parent)
  })
  assert.equal(puzzle.firstChild, text)
  assert.throws(() => hydrate(root,send), /unclaimed/)
  assert.equal(doc.activeElement, puzzle)
  assert.equal(doc.location.hash, '#projects')
  assert.ok(!all.disabled && !games.disabled)
  assert.equal(all.getAttribute('aria-pressed'), 'true')
  games.click()
  assert.equal(presses.length, 1)
  assert.equal(games.getAttribute('aria-pressed'), 'true')
  assert.equal(maps.isConnected, false)
  assert.equal(root.querySelector('article a'), puzzle)
  assert.equal(doc.activeElement, puzzle)
  all.click()
  assert.equal(presses.length, 2)
  assert.equal(root.querySelectorAll('article a')[1], puzzle)
  app.dispose()
})

test('a fallback link becomes a dialog trigger in place and returns focus on dismissal', async t => {
  const { doc, root } = page(t)
  const trigger = root.querySelector('footer a[href="/puzzle"]')
  const caption = trigger.querySelector('p')
  trigger.focus()
  assert.equal(root.querySelector('dialog'), null)
  const app = hydrate(root, await openModel(wasm), { ownModel:true })
  assert.equal(doc.activeElement, trigger)
  assert.equal(trigger.querySelector('p'), caption)
  assert.equal(trigger.getAttribute('role'), 'button')
  assert.equal(trigger.getAttribute('href'), '/puzzle')
  const panel = root.querySelector('dialog')
  trigger.click()
  assert.ok(panel.open)
  panel.querySelector('[data-piece="dismiss"]').click()
  assert.equal(doc.activeElement, trigger)
  assert.equal(panel.open, false)
  app.dispose()
})

test('native questions keep pre-start choices and persistent parts keep focus through updates', async t => {
  const { root, doc, games } = page(t)
  const [first, second] = root.querySelectorAll('details')
  const summary = first.querySelector('summary')
  const label = second.querySelector('summary p')
  assert.ok(!first.open && second.open)
  summary.click()
  label.click()
  assert.ok(first.open && !second.open)
  const slot = root.querySelector('[data-part=contactForm]')
  const form = doc.createElement('form')
  form.innerHTML = '<textarea name="message" minlength="8"></textarea>'
  slot.append(form)
  const message = form.firstChild
  message.value = 'Not sent'
  message.focus()
  message.setSelectionRange(1, 5)
  const original = root.innerHTML
  const send = await openModel(wasm)
  // Neither arbitrary extra DOM nor a different registered node may be adopted.
  for (const parts of [undefined, new Map([['contactForm',form.cloneNode(true)]])]) {
    assert.throws(() => hydrate(root,send,{ parts }), /hydration mismatch/)
    assert.equal(original, root.innerHTML)
    assert.equal(doc.activeElement, message)
  }
  const app = hydrate(root,send,{ ownModel:true, parts:new Map([['contactForm',form]]) })
  assert.equal(summary.getAttribute('aria-expanded'),'true')
  assert.equal(first.firstChild,summary)
  assert.equal(second.querySelector('summary p'), label)
  games.click()
  app.resize()
  assert.equal(doc.activeElement,message)
  assert.deepEqual([message.selectionStart,message.selectionEnd,message.value],[1,5,'Not sent'])
  assert.ok(first.open && !second.open)
  summary.click()
  assert.ok(!first.open)
  assert.equal(summary.getAttribute('aria-expanded'),'false')
  app.dispose()
})

test('key type and destination drift reject the entire fragment before any binding', async t => {
  for (const change of [
    ({ puzzle }) => puzzle.closest('article').setAttribute('data-jot-key', '"2"'),
    ({ puzzle }) => puzzle.setAttribute('href', '/stale'),
  ]) {
    const instance = page(t)
    change(instance)
    const { root, games } = instance
    const fallback = root.innerHTML
    const send = await openModel(wasm)
    assert.throws(() => hydrate(root, send, { ownModel:true }), /hydration mismatch/)
    assert.throws(() => send({op:'view'}), /closed/)
    assert.equal(root.innerHTML, fallback)
    assert.ok(games.disabled)
    assert.equal(games.onclick, null)
  }
})

test('a late mismatch leaves the fallback untouched, with ordinary mount still available', async t => {
  const { doc, root, puzzle, games } = page(t)
  const send = await openModel(wasm)
  t.after(send.close)
  puzzle.textContent = 'Earlier build'
  puzzle.focus()
  const fallback = root.innerHTML
  const calls = []
  assert.throws(() => hydrate(root, message => {
    calls.push(message.op)
    return send(message)
  }))
  assert.equal(root.innerHTML, fallback)
  assert.equal(doc.activeElement, puzzle)
  assert.ok(games.disabled)
  games.dispatchEvent(new doc.defaultView.MouseEvent('click', { bubbles: true }))
  assert.deepEqual(calls, ['view'])
  const app = mount(root, send)
  assert.equal(puzzle.isConnected, false)
  root.querySelectorAll('button')[1].click()
  assert.equal(root.querySelectorAll('article').length, 1)
  app.dispose()
  assert.equal(root.childNodes.length, 0)
})

test('a static photo link can open before the screen hydrates, with both owners preserving the trigger', async t => {
  const {window} = new JSDOM('<main>'+gallery.html+'</main>',{url:'https://example.test/book'})
  t.after(()=>window.close())
  window.HTMLDialogElement.prototype.showModal = function() { this.open = true }
  const root = window.document.querySelector('main')
  const photos = attachGalleries(root, {walks:[{id:'coast',src:'/large.webp',alt:'Coast'}]})
  const trigger = root.querySelector('[data-gallery=walks][data-photo=coast]')
  assert.equal(trigger.getAttribute('href'),'/coast.webp')
  trigger.click()
  const dialog = window.document.querySelector('dialog[open]')
  assert.ok(dialog && !root.contains(dialog))
  const app = hydrate(root,await openModel(gallery.wasm),{ownModel:true})
  app.resize()
  assert.ok(dialog.contains(window.document.activeElement))
  photos.close()
  assert.equal(window.document.activeElement,trigger)
  assert.equal(root.querySelector('[data-photo=coast]'),trigger)
  trigger.click()
  assert.equal(photos.value.id,'coast')
  photos.dispose()
  app.dispose()
})

test('registered views keep their own DOM, focus and typed state across keyed moves and release on removal', async t => {
  const {window} = new JSDOM('<main>'+islands.html+'</main>',{pretendToBeVisual:true})
  t.after(()=>window.close())
  const doc = window.document, root = doc.querySelector('main')
  const wait = () => new Promise(resolve=>window.requestAnimationFrame(()=>window.requestAnimationFrame(resolve)))
  const [ridge,coast] = root.querySelectorAll('section')
  const poster = ridge.firstChild
  const mounts = [], disposed = [], events = [], updates = []
  let emit
  const renderers = createRenderers(new Map([['landscape',{
    props:{name:'string',night:'boolean'}, events:{choose:'integer'}, fallback:'poster',
    mount(ctx) {
      mounts.push(ctx.key)
      const input = doc.createElement('input')
      input.value = ctx.props.name
      ctx.root.append(input)
      input.onchange = () => ctx.emit('choose',ctx.key)
      if (ctx.key === 3) emit = ctx.emit
      return {
        update(props) { updates.push([ctx.key,props.night]) },
        dispose() { disposed.push(ctx.key); assert.ok(ctx.signal.aborted) },
      }
    },
  }]]),{onEvent:event=>events.push(event)})
  ridge.dataset.name = 'DOM override'
  const app = hydrate(root,await openModel(islands.wasm),{ownModel:true,renderers})
  assert.ok(!poster.hidden)
  await wait()
  assert.deepEqual(mounts,[3,9])
  assert.ok(poster.hidden)
  const editor = ridge.querySelector('input')
  assert.equal(editor.value,'Ridge')
  editor.value='Draft'
  editor.focus()
  root.querySelector('[data-part=reverse]').click()
  app.resize()
  assert.equal(doc.activeElement,editor)
  assert.equal(root.querySelector('section'),coast)
  assert.equal(ridge.firstChild,poster)
  assert.equal(ridge.querySelector('input'),editor)
  assert.equal(editor.value,'Draft')
  root.querySelector('[data-part=mode]').click()
  await wait()
  assert.deepEqual(mounts,[3,9])
  assert.deepEqual(updates.sort(),[[3,true],[9,true]])
  editor.dispatchEvent(new window.Event('change'))
  assert.deepEqual(events.map(e=>[e.key,e.type,e.value]),[[3,'choose',3]])
  assert.equal(events[0].element,ridge)
  assert.equal(events[0].props.night,true)
  assert.ok(Object.isFrozen(events[0].props))
  assert.throws(()=>emit('choose','3'),/Invalid renderer/)
  assert.throws(()=>emit('forget',3),/Undeclared/)
  root.querySelector('[data-part=clear]').click()
  assert.deepEqual(disposed.sort(),[3,9])
  assert.equal(emit('choose',3),false)
  assert.ok(!poster.hidden)
  app.dispose()
  assert.equal(disposed.length,2)
})

function formPage(t) {
  const { window } = new JSDOM('<main>' + contact.html + '</main>', { url:'https://example.test/contact' })
  t.after(() => window.close())
  const doc = window.document, root = doc.querySelector('main'), form = root.querySelector('#contact')
  const text = name => root.querySelector('[data-part="' + name + '"]').textContent
  const change = (el,value) => {
    el.value = value
    el.dispatchEvent(new window.Event(el.localName === 'select' ? 'change' : 'input', {bubbles:true}))
  }
  const { email, message, topic, updates } = form.elements
  const sendButton = form.querySelector('[type=submit]')
  return { doc, window, root, form, text, change, email, message, topic, updates, sendButton }
}

test('native defaults provide semantic labels, topic slugs and a non-navigating form before startup', t => {
  const { root, form, email, message, topic, sendButton } = formPage(t)
  assert.equal(form.getAttribute('method'),'dialog')
  assert.ok(!form.hasAttribute('action') && sendButton.disabled)
  assert.equal(topic.value,'access')
  assert.equal(topic.options[1].textContent,'Bug & feedback')
  assert.equal(email.labels[0].textContent,'Reply email')
  assert.equal(email.autocomplete,'email')
  assert.equal(message.autocomplete,'off')
  assert.ok(message.required && message.rows === 5)
  assert.ok(!form.querySelector('[data-jot-waiting]').hidden)
  assert.equal(root.querySelector('[type=password]').getAttribute('value'),null)
  assert.ok(root.querySelector('[name=title]').readOnly)
  assert.ok(root.querySelector('[type=search]').disabled)
  assert.equal(root.querySelector('[name=kind]').value,'')
})

test('adopt every typed draft in a single revision without replaying input, change or submit', async t => {
  const { root, doc, form, text, email, message, topic, updates, sendButton, change } = formPage(t)
  const original = [...root.querySelectorAll('*')]
  topic.value = 'report'
  email.value = 'ada@example.test'
  updates.checked = true
  form.querySelectorAll('input[type=radio]')[1].checked = true
  message.value = 'Unsent draft'
  message.focus()
  message.setSelectionRange(2,6,'backward')
  const send = await openModel(contact.wasm)
  t.after(send.close)
  const calls = []
  const app = hydrate(root,m => { calls.push(m); return send(m) })
  assert.ok(original.every(el => root.contains(el)))
  assert.deepEqual(calls.map(m => m.op),['view','adopt'])
  assert.deepEqual(calls[1].fields.map(e => e.value),['report','ada@example.test','Unsent draft',true,8])
  assert.equal(app.value.revision,1)
  assert.equal(text('length'),'Characters 12')
  assert.equal(text('edits'),'Edits 0')
  assert.equal(text('attempts'),'Sent 0')
  assert.equal(doc.activeElement,message)
  assert.deepEqual([message.selectionStart,message.selectionEnd,message.selectionDirection],[2,6,'backward'])
  assert.ok(form.querySelector('[data-jot-waiting]').hidden && !sendButton.disabled)
  root.querySelector('[data-part=mode]').click()
  app.resize()
  change(message,'After attach')
  assert.equal(text('edits'),'Edits 1')
  sendButton.click()
  assert.equal(text('receipt'),'report After attach')
  assert.equal(text('attempts'),'Sent 1')
  form.querySelector('button[type=button]').click()
  assert.equal(message.value,'')
  assert.equal(topic.value,'access')
  assert.ok(!updates.checked && form.querySelector('input[type=radio]').checked)
  app.dispose()
})

test('a canceled press never submits or moves focus and blur validation cannot shift the clicked button', async t => {
  const { doc, root, window, email, message, change, sendButton, text } = formPage(t)
  const model = await openModel(contact.wasm)
  t.after(model.close)
  const calls = []
  const app = hydrate(root, m => { calls.push(m.op); return model(m) })
  const mouse = (name,button=0) => new window.MouseEvent(name, { button, detail:1, cancelable:true, bubbles:true })
  change(message,'Ready to send')
  change(email,'invalid')
  email.focus()
  assert.equal(sendButton.dispatchEvent(mouse('mousedown',2)),true)
  assert.equal(sendButton.dispatchEvent(mouse('mousedown')),false)
  doc.body.dispatchEvent(mouse('mouseup'))
  assert.equal(doc.activeElement,email)
  assert.equal(calls.includes('press'),false)
  sendButton.dispatchEvent(mouse('mousedown'))
  sendButton.dispatchEvent(mouse('click'))
  assert.equal(email.getAttribute('aria-invalid'),'true')
  assert.equal(doc.activeElement,email)
  assert.equal(text('attempts'),'Sent 0')
  change(email,'ada@example.test')
  sendButton.dispatchEvent(mouse('mousedown'))
  sendButton.dispatchEvent(mouse('click'))
  assert.equal(text('attempts'),'Sent 1')
  assert.equal(calls.filter(op=>op === 'press').length,2)
  assert.equal(calls.includes('submit'),false)
  app.dispose()
})

test('numeric defaults tolerate different decimal notation and keep the original label node', async t => {
  const { root, email } = formPage(t)
  const label = email.labels[0].firstChild
  const count = root.querySelector('input[name=count]')
  count.setAttribute('value','2.0')
  const app = hydrate(root,await openModel(contact.wasm),{ ownModel:true })
  assert.equal(app.value.revision,0)
  assert.equal(email.labels[0].firstChild,label)
  assert.equal(count.valueAsNumber,2)
  app.dispose()
})

test('invalid fields take focus, a rejected action retains the draft and a manual retry runs once', async t => {
  const { doc, root, form, text, message, email, change, sendButton } = formPage(t)
  const app = hydrate(root,await openModel(contact.wasm),{ ownModel:true })
  change(email,'bad')
  form.requestSubmit()
  assert.equal(doc.activeElement,email)
  const problem = doc.getElementById(email.getAttribute('aria-errormessage'))
  assert.match(problem.textContent,/email/i)
  change(email,'')
  change(message,'short')
  sendButton.click()
  assert.equal(doc.activeElement,message)
  assert.equal(message.getAttribute('aria-invalid'),'true')
  change(message,'        ')
  sendButton.click()
  assert.match(doc.getElementById(message.getAttribute('aria-errormessage')).textContent,/longer/)
  change(message,'Simulated rejection')
  form.requestSubmit()
  assert.equal(text('attempts'),'Sent 0')
  assert.equal(message.value,'Simulated rejection')
  assert.match(root.querySelector('.jot-error').textContent,/edit the draft/)
  app.resize()
  change(message,'Corrections')
  form.requestSubmit()
  assert.equal(text('attempts'),'Sent 1')
  assert.equal(text('receipt'),'access Corrections')
  app.dispose()
})

test('validation reveals the closed FAQ, empty selection stays null and a native submit emits one typed effect', async t => {
  const { root, doc, change } = formPage(t)
  const effects = []
  const app = hydrate(root,await openModel(contact.wasm),{ ownModel:true, onEffect:e=>effects.push(e) })
  const more = root.querySelector('#more')
  const {kind, count, date, code} = more.elements
  assert.ok(!more.closest('details').open)
  more.requestSubmit()
  assert.ok(more.closest('details').open)
  assert.equal(doc.activeElement,kind)
  change(kind,'Second')
  change(count,'3')
  more.requestSubmit()
  assert.equal(doc.activeElement,count)
  assert.equal(effects.length,0)
  change(count,'6')
  change(date,'2026-03-21')
  change(code,'example')
  more.requestSubmit()
  assert.deepEqual(effects,[{action:'form.submit',args:[{
    title:'Read only',site:'',phone:'',code:'example',date:'2026-03-21',count:6,kind:'Second'
  }]}])
  app.dispose()
})

test('failed validation of either markup or draft batch never binds half a form', async t => {
  const { root, message, doc, sendButton } = formPage(t)
  const send = await openModel(contact.wasm)
  t.after(send.close)
  const snapshot=send({op:'view'})
  const attempt = fields => send({op:'adopt',revision:0,fields})
  const entry={field:2,value:'Keep this'}
  for (const invalid of [entry, {field:999,value:1}, {field:4,value:'8'}, {field:5,value:'not writable'}]) {
    assert.equal(attempt([entry,invalid]).ok,false)
    assert.deepEqual(send({op:'view'}),snapshot)
  }
  message.value='Keep this'
  message.focus()
  root.querySelector('#more select option:last-child').value='stale'
  const before=root.innerHTML
  let calls=0
  assert.throws(()=>hydrate(root,m=>{ calls++;return send(m) }),/hydration mismatch/)
  assert.equal(calls,1)
  assert.equal(root.innerHTML,before)
  assert.equal(message.value,'Keep this')
  assert.equal(doc.activeElement,message)
  assert.ok(sendButton.disabled)
  assert.equal(attempt([entry]).ok,true)
  assert.equal(attempt([entry]).error.code,'stale-event')
  assert.equal(send({op:'adopt',revision:1,fields:[entry]}).error.code,'invalid-adoption')
})

test('an unavailable model leaves the original screen and links in place', t => {
  const { root, puzzle } = page(t)
  const fallback = root.innerHTML
  assert.throws(() => hydrate(root, () => { throw new Error('offline') }))
  assert.equal(root.innerHTML, fallback)
  assert.ok(puzzle.isConnected)
  assert.equal(puzzle.href, 'https://example.test/puzzle')
})
