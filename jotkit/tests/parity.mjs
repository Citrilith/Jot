import { strict as assert } from 'node:assert'
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { openModel } from '../host/wasm.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const cli = join(root, '../packages/compiler/dist/jotl.mjs')
const build = name => join(root, 'build', name)
const prepared = new Set()
async function model(name) {
  const dir = build(name)
  if (!prepared.has(name)) {
    execFileSync(process.execPath, [cli, 'build', join(root, 'examples', name + '.jot'),
      '--target', 'all', '--out-dir', dir, ...(process.env.CARGO_NET_OFFLINE === 'true' ? ['--offline'] : [])], { stdio: 'inherit' })
    prepared.add(name)
  }
  const wasm = await openModel(readFileSync(join(dir, 'screen.wasm')))
  const messages = [], responses = []
  let revision = 0
  function send(message) {
    const out = wasm(message)
    messages.push(JSON.stringify(message))
    responses.push(out)
    revision = out.revision
    return out
  }
  function compare() {
    const native = spawnSync(join(dir, process.platform === 'win32' ? 'native.exe' : 'native'), [], {
      input: messages.join('\n') + '\n', encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
    })
    assert.equal(native.status, 0, native.stderr)
    const lines = native.stdout.trim().split('\n')
    assert.equal(lines.length, messages.length)
    for (const [index, line] of lines.entries()) assert.deepEqual(JSON.parse(line), responses[index], `${name} request ${index}`)
  }
  return {
    send, compare, view: () => send({ op: 'view' }).view.children,
    press: event => send({ op: 'press', revision, event }),
    edit: (field, value) => send({ op: 'edit', revision, field, value }),
    blur: field => send({ op: 'blur', revision, field }),
    submit: form => send({ op: 'submit', revision, form }),
    save: () => send({ op: 'save' }).saved,
    restore: saved => send({ op: 'restore', saved }),
  }
}

test('one Jot file produces equivalent native and Wasm counter transitions', async () => {
  const app = await model('counter')
  assert.equal(app.view()[0].content[0], '0')
  assert.equal(app.press(2).error.code, 'disabled')
  assert.equal(app.press(1).view.children[1].content.join(''), 'Double is 4')
  assert.equal(app.send({ op: 'press', revision: 0, event: 0 }).error.code, 'stale-event')
  assert.equal(app.press(0).view.children[0].content[0], '1')
  assert.equal(app.press(2).view.children[0].content[0], '0')
  app.compare()
})

test('a forwarded style follows the featured route across reorder, restore and undo', async () => {
  const app = await model('trails')
  const rows = () => app.view()[2].children.filter(n => n.tag === 'card')
  const verify = order => {
    const cards = rows()
    assert.deepEqual(cards.map(c => c.attrs.key), order)
    for (const [i, card] of cards.entries()) {
      const distance = card.children.flatMap(n => n.children || []).find(n => n.attrs?.part === 'distance')
      assert.equal(distance.attrs.color,i === 0 ? 'accent' : 'muted')
      assert.equal(distance.attrs.fontWeight,i === 0 ? 'bold' : undefined)
      assert.equal(card.attrs.borderColor,i === 0 ? 'accent' : undefined)
      assert.deepEqual(distance.responsive?.fontSize,i === 0 ? [{ min:640,value:'xxl' }] : undefined)
      assert.equal(distance.attrs.class,undefined)
    }
  }
  verify([1,2,3])
  const snapshot = app.save()
  assert.equal(app.press(0).ok,true)
  verify([2,1,3])
  const next = app.save()
  assert.equal(app.restore(snapshot).ok,true)
  verify([1,2,3])
  assert.equal(app.restore(next).ok,true)
  verify([2,1,3])
  const toast = app.view().at(-1)
  assert.equal(toast.parts.notice.attrs.borderColor,'success')
  assert.equal(app.press(toast.children.at(-1).on.press.event).ok,true)
  verify([1,2,3])
  assert.equal(app.press(1).ok,true)
  assert.equal(app.press(app.view().at(-1).on.dismiss.event).ok,true)
  verify([3,1,2])
  assert.equal(app.view().at(-1).tag,'flex')
  app.compare()
})

test('one store publishes a valid change to every component and respects owner lifetimes', async () => {
  const app = await model('studio')
  const title = out => out.view.children[0].content.join('')
  const section = out => out.view.children[2].children
  const before = app.save()
  assert.deepEqual(before.model, { draft: '' })
  assert.equal(app.press(0).error.code, 'disabled')
  assert.equal(section(app.press(1))[0].attrs.value, 'Northstar')
  const draft = app.edit(0, 'X')
  const fail = app.submit(0)
  assert.equal(fail.error.detail, 'Enter at least two characters.')
  assert.equal(fail.revision, draft.revision)
  assert.equal(app.view()[2].children[0].attrs.value, 'X')
  assert.equal(app.view()[0].content[0], 'Northstar')
  const edit = app.edit(0, '  Ocean  ')
  const home = app.press(3)
  assert.equal(home.revision, edit.revision + 1)
  assert.equal(title(home), 'Ocean')
  assert.equal(section(home)[0].content.join(''), 'Welcome to Ocean')
  const settings = app.press(2)
  assert.equal(section(settings)[1].content.join(''), 'Banner · OCEAN')
  assert.equal(section(settings)[2].content.join(''), 'Saved changes · 1')
  const fresh = await model('studio')
  assert.equal(fresh.view()[0].content[0], 'Northstar')
  fresh.compare()

  // Snapshot restore keeps live stores. A remount drops the old screen store and
  // the original form. A full reset replaces the application owner too.
  const restored = app.restore(before)
  assert.equal(title(restored), 'Ocean')
  assert.equal(section(restored)[0].content[0], 'Workspace settings')
  const forged = { ...before, model: { ...before.model, store_workspace: { title: 'Tampered' } } }
  assert.equal(app.restore(forged).error.code, 'invalid-save')
  const remounted = app.send({ op: 'remount' })
  assert.equal(section(remounted)[0].content.join(''), 'Welcome to Ocean')
  assert.equal(app.send({ op: 'press', revision: settings.revision, event: 1 }).error.code, 'stale-event')
  assert.equal(title(app.send({ op: 'reset' })), 'Northstar')
  app.compare()
})

test('the basket imports pure helpers, uses immutable record arguments and restores quantities', async () => {
  const app = await model('basket')
  const total = () => app.view().at(-1).content.join('')
  assert.equal(total(), 'Total $8.60')
  assert.equal(app.view()[2].children[0].content.join(''), 'Apple · $1.05 each')
  assert.deepEqual(app.view().slice(1, 4).map(row => row.attrs.key), [1, 2, 3])
  const step = app.view()[2].children[1].children[0]
  assert.equal(step.aria.label, 'Remove Apple')
  assert.equal(step.attrs.id, 'step')
  assert.equal(step._scope, undefined)
  assert.equal(app.view()[2].children[1].children[2].attrs.id, 'step')
  assert.deepEqual(step.on.press.args, [{ id: 2, title: 'Apple', cents: 105, count: 2 }, -1])
  assert.equal(step.on.press.action, 'change')
  assert.equal(app.press(4).error.code, 'disabled')
  app.press(5)
  assert.equal(total(), 'Total $16.60')
  const saved = app.save()
  assert.deepEqual(Object.keys(saved.model), ['products'])
  app.press(2)
  assert.equal(total(), 'Total $15.55')
  app.restore(saved)
  assert.equal(total(), 'Total $16.60')
  for (let i = 1; i < 9; i++) app.press(5)
  assert.equal(app.press(5).error.code, 'disabled')
  assert.equal(total(), 'Total $80.60')
  app.compare()
})

test('typed editing, grapheme counts, implicit success and explicit failure', async () => {
  const app = await model('profile')
  assert.equal(app.edit(0, '👩‍💻').ok, true)
  const rejected = app.press(0)
  assert.equal(rejected.error.detail, 'Enter at least two characters.')
  assert.equal(app.view()[0].content.join(''), 'Hello, Jacob')
  assert.equal(app.view()[1].attrs.value, '👩‍💻')
  const name = 'A🌊\t\n</script> "hi"'
  app.edit(0, name)
  assert.equal(app.press(0).view.children[0].content.join(''), 'Hello, ' + name)
  assert.equal(app.edit(0, false).error.code, 'type-mismatch')
  app.compare()
})

test('map, filter, reduce, tuple reads, row keys and dynamic action arguments', async () => {
  const app = await model('players')
  const original = app.save().model.players
  assert.deepEqual(original.map(({score,active})=>[score,active]),[[6,true],[4,true],[8,false]])
  assert.equal(app.view()[1].content.join(''), '2 active · 10 points')
  assert.deepEqual(app.view().slice(2).map(n => n.attrs.key), [0, 1, 2])
  assert.deepEqual(app.save().model.players,original)
  assert.equal(app.press(2).view.children[1].content.join(''), '3 active · 18 points')
  assert.equal(app.press(0).view.children[1].content.join(''), '2 active · 12 points')
  assert.equal(app.view()[2].aria.pressed, false)
  app.compare()
})

test('an offline restart keeps the board and undo stack, with deterministic replay on both targets', async () => {
  const app = await model('pairs')
  const count = nodes => nodes[1].content.join('').trim().slice(-1)
  const tiles = nodes => nodes[2].children
  assert.equal(count(app.view()), '6')
  assert.equal(tiles(app.press(0).view.children)[0].aria.pressed, true)
  const result = app.press(6).view.children
  assert.equal(count(result), '5')
  assert.equal(tiles(result)[0].attrs.disabled, true)
  assert.equal(tiles(result)[6].content[0], '·')
  assert.equal(app.press(6).error.code, 'disabled')
  const saved = app.save()
  app.compare()
  const fresh = await model('pairs')
  assert.equal(count(fresh.restore(saved).view.children), '5')
  const undone = fresh.press(12).view.children
  assert.equal(count(undone), '6')
  assert.equal(tiles(undone)[0].content[0], '6')
  assert.equal(tiles(undone)[6].content[0], '4')
  for (const event of [0,6,1,3,2,11,4,8,5,7,9,10]) assert.equal(fresh.press(event).ok, true)
  assert.equal(count(fresh.view()), '0')
  assert.equal(fresh.view()[3].content[0], 'Board cleared.')
  assert.equal(count(fresh.press(13).view.children), '6')
  let random = 9321
  for (let n = 0; n < 1024; n++) {
    random = (Math.imul(random, 1664525) + 1013904223) >>> 0
    const response = fresh.press(random % 14)
    if (!response.ok) { assert.equal(response.error.code, 'disabled'); continue }
    const rows = response.view.children
    assert.equal(tiles(rows).filter(n => !n.attrs.disabled).length, Number(count(rows)) * 2)
  }
  fresh.compare()
})

test('K-07 · restart after a second pair, undo it, then restart and undo the first pair', async () => {
  const start = await model('pairs')
  const initial = start.save()
  for (const event of [0,6]) assert.equal(start.press(event).ok, true)
  const one = start.save()
  for (const event of [1,3]) assert.equal(start.press(event).ok, true)
  const two = start.save()
  assert.deepEqual(two.model.moves, [{ a:0, b:6 }, { a:1, b:3 }])
  start.compare()

  // Each part uses its own Wasm instance and native child process. Only the
  // public save crosses the restart, including when it was produced by Undo.
  let saved = two
  for (const [after, remaining] of [[one, '5'], [initial, '6']]) {
    const next = await model('pairs')
    assert.equal(next.restore(JSON.parse(JSON.stringify(saved))).ok, true)
    assert.deepEqual(next.save(), saved)
    const undone = next.press(12)
    assert.equal(undone.ok, true)
    assert.equal(undone.view.children[1].content.join('').trim().slice(-1), remaining)
    const actual = next.save()
    assert.deepEqual(actual, after)
    saved = actual
    next.compare()
  }
})

test('a two-step form keeps a draft, rejects invalid edits and passes one typed snapshot', async () => {
  const app = await model('registration')
  const fields = () => app.view()[1].children.filter(c => c.tag === 'field')
  assert.equal(app.press(0).focus, 0)
  assert.equal(fields()[0].error.code, 'required')
  app.edit(0, 'A@B.C')
  assert.equal(fields()[0].error, undefined)
  assert.equal(app.press(0).ok, true)
  assert.deepEqual(fields()[1].attrs.options, [{ value: 1, label: 'North' }, { value: 2, label: 'South' }])
  app.edit(0, 'Ada May')
  assert.equal(fields()[0].error, undefined)
  app.blur(0)
  assert.equal(fields()[0].error.detail, 'Use a name without spaces.')
  // A later step's unfinished draft must not block returning to that step.
  app.press(1)
  assert.equal(fields()[0].attrs.value, 'A@B.C')
  assert.equal(app.submit(0).ok, true)
  assert.equal(fields()[0].attrs.value, 'Ada May')
  assert.equal(app.press(0).focus, 0)
  app.edit(0, 'reserved')
  assert.equal(fields()[0].error, undefined)
  app.edit(1, 2)
  app.edit(2, true)
  const failed = app.submit(0)
  assert.equal(failed.error.detail, 'That name is taken.')
  assert.equal(fields()[0].attrs.value, 'reserved')
  assert.equal(JSON.stringify(app.save()).includes('A@B.C'), false)
  // The first step uses persist. The second keeps edits in bindings until it returns.
  app.press(1)
  assert.equal(fields()[0].attrs.value, 'A@B.C')
  app.press(0)
  assert.deepEqual(fields().map(n => n.attrs.value), ['reserved', 2, true])
  app.edit(0, 'Ada')
  const done = app.press(0)
  assert.deepEqual(done.view.children.slice(0, 4).map(n => n.content.join('')),
    ['Welcome, Ada', 'Your email is a@b.c', 'Updates enabled', 'South region'])
  app.press(0)
  assert.equal(fields()[0].attrs.value, '')
  app.compare()
})

test('an empty guest list, an absent group and reordered edited rows differ on both targets', async () => {
  const app = await model('guests')
  const report = () => app.press(0).view.children[2].content.join('')
  app.edit(0, 'Ava')
  app.press(1)
  assert.equal(report(), 'Ben, Ava')
  app.press(4)
  assert.equal(report(), 'Guest list absent')
  app.press(4)
  app.press(2)
  assert.equal(report(), 'Empty guest list')
  app.press(4)
  assert.equal(report(), 'Guest list absent')
  app.press(4)
  app.press(3)
  assert.equal(report(), 'Guest list absent')
  app.press(3)
  assert.equal(report(), 'Empty guest list')
  app.compare()
})

test('patterns, event payloads, typed radio options, numeric validation and bound reset', async () => {
  const app = await model('preferences')
  const fields = () => app.view()[1].children.filter(c => c.tag === 'field')
  assert.equal(app.edit(0, 'A').ok, true)
  assert.equal(fields()[0].error.code, 'pattern')
  app.edit(0, 'AB')
  assert.equal(fields()[0].error, undefined)
  assert.equal(app.save().model.count, 2)
  app.edit(1, 'Large')
  assert.equal(app.edit(2, '10').error.code, 'type-mismatch')
  app.edit(2, 10)
  app.edit(3, 9)
  app.blur(3)
  assert.equal(fields()[3].error, undefined)
  assert.equal(app.press(0).focus, 3)
  assert.equal(fields()[3].error.code, 'max')
  app.edit(3, 4)
  assert.equal(app.press(0).view.children[2].content[0], 'AB / Large / 10 / 4')
  assert.equal(app.press(1).ok, true)
  assert.deepEqual(fields().map(n => n.attrs.value), ['', 'Medium', 7, 2])
  app.compare()
})

// Drive the public controls by their rendered action and typed arguments.
// Filtering a lane may reorder its event handles at every revision.
function inspect(app) {
  const walk = node => [node, ...(node.children || node.content || [])
    .filter(item => typeof item === 'object').flatMap(walk)]
  const nodes = () => app.view().flatMap(walk)
  function button(name, match = () => true) {
    const node = nodes().find(n => n.on?.press?.action === name && match(...(n.on.press.args || [])))
    assert.ok(node, 'Missing @' + name)
    return node
  }
  function press(name, match) {
    const reply = app.press(button(name, match).on.press.event)
    assert.equal(reply.ok, true, JSON.stringify(reply.error))
  }
  function meter(name, value, max) {
    const bar = nodes().find(n => n.tag === 'progress' && n.aria?.label === name)
    assert.deepEqual([bar?.attrs?.value, bar?.attrs?.max], [value, max], name)
  }
  return { button, press, meter, nodes }
}

test('market totals, delivery and limits follow immutable product updates', async () => {
  const app = await model('market')
  const { button, press, meter } = inspect(app)
  const product = (id, delta) => (key, amount) => key === id && amount === delta
  const subtotal = (total, price) => {
    meter('Free delivery', Math.min(total, 2000), 2000)
    const lines = app.view().find(n => n.attrs?.part === 'receipt').children
    assert.equal(lines.at(-1).content.at(-1).content[0], price)
  }
  subtotal(850, '$11.50')
  const honey = product(3, 1)
  const lessHoney = product(3, -1)
  assert.equal(app.press(button('adjust', lessHoney).on.press.event).error.code, 'disabled')
  press('adjust', honey)
  subtotal(1650, '$19.50')
  press('adjust', honey)
  subtotal(2450, '$24.50')
  press('adjust', lessHoney)
  press('adjust', lessHoney)
  press('adjust', product(1, -1))
  press('adjust', product(2, -1))
  subtotal(0, '$0.00')
  app.compare()
})

test('the launch board synchronizes filters, validated edits, history, undo and restoration', async () => {
  const app = await model('launch')
  const { press, meter, nodes } = inspect(app)
  const release = (value, max) => meter('Launch progress', value, max)
  const page = name => press('show', target => target === name)
  const cards = () => nodes().filter(n => n.attrs?.part === 'task').length
  const tasks = () => app.save().model.tasks
  const first = task => task.id === 1
  const original = tasks()
  release(9, 20)
  assert.equal(cards(), 8)
  press('toggle', first)
  release(12, 20)
  page('Team')
  meter('Maya', 8, 9)
  press('filter', name => name === 'Maya')
  assert.equal(cards(), 3)
  press('priorities')
  assert.equal(cards(), 1)
  app.edit(0, 'NO MATCH')
  assert.equal(cards(), 0)
  release(12, 20)
  page('Activity')
  assert.equal(app.save().model.changes[0].message, 'Finished Polish the board')
  press('undo')
  assert.deepEqual(tasks(), original)
  page('Board')
  press('filter', name => name === '')
  assert.equal(cards(), 8)

  press('create')
  const blank = app.submit(0)
  assert.equal(blank.error.code, 'validation')
  assert.equal(blank.focus, 0)
  app.edit(0, '  TEST offline saves ')
  const duplicate = app.submit(0)
  assert.equal(duplicate.error.detail[0].error.detail, 'A task with this name already exists.')
  assert.deepEqual(tasks(), original)
  assert.equal(app.save().model.changes.length, 0)
  app.edit(0, ' Ship the app ')
  app.edit(1, 'Sam')
  app.edit(2, 'Done')
  app.edit(3, 5)
  app.edit(4, true)
  press('form.submit')
  assert.deepEqual(tasks().at(-1), {
    id: 9, title: 'Ship the app', owner: 'Sam', stage: 'Done', points: 5, urgent: true,
  })
  release(14, 25)
  const ninth = task => task.id === 9
  const checkpoint = app.save()
  press('edit', ninth)
  app.edit(0, 'Replace the build')
  app.edit(2, 'To do')
  press('form.submit')
  release(9, 25)
  press('edit', ninth)
  press('remove')
  assert.deepEqual(tasks(), original)
  press('undo')
  assert.equal(tasks().at(-1).title, 'Replace the build')
  press('undo')
  release(14, 25)
  press('undo')
  assert.deepEqual(tasks(), original)
  app.compare()

  const resumed = await model('launch')
  assert.equal(resumed.restore(checkpoint).ok, true)
  const restored = inspect(resumed)
  restored.meter('Launch progress', 14, 25)
  restored.press('undo')
  assert.deepEqual(resumed.save().model.tasks, original)
  for (let i = 0; i < 7; i++) restored.press('toggle', first)
  assert.equal(resumed.save().model.changes.length, 6)
  resumed.compare()
})

test('typed drops work on filtered lists, update the team and restore the original row on undo', async () => {
  const app = await model('launch')
  const { nodes, meter, press } = inspect(app)
  const handle = (key, name) => nodes().find(n => n[key] && n.aria.label === name)[key]
  const source = () => handle('drag', 'Polish the board')
  const destination = name => handle('drop',name)
  press('byOwner', name => name === 'Maya')
  const before = app.send({op:'save'})
  const move = { op:'drop', revision:before.revision, source:source().id, target:destination('Done').id }
  assert.equal(source().kind,destination('Done').kind)
  assert.equal(app.send({ ...move, value:123 }).error.code,'bad-request')
  assert.equal(app.send(move).ok,true)
  assert.equal(app.send(move).error.code,'stale-event')
  meter('Launch progress',12,20)
  assert.equal(app.save().model.changes.at(-1).message,'Moved Polish the board to Done')
  press('show', name => name === 'Team')
  meter('Maya',8,9)
  press('undo')
  meter('Maya',5,9)
  assert.deepEqual(app.save().model.tasks,before.saved.model.tasks)
  app.compare()
})

for (const sample of ['carousel','accordion','tooltip','toast','dialog','drawer','disclosure','popover','tabs','breadcrumbs','drag','pagination']) {
  test('component library · '+sample, async () => {
    const app = await model('ui/'+sample)
    const { nodes, press } = inspect(app)
    assert.ok(nodes().length)
    if (sample === 'toast') {
      press('pin')
      let toast = nodes().find(n=>n.tag==='toast')
      assert.equal(toast.attrs.duration,8000)
      assert.equal(app.press(toast.on.dismiss.event).ok,true)
      assert.equal(app.save().model.pinned,true)
      assert.equal(app.save().model.notice,false)
      press('pin')
      press('undo')
      assert.equal(app.save().model.pinned,false)
    } else if (sample === 'pagination') {
      const select = (page,revision) => app.send({op:'page',pager:0,page,revision})
      assert.equal(select(0,0).error.code,'page-out-of-range')
      assert.equal(nodes().find(n=>n.tag==='pagination').attrs.window,3)
      assert.equal(select(25,0).error.code,'page-out-of-range')
      assert.equal(select(2,0).ok,true)
      assert.equal(select(3,0).error.code,'stale-event')
      assert.equal(app.save().model.page,2)
      assert.deepEqual(nodes().filter(n=>n.tag==='card').map(n=>n.attrs.key),[3,4])
      assert.equal(select(3,1).ok,true)
      assert.deepEqual(nodes().filter(n=>n.tag==='card').map(n=>n.attrs.key),[5,6])
      assert.equal(select(24,2).ok,true)
      assert.deepEqual(nodes().filter(n=>n.tag==='card').map(n=>n.attrs.key),[47,48])
    } else if (sample === 'drag') {
      assert.equal(app.send({op:'drop',revision:0,source:0,target:1}).ok,true)
      assert.deepEqual(app.save().model.tasks.map(t=>t.stage),['Done','Today','Done'])
      assert.equal(nodes().find(n=>n.tag==='progress').attrs.value,2)
      assert.equal(app.send({op:'drop',revision:1,source:1,target:0}).ok,true)
      assert.deepEqual(app.save().model.tasks.map(t=>t.stage),['Today','Today','Done'])
    } else if (sample === 'drawer') {
      press('choose')
      assert.equal(app.save().model.distance,'Under 3 km')
      assert.deepEqual(nodes().filter(n=>n.tag==='card').map(n=>n.attrs.part),['cove'])
    } else if (sample === 'dialog') {
      press('remove')
      assert.equal(app.save().model.saved,false)
      press('restore')
    } else if (sample === 'popover') {
      press('share')
      assert.equal(app.save().model.view,'Only me')
    } else if (sample === 'breadcrumbs') {
      press('visit',v=>v==='Coast')
      assert.equal(app.save().model.place,'Coast')
      for (const place of ['Amber Dunes','Coast','Walks','Hills','Juniper Ridge','Hills']) {
        press('visit',v=>v===place)
        assert.equal(app.save().model.place,place)
      }
    } else if (sample === 'tooltip') {
      const attrs = () => nodes().find(n=>n.attrs?.tooltip).attrs
      assert.equal(attrs()['tooltip.help'],true)
      assert.equal(attrs()['tooltip.title'],'Trail updates')
      assert.equal(attrs()['tooltip.delay'],300)
      assert.equal(attrs()['tooltip.placement'],'top')
      assert.match(attrs().tooltip,/^Get new trail notes/)
      press('toggle')
      assert.match(attrs().tooltip,/^Unfollow/)
      assert.equal(app.save().model.following,true)
    }
    app.compare()
  })
}
