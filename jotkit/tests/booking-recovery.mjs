import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { mount } from '../host/dom.mjs'

function stand(t, opts = {}) {
  const {window} = new JSDOM('<main></main>', {url:'https://events.test/'})
  const root = window.document.querySelector('main')
  const store = window.localStorage
  let full = false, attempts = 0, changes = 0
  const write = window.Storage.prototype.setItem
  window.Storage.prototype.setItem = function (...args) {
    attempts++
    if (full) throw new window.DOMException('No space', 'QuotaExceededError')
    return write.apply(this,args)
  }
  function send(m) {
    if (m.op === 'save') return {ok:true,saved:{changes}}
    if (m.op === 'bad') return {ok:false,error:{code:'duplicate-key',detail:'private key 12'}}
    if (m.op === 'edit') changes++
    return {ok:true,revision:changes,view:{children:[]}}
  }
  const app = mount(root,send,{storage:'local',storageKey:'events',...opts})
  t.after(()=>{app.dispose();window.close()})
  const edit = () => app.request({op:'edit'})
  const retry = () => root.querySelector('.jot-storage-notice button')
  edit()
  full = true
  edit()
  return {root,store,edit,app,retry,free:()=>{full=false}, attempts:()=>attempts}
}

test('quota retry saves the latest edits once and resumes saving', t => {
  const s = stand(t)
  assert.equal(s.store.getItem('events'),'{"changes":1}')
  assert.match(s.root.textContent,/storage is full/)
  assert.equal(s.retry()?.textContent,'Retry save')
  const expired = s.retry()
  expired.click()
  assert.equal(s.root.querySelectorAll('.jot-storage-notice').length,1)
  s.free()
  s.edit()
  expired.click()
  assert.equal(s.attempts(),3)
  s.retry().click()
  assert.equal(s.store.getItem('events'),'{"changes":3}')
  assert.equal(s.retry(),null)
  s.edit()
  assert.equal(s.store.getItem('events'),'{"changes":4}')
})

test('quota retry never overwrites a newer copy or saves after disposal', t => {
  const s = stand(t)
  s.free()
  s.store.setItem('events','newer')
  s.retry().click()
  assert.match(s.root.textContent,/Another tab/)
  assert.equal(s.retry(),null)
  s.edit()
  assert.equal(s.store.getItem('events'),'newer')
  let retry
  const other = stand(t,{onStorageError:(_,info)=>{retry=info.retry}})
  assert.equal(typeof retry,'function')
  other.free()
  other.app.dispose()
  assert.equal(retry(),false)
  assert.equal(other.attempts(),2)
})

test('a rejected duplicate key gets a user-facing explanation, retaining the machine error and callback', t => {
  const s = stand(t)
  assert.equal(s.app.request({op:'bad'}).error.code,'duplicate-key')
  assert.match(s.root.querySelector('[role=alert]').textContent,/same ID/)
  assert.doesNotMatch(s.root.textContent,/private key/)
  const custom = stand(t,{describeError:e=>e.code==='duplicate-key'?'Duplicate attendee.':null})
  custom.app.request({op:'bad'})
  assert.equal(custom.root.querySelector('[role=alert]').textContent,'Duplicate attendee.')
})

test('disposing a host removes only its own external quota notice', t => {
  const {window} = new JSDOM('<aside></aside>')
  t.after(()=>window.close())
  const storageNotice = window.document.querySelector('aside')
  const old = stand(t,{storageNotice})
  assert.ok(storageNotice.querySelector('button'))
  old.app.dispose()
  assert.equal(storageNotice.textContent,'')
  const first = stand(t,{storageNotice})
  const second = stand(t,{storageNotice})
  first.app.dispose()
  assert.ok(storageNotice.querySelector('button'))
  second.app.dispose()
  assert.equal(storageNotice.textContent,'')
})
