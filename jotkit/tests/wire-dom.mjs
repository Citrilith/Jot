import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { mountGroup } from '../host/dom.mjs'

// Mimic a session group with a local form and an observed availability count.
// Validation of a hidden persisted field is reported only on submit, while
// errors attached to visible fields stay in the model's subsequent views.
function booking(t, showNotice = false) {
  const {window} = new JSDOM('<main></main>', {url:'https://events.test/'})
  const root = window.document.querySelector('main')
  let revision = 0, generation = 1, seats = 5, value = 'Jo', issue
  const app = mountGroup({booking:root}, message => {
    const local = message.op === 'screen' ? message.message : message
    const feedback = {}
    if (local.op === 'submit') {
      issue = {code:'custom', detail:'Enter a full name.'}
      feedback.ok = false
      feedback.focus = 0
      feedback.error = {code:'validation', detail:[
        {field:0, name:'guest', error:issue},
        {field:null, name:'Email', error:{code:'custom', detail:'Check your address.'}},
      ]}
    } else if (local.op === 'edit') {
      issue = undefined
      value = local.value
    } else if (local.op === 'session') {
      generation++
      issue = undefined
      value = ''
    } else if (local.op === 'uncertain') {
      feedback.actionError = {code:'write-uncertain', detail:'Check your tickets before retrying.'}
    } else if (['observe', 'patch', 'update'].includes(local.op)) {
      seats = (local.value ?? local.set).seats
    }
    revision++
    const session = {active:true, generation}
    const view = {jotl:'0.6', children:[
      {tag:'text', content:[seats+' seats left']},
      {tag:'form', form:0, attrs:{key:3}, children:[
        ...(showNotice && seats < 5 ? [{tag:'text', content:['Availability changed']}] : []),
        {tag:'field', field:0, attrs:{name:'guest', label:'Name', value}, error:issue},
      ]},
    ]}
    return {ok:true, revision, session, reads:[], writes:[],
      screens:{booking:{ok:true, revision, session, view, ...feedback}}}
  })
  t.after(()=>{ app.dispose(); window.close() })
  return {app, root, window, input:root.querySelector('input'), alert:root.querySelector('[role=alert]')}
}

const watch = {id:'1', generation:1, scope:'login-1', layout:'board'}
const changes = [
  {op:'observe', request:'1', generation:1, scope:'login-1', layout:'board', cursor:1, value:{seats:4}},
  {op:'update', watch, cursor:2, value:{seats:3}},
  {op:'patch', watch, base:2, cursor:3, set:{seats:2}},
]

test('inserting and removing a live notice before an editor keeps its focus and selection',t=>{
  const {app,root,window,input} = booking(t,true)
  input.focus()
  input.setSelectionRange(0,2)
  for (const seats of [2,5]) {
    app.request({op:'update',watch,cursor:seats,value:{seats}})
    assert.equal(root.querySelector('input'),input)
    assert.equal(window.document.activeElement,input)
    assert.deepEqual([input.selectionStart,input.selectionEnd],[0,2])
  }
  input.value='Jane'
  input.dispatchEvent(new window.Event('input'))
  app.request(changes[1])
  assert.equal(root.querySelector('input').value,'Jane')
})

for (const change of changes) test(change.op+' preserves the current form feedback, draft and selection until an edit',t=>{
  const {app, root, window, input, alert} = booking(t)
  input.form.requestSubmit()
  assert.equal(alert.textContent,'Email — Check your address.')
  assert.equal(window.document.activeElement,input)
  input.setSelectionRange(0,1)
  app.request(change)
  assert.equal(root.querySelector('p').textContent,(change.value ?? change.set).seats+' seats left')
  assert.equal(alert.textContent,'Email — Check your address.')
  assert.equal(root.querySelector('.jot-issue').textContent,'Enter a full name.')
  assert.equal(input.getAttribute('aria-invalid'),'true')
  assert.equal(window.document.activeElement,input)
  assert.deepEqual([input.value,input.selectionStart,input.selectionEnd],['Jo',0,1])
  input.value = 'Jo Smith'
  input.dispatchEvent(new window.Event('input'))
  assert.equal(input.value,'Jo Smith')
  assert.equal(alert.textContent,'')
  assert.equal(input.hasAttribute('aria-invalid'),false)
})

test('a live read preserves uncertain write feedback only for the same owner',t=>{
  const {app, root, input, alert} = booking(t)
  app.request({op:'uncertain',request:'2'})
  assert.equal(alert.textContent,'Check your tickets before retrying.')
  app.request(changes[0])
  assert.equal(alert.textContent,'Check your tickets before retrying.')
  app.changeSession(true)
  assert.equal(alert.textContent,'')
  assert.equal(input.isConnected,false)
  assert.equal(root.querySelector('input').value,'')
})

test('a verified receipt clears exactly its own uncertain warning, never a later error',t=>{
  const {app,alert,input} = booking(t)
  app.request({op:'uncertain',request:'a'})
  app.request(changes[0])
  assert.equal(app.acknowledgeWrite('booking','wrong'),false)
  assert.equal(app.acknowledgeWrite('other','a'),false)
  assert.notEqual(alert.textContent,'')
  assert.equal(app.acknowledgeWrite('booking','a'),true)
  assert.equal(alert.textContent,'')
  assert.equal(app.acknowledgeWrite('booking','a'),false)
  app.request({op:'uncertain',request:'b'})
  input.form.requestSubmit()
  assert.equal(app.acknowledgeWrite('booking','b'),false)
  assert.equal(alert.textContent,'Email — Check your address.')
  app.request({op:'uncertain',request:'c'})
  app.changeSession(true)
  assert.equal(app.acknowledgeWrite('booking','c'),false)
})

test('a status update preserves the matching receipt warning and form feedback',t=>{
  const {app,alert,input,window}=booking(t)
  const publish=()=>app.request({op:'screen',screen:'booking',message:{
    op:'wireStatus',revision:app.value.screens.booking.revision,generation:1,resource:'live.board',
    values:{status:'offline',error:'Checking the connection',changes:[]},
  }})
  app.request({op:'uncertain',request:'local'})
  publish()
  assert.equal(alert.textContent,'Check your tickets before retrying.')
  assert.equal(app.acknowledgeWrite('booking','local'),true)
  input.form.requestSubmit()
  input.setSelectionRange(0,1)
  publish()
  assert.equal(alert.textContent,'Email — Check your address.')
  assert.equal(window.document.activeElement,input)
  assert.deepEqual([input.value,input.selectionStart,input.selectionEnd],['Jo',0,1])
})
