import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { mount } from '../host/dom.mjs'

function preview(t, nodes) {
  const {window} = new JSDOM('<main></main>')
  const root = window.document.querySelector('main')
  let revision=0
  const app = mount(root, () => ({ok:true,revision:revision++,view:{jotl:'0.6',children:nodes}}))
  t.after(()=>{app.dispose();window.close()})
  return {root, update(...next) {
    nodes=next
    app.request({op:'view'})
  }}
}

const placeholder = {tag:'flex',aria:{hidden:true},data:{skeleton:'media',ratio:1.5}}

test('loading geometry is inert, leaves a single polite status and clears on reuse', t=>{
  const {root,update}=preview(t,[{tag:'flex',data:{skeleton:'group'},children:[
    {tag:'text',aria:{live:'polite'},content:['Loading…']},
    {tag:'flex',aria:{busy:true,hidden:true},children:[placeholder]},
  ]}])
  const busy = root.querySelector('[aria-busy=true]')
  assert.equal(busy.getAttribute('aria-hidden'),'true')
  assert.equal(root.querySelectorAll('[aria-live=polite]').length,1)
  assert.equal(root.querySelector('[data-jot-skeleton=media]').style.aspectRatio,'1.5')
  assert(!busy.querySelector('button,a,input,img,[tabindex]'))
  assert(root.querySelector('[data-jot-skeleton=group]'))
  update(placeholder)
  const old=root.querySelector('[data-jot-skeleton=media]')
  update({tag:'flex',data:{skeleton:'media'},children:[{tag:'text',content:['Ready']}]})
  assert.equal(root.querySelector('[data-jot=flex]'),old)
  assert.equal(old.style.aspectRatio,'')
  assert(!root.querySelector('[data-jot-skeleton]'))
  assert.equal(root.textContent,'Ready')
})

test('does not turn arbitrary data, a real control or a host part into decorative shapes', t=>{
  const {root}=preview(t,[
    {tag:'flex',data:{skeleton:'square'}},
    {...placeholder,attrs:{part:'editor'}},
    {...placeholder,data:{skeleton:'url(secret)'}},
    {...placeholder,on:{press:{action:'start',event:0}}},
    {...placeholder,children:[{tag:'button',content:['Submit']}]},
  ])
  assert(!root.querySelector('[data-jot-skeleton]'))
  assert.equal(root.querySelector('button').textContent,'Submit')
})
