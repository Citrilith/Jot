import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { mount, hydrate } from '../host/dom.mjs'

function dom() {
  const {window} = new JSDOM('<main></main>', {url:'https://events.test/'})
  return {window, root:window.document.querySelector('main')}
}

const cell = value => ({tag:'item', content:[value]})
const tableFrame = (rows, showHeaders = true) => ({
  ok:true, revision:0,
  view:{jotl:'0.6',children:[
    {tag:'list',variant:'number',children:[cell('Pick a plan')]},
    {tag:'table',aria:{label:'Plan comparison'},children:[
      ...(showHeaders ? [{tag:'headers',children:[cell('Plan'),cell('Seats')]}] : []),
      ...rows.map(([key,plan,seats])=>({tag:'entry',attrs:{key},children:[cell(plan),cell(seats)]}))
    ]}
  ]}
})

const comparisonHTML = '<div class="jot-screen" data-jot-hydrate="1">'+
  '<ol data-jot="list" data-variant="number"><li data-jot="item">Pick a plan</li></ol>'+
  '<table data-jot="table" aria-label="Plan comparison">'+
  '<thead data-jot="headers"><tr><th data-jot="item" scope="col">Plan</th><th data-jot="item" scope="col">Seats</th></tr></thead>'+
  '<tbody><tr data-jot="entry" data-jot-key="7"><td data-jot="item">Team</td><td data-jot="item">20</td></tr></tbody>'+
  '</table></div><div class="jot-error" role="alert"></div>'

for (const render of [mount,hydrate]) test(render.name+' retains numbered steps, table semantics and keyed cells across updates',t=>{
  const {root,window} = dom()
  t.after(()=>window.close())
  if (render===hydrate) root.innerHTML = comparisonHTML
  const existing = [...root.querySelectorAll('*')]
  let frame = tableFrame([[7,'Team','20']])
  const app = render(root,()=>frame)
  t.after(()=>app.dispose())
  assert.ok(existing.every(el=>root.contains(el)))
  assert.equal(root.querySelector('ol > li')?.textContent,'Pick a plan')
  const table = root.querySelector('table')
  assert.equal(table?.getAttribute('aria-label'),'Plan comparison')
  assert.deepEqual([...table.querySelectorAll('thead > tr > th[scope=col]')].map(el=>el.textContent),['Plan','Seats'])
  const body = table.tBodies[0], team = body.rows[0], seats = team.cells[1]
  assert.equal(seats.localName,'td')
  frame = tableFrame([[4,'<Starter>','3'],[7,'Team','19']])
  app.request({op:'view'})
  assert.equal(body.rows[0].cells[0].textContent,'<Starter>')
  assert.equal(body.rows[1],team)
  assert.equal(team.cells[1],seats)
  assert.equal(seats.textContent,'19')
  frame = tableFrame([[7,'Team','18']],false)
  app.request({op:'view'})
  assert.equal(table.tHead,null)
  assert.equal(body.rows[0],team)
  frame = tableFrame([])
  app.request({op:'view'})
  assert.equal(table.tHead.rows.length,1)
  assert.equal(table.tBodies[0],body)
  assert.equal(table.tBodies.length,1)
  assert.equal(body.rows.length,0)
  frame = {ok:true,revision:1,view:{jotl:'0.6',children:[{tag:'list',children:[cell('Any order')]}]}}
  app.request({op:'view'})
  assert.equal(root.querySelector('ul > li')?.textContent,'Any order')
})

test('table hydration rejects incorrect groups, cell types and header scope before claiming the screen',t=>{
  const {root,window} = dom()
  t.after(()=>window.close())
  for (const broken of [
    comparisonHTML.replace('scope="col"','scope="row"'),
    comparisonHTML.replace('<td data-jot="item">Team</td>','<th data-jot="item">Team</th>'),
    comparisonHTML.replace('</thead>','<tr></tr></thead>'),
    comparisonHTML.replace('</tbody>','</tbody><tbody></tbody>')
  ]) {
    root.innerHTML = broken
    const before = root.innerHTML
    assert.throws(()=>hydrate(root,()=>tableFrame([[7,'Team','20']])), /hydration mismatch/)
    assert.equal(root.innerHTML,before)
  }
  // The wrapper tags are absent from paths in the compiler's source map.
  root.innerHTML = comparisonHTML.replace('>20</td>', '>21</td>')
  assert.throws(()=>hydrate(root,()=>tableFrame([[7,'Team','20']])), {
    code:'hydration-mismatch', path:'screen/1/1/1/0',
  })
})
