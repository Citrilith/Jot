import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { openModel } from '../host/wasm.mjs'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const packed = join(root, '../jot.mjs')
const cli = existsSync(packed) ? packed : join(root, '../packages/compiler/dist/jotl.mjs')
const dir = join(root, 'build', 'resource-test')
const source = join(root, 'tests', 'resources')
const bundled = existsSync(join(root, '.offline-kit')) && existsSync(join(root, 'vendor'))
const offline = bundled || process.env.CARGO_NET_OFFLINE === 'true' ? ['--offline'] : []
const cargo = bundled ? [...offline,
  '--config', 'source.crates-io.replace-with="jotkit-vendor"',
  '--config', 'source.jotkit-vendor.directory=' + JSON.stringify(join(root, 'vendor').replaceAll('\\', '/')),
] : offline

test('K-03, K-04 and K-06 · compiled screens share confirmed data on native and WebAssembly', async () => {
  execFileSync(process.execPath, [cli, 'build', join(source, 'account.jot'),
    '--target', 'rust', '--out-dir', dir, ...offline], { stdio: 'inherit' })
  const examples = join(dir, 'examples')
  mkdirSync(examples, { recursive: true })
  copyFileSync(join(source, 'trace.rs'), join(examples, 'trace.rs'))
  copyFileSync(join(root, 'runtime/tests/fixtures/profile-trace.json'), join(examples, 'profile-trace.json'))

  // First build adds the generated screen to the runtime's seed lockfile.
  const native = execFileSync('cargo', ['run', ...cargo, '--example', 'trace'], { cwd: dir, encoding: 'utf8' })
  assert.match(native, /13 profile snapshots and dependent retries passed/)
  assert.match(native, /5 optimistic profile frames and owner replacement passed/)
  const output = execFileSync('cargo', ['build', ...cargo, '--locked', '--example', 'trace',
    '--target', 'wasm32-unknown-unknown', '--message-format=json-render-diagnostics'], { cwd: dir, encoding: 'utf8' })
  const example = output.trim().split('\n').map(line => JSON.parse(line))
    .find(m => m.reason === 'compiler-artifact' && m.target.name === 'trace' && m.executable)
  assert.ok(example, 'Cargo did not build the WebAssembly test example')
  const { instance } = await WebAssembly.instantiate(readFileSync(example.executable), {})
  assert.equal(instance.exports.verify_profile(), 13)
  assert.equal(instance.exports.verify_edits(), 5)
})

async function pair(t, name, folder) {
  const out = join(root, 'build', folder)
  execFileSync(process.execPath, [cli, 'build', join(source, name + '.jot'),
    '--target', 'all', '--out-dir', out, ...offline], { stdio: 'inherit' })
  const wasm = await openModel(readFileSync(join(out, 'screen.wasm')))
  t.after(() => wasm.close())
  const requests = [], expected = []
  t.after(() => {
    const lines = execFileSync(join(out, process.platform === 'win32' ? 'native.exe' : 'native'), [], {
      input: requests.join('\n') + '\n', encoding:'utf8',
    }).trim().split('\n')
    assert.deepEqual(lines.map(line => JSON.parse(line)), expected)
  })
  return (op, args = {}) => {
    const request = { op, ...args }
    const response = wasm(request)
    requests.push(JSON.stringify(request))
    expected.push(response)
    return response
  }
}

test('a session switch resets private state, drafts and event handles on both targets', async t => {
  const transmit = await pair(t, 'owner', 'session-test')
  let revision = 0
  function send(op, args) {
    const response = transmit(op, args)
    revision = response.revision
    return response
  }
  const switchSession = active => send('session', { active, revision })
  const press = event => send('press', { revision, event })
  const edit = (field, value) => send('edit', { revision, field, value })
  const verify = (reply, points, dark, expanded, draft = '', note = '') => {
    assert.ok(reply.ok && reply.session.active)
    const nodes = reply.view.children
    assert.equal(nodes[0].content.join(''), 'Points ' + points)
    assert.equal(nodes[1].content.join(''), `Dark ${dark} · Open ${expanded}`)
    assert.equal(nodes[2].attrs.value, draft)
    assert.equal(nodes[3].attrs.value, note)
  }
  function locked(reply) {
    assert.ok(reply.ok)
    assert.deepEqual(reply.session, { active: false, generation: null })
    assert.equal(reply.view.children.length, 1)
    assert.equal(reply.view.children[0].content[0], 'Sign in to continue.')
    assert.doesNotMatch(JSON.stringify(reply), /private|Points|earn|score|draft|Note/i)
  }
  locked(send('view'))
  assert.equal(press(0).error.code, 'session-required')
  assert.equal(send('session', { revision, active:true, token:'injected' }).error.code, 'bad-request')
  const first = switchSession(true)
  verify(first, 0, false, false)
  press(0)
  press(1)
  press(2)
  edit(0, 'private draft')
  verify(edit(1, 'private note'), 10, true, true, 'private draft', 'private note')
  assert.equal(send('save').error.code, 'private-snapshot')
  assert.equal(send('restore', { saved: { model:{draft:'injected'} } }).error.code, 'private-snapshot')
  const remounted = send('remount')
  verify(remounted, 10, true, false)
  assert.equal(remounted.session.generation, first.session.generation)
  edit(0, 'private draft')
  edit(1, 'private note')
  const oldRevision = revision
  const second = switchSession(true)
  verify(second, 0, true, false)
  assert.notEqual(second.session.generation, first.session.generation)
  assert.equal(send('press', { event:0, revision:oldRevision }).error.code, 'stale-event')
  assert.equal(send('edit', { field:0, revision:oldRevision, value:'old user' }).error.code, 'stale-event')
  assert.equal(send('session', { active:false, revision:oldRevision }).error.code, 'stale-event')
  verify(send('view'), 0, true, false)
  press(0)
  edit(1, 'private note')
  locked(switchSession(false))
  assert.equal(send('remount').error.code, 'session-required')
  assert.equal(send('save').error.code, 'session-required')
  assert.equal(edit(0, 'oops').error.code, 'session-required')
  verify(switchSession(true), 0, true, false)
  locked(send('reset'))
  verify(switchSession(true), 0, false, false)
})

test('host props replace one typed input set while retaining local drafts on both targets', async t => {
  const send = await pair(t, 'board', 'board-test')
  const amber = { id: 1, name:'Amber', score:10 }, indigo = { id: 2, name:'Indigo', score:0 }
  const first = { round:1, players:[amber, indigo], winner:amber, replay:[1, amber] }
  const second = { round:2, players:[indigo, amber] }
  const props = (values, revision) => send('props', { values, revision })
  const view = () => send('view')
  const text = reply => reply.view.children.filter(n => n.content).map(n => n.content.join(''))
  const verify = (reply, values) => {
    assert.ok(reply.ok, JSON.stringify(reply.error))
    assert.ok(!reply.needsProps)
    assert.deepEqual(text(reply).slice(0, 3), values)
  }
  assert.equal(view().needsProps, true)
  assert.equal(send('press', {revision:0, event:0}).error.code, 'unknown-event')
  assert.equal(send('props', {values:first}).error.code, 'bad-request')
  assert.equal(send('props', {revision:0, values:first, event:0}).error.code, 'bad-request')
  assert.equal(props({}, 0).error.code, 'type-mismatch')
  assert.equal(view().revision, 0)
  verify(props(first, 0), ['Round 1', 'Points 10 · Amber', 'Saved 0'])
  verify(send('press', {revision:1, event:0}), ['Round 1', 'Points 10 · Amber', 'Saved 1'])
  assert.ok(send('edit', {revision:2, field:0, value:'mine'}).ok)
  assert.ok(send('edit', {revision:3, field:1, value:'a note'}).ok)
  const saved = send('save').saved
  assert.deepEqual(saved.model, {draft:'mine', last:1})
  const before = view()
  for (const value of [
    null, [1, [amber]], {}, { round:2 }, { ...second, round:'2' }, { ...second, round:2.5 },
    { ...second, round:2147483648 }, { ...second, players:null }, { ...second, extra:1 },
    { ...second, players:[{ ...amber, role:'host' }] }, { ...second, players:[[1,'Amber',10]] },
    { ...second, winner:[1,'Amber',10] }, { ...second, winner:{name:'Amber'} },
    { ...second, replay:[2,[1,'Amber',10]] }, { ...second, replay:[2] },
  ]) {
    assert.equal(props(value, 4).error?.code, 'type-mismatch', JSON.stringify(value))
  }
  assert.equal(props({ ...second, players:[amber, amber] }, 4).error.code, 'duplicate-key')
  assert.deepEqual(view(), before)
  const changed = props(second, 4)
  verify(changed, ['Round 2', 'Points 10 · Open', 'Saved 1'])
  assert.equal(text(changed).at(-1), 'Amber · 10')
  assert.deepEqual(changed.view.children.slice(3, 5).map(n => n.attrs.value), ['mine', 'a note'])
  assert.equal(props(first, 4).error.code, 'stale-event')
  assert.equal(send('press', {revision:4, event:1}).error.code, 'stale-event')
  assert.deepEqual(send('press', {revision:5, event:1}).effect, {action:'server.post',args:['/buzz',2]})
  const malicious = { ...saved, model:{...saved.model, inputs:first, inputs_ready:true} }
  assert.equal(send('restore', {saved:malicious}).error.code, 'invalid-save')
  verify(send('restore', {saved}), ['Round 2', 'Points 10 · Open', 'Saved 1'])
  assert.equal(send('remount').needsProps, true)
  assert.equal(send('restore', {saved}).needsProps, true)
  verify(props({...second, winner:null}, 8), ['Round 2', 'Points 10 · Open', 'Saved 1'])
  assert.equal(send('reset').needsProps, true)
  verify(props({...second, players:[]}, 10), ['Round 2', 'Points 0 · Open', 'Saved 0'])
})

test('compiled resource declarations discover demand, catch read failures and retry on both targets', async t => {
  const send = await pair(t,'feed','feed-test')
  const user = { id:'alex', name:'Sam' }
  const notice = { id:'1', title:'Trip booked' }
  const entry = { id:'1', title:'Signed in' }
  let frame = send('view')
  const text = () => JSON.stringify(frame.view.children)
  const request = name => frame.reads.find(x => x.resource === 'account.' + name)?.request
  const methods = () => frame.reads.map(x => x.method)
  const submit = (op, data) => {
    const next = send(op, data)
    assert.equal(next.ok, true, JSON.stringify(next.error))
    frame = next
  }
  const reject = (id,message) => submit('reject',{request:id,error:{code:'offline',message}})
  const resolve = (id,value) => submit('resolve',{request:id,value})
  const press = label => {
    const button = frame.view.children.find(n => n.tag === 'button' && n.content[0] === label)
    assert.ok(button, label + ' was not visible')
    submit('press',{revision:frame.revision, event:button.on.press.event})
  }
  const refresh = () => submit('refresh',{revision:frame.revision,resource:'account.user'})
  assert.equal(frame.reads,undefined)
  assert.doesNotMatch(text(), /Sam|profile/)
  submit('session',{revision:frame.revision,active:true})
  assert.match(text(), /Loading profile/)
  assert.deepEqual(methods(),['app/api.getCurrentUser'])
  const first = request('user')
  for (const [op,data] of [['resolve',{value:['id','name']}],['reject',{error:'Offline'}],
    ['resolve',{value:{...user,extra:'private'}}]]) {
    assert.equal(send(op,{request:first,...data}).error.code, 'invalid-reply')
    assert.deepEqual(send('view'), frame)
  }
  reject(first,'Unavailable')
  assert.deepEqual(methods(),[])
  assert.match(text(),/Unavailable/)
  assert.doesNotMatch(text(),/activity|notifications/i)
  const oldRevision = frame.revision
  press('Retry profile')
  assert.equal(send('press',{revision:oldRevision,event:0}).error.code,'stale-event')
  assert.notEqual(request('user'),first)
  assert.equal(send('resolve',{request:first,value:user}).error.code,'stale-read')
  resolve(request('user'),user)
  assert.match(text(),/Hello, Sam/)
  assert.deepEqual(methods(),['app/api.notifications','app/api.activity'])
  assert.deepEqual(frame.reads.map(x=>x.args),[[user.id],[user.id]])
  const notifications = request('notifications')
  const initialActivity = request('activity')
  submit('edit',{revision:frame.revision, field:0, value:'Keep this draft'})
  assert.equal(request('activity'),initialActivity)
  press('Hide activity')
  assert.deepEqual(methods(),['app/api.notifications'])
  assert.equal(send('resolve',{request:initialActivity,value:[entry]}).error.code,'stale-read')
  assert.equal(request('notifications'),notifications)
  reject(notifications,'Try again later')
  press('Show activity')
  resolve(request('activity'),[entry])
  assert.match(text(),/Try again later/)
  assert.match(text(),/Signed in/)
  press('Retry notifications')
  assert.deepEqual(methods(),['app/api.notifications'])
  const list = request('notifications')
  assert.equal(send('resolve',{request:list,value:[['1','title']]}).error.code,'invalid-reply')
  assert.equal(send('resolve',{request:list,value:[notice,notice]}).error.code,'duplicate-key')
  assert.deepEqual(send('view'),frame)
  resolve(list,[notice])
  assert.match(text(),/Trip booked/)
  assert.match(text(),/Signed in/)
  assert.match(text(),/Keep this draft/)
  refresh()
  assert.deepEqual(methods(),['app/api.getCurrentUser'])
  assert.match(text(),/Updating profile/)
  assert.doesNotMatch(text(),/Checking notifications/)
  reject(request('user'),'Offline')
  assert.equal(text().split('Offline').length,2)
  assert.match(text(),/Trip booked/)
  assert.doesNotMatch(text(),/Retry activity|Retry notifications/)
  press('Retry profile')
  resolve(request('user'),{...user,name:'Alex'})
  assert.match(text(),/Hello, Alex/)
  assert.match(text(),/Keep this draft/)
  assert.deepEqual(methods(),[])
  refresh()
  resolve(request('user'),{id:'bea',name:'Bea'})
  assert.doesNotMatch(text(),/Alex|Keep this draft|Trip booked|Signed in/)
  assert.deepEqual(frame.reads.map(x=>x.args),[['bea'],['bea']])
  const late = request('activity')
  submit('session',{revision:frame.revision,active:true})
  assert.equal(send('resolve',{request:late,value:[entry]}).error.code,'stale-read')
  assert.deepEqual(methods(),['app/api.getCurrentUser'])
  submit('session',{revision:frame.revision,active:false})
  assert.equal(frame.reads,undefined)
  assert.doesNotMatch(text(),/Bea|Keep this draft/)
})

test('only active branches load, missing fallbacks bubble and stale completions stay fenced', async t => {
  const send = await pair(t,'conditions','conditions-test')
  let v = send('session', {active:true,revision:0})
  const messages = () => v.view.children.map(n => n.content.join(''))
  const press = label => {
    const button = v.view.children.find(n => n.tag === 'button' && n.content[0] === label)
    assert.ok(button)
    v = send('press', {event:button.on.press.event,revision:v.revision})
    assert.ok(v.ok)
  }
  assert.deepEqual(v.reads,undefined)
  assert.deepEqual(messages().slice(3),['Guest','Offline','Updates false','Ready true'])
  press('Connect')
  assert.deepEqual(messages().slice(3),['Please wait'])
  assert.equal(v.reads.length,1)
  const request = v.reads[0].request
  v = send('reject',{request,error:{code:'offline',message:'Network down'}})
  assert.deepEqual(messages().slice(3),['Network down','Retry'])
  press('Retry')
  const fresh = v.reads[0].request
  assert.notEqual(fresh,request)
  press('Pause')
  assert.deepEqual(v.reads,[])
  assert.equal(send('resolve',{request:fresh,value:{id:'old',name:'Old'}}).error.code,'stale-read')
  press('Load profile')
  assert.equal(v.reads.length,1)
  v = send('resolve',{request:v.reads[0].request,value:{id:'a',name:'Sam'}})
  assert.deepEqual(messages().slice(3),['Sam','Offline','Updates false','Ready true'])
  assert.deepEqual(v.reads,[])
  press('Connect')
  assert.equal(v.reads.length,2)
  v = send('resolve',{request:v.reads[1].request,value:[]})
  assert.deepEqual(messages().slice(3),['Please wait'])
  v = send('resolve',{request:v.reads[0].request,value:[{id:'1',title:'Message'}]})
  assert.deepEqual(messages().slice(3),['Sam','Sam','Updates true','Ready false'])
})

test('reactive collection callbacks demand only executed reads and stop on early exit', async t => {
  const send = await pair(t,'collections','collections-test')
  let v = send('session', {active:true,revision:0})
  const messages = () => v.view.children.slice(4).map(n => n.content.join(''))
  const act = label => {
    const button = v.view.children.find(n => n.tag === 'button' && n.content[0] === label)
    assert.ok(button)
    v = send('press', {event:button.on.press.event,revision:v.revision})
    assert.ok(v.ok)
  }
  const empty = ['', 'Total 0','Match false · Owner true','Second false','Shortcuts true · false']
  assert.deepEqual(messages(), empty)
  assert.equal(v.reads,undefined)
  act('Invite')
  assert.deepEqual(messages(),['Waiting'])
  assert.deepEqual(v.reads.map(r=>r.method),['app/api.getCurrentUser'])
  const first = v.reads[0].request
  act('Clear')
  assert.deepEqual(messages(),empty)
  assert.deepEqual(v.reads,[])
  assert.equal(send('resolve',{request:first,value:{id:'a',name:'Sam'}}).error.code,'stale-read')
  act('Invite')
  assert.equal(v.reads.length,1)
  v = send('reject',{request:v.reads[0].request,error:{code:'retry',message:'Try again'}})
  assert.deepEqual(messages(),['Try again','Retry'])
  act('Retry')
  assert.equal(v.reads.length,1)
  v = send('resolve',{request:v.reads[0].request,value:{id:'a',name:'Sam'}})
  const sam = ['Sam #0, Sam #1','Total 9','Match true · Owner false','Second false','Shortcuts true · false']
  assert.deepEqual(messages(),sam)
  assert.deepEqual(v.reads,[])
  act('Reveal')
  assert.deepEqual(v.reads.map(r=>r.resource),['account.notifications','account.activity'])
  const old = v.reads
  act('Skip')
  assert.deepEqual(v.reads,[])
  assert.deepEqual(messages(),sam)
  for (const {request} of old) assert.equal(send('resolve',{request,value:[]}).error.code,'stale-read')
  act('Reveal')
  for (const {request} of v.reads) v = send('resolve',{request,value:[]})
  assert.deepEqual(messages(),[...sam.slice(0,-1),'Shortcuts false · false'])
  act('Skip')
  v = send('refresh',{resource:'account.user',revision:v.revision})
  v = send('resolve',{request:v.reads[0].request,value:{id:'a',name:'Bea'}})
  assert.deepEqual(v.reads,[])
  assert.deepEqual(messages(),['Bea #0','Total 9','Match true · Owner false','Second true','Shortcuts true · false'])
})

test('the compiled editor commits once, rejects locally and reconciles lost replies on both targets', async t => {
  const send = await pair(t, 'edit', 'edit-test')
  const user = { id:'s', name:'Sam' }
  const error = { code:'taken', message:'That name is taken.' }
  let frame = send('view')
  function step(op, params = {}, expectedError) {
    const reply = send(op, { ...(['session','submit','press','edit','refresh'].includes(op)
      ? {revision:frame.revision} : {}), ...params })
    assert.equal(reply.error?.code, expectedError, op + ' ' + JSON.stringify(reply.error))
    if (reply.view) frame = reply
    return reply
  }
  function check(name, draft, busy = false) {
    const [title, form] = frame.view.children
    assert.equal(title.content.join(''), 'Hello, ' + name)
    assert.equal(form.children[0].attrs.value, draft)
    assert.equal(form.children.at(-1).attrs.disabled, busy)
    assert.equal(form.children.at(-1).content.join(''), busy ? 'Saving…' : 'Save name')
    assert.equal(frame.writes?.length ?? 0, busy ? 1 : 0)
  }
  const edit = value => step('edit', { field:0, value })
  const submit = expected => step('submit', { form:0 }, expected).writes?.[0]?.request
  const confirm = (request,name) => step('confirm', { request, value:{...user,name} })
  step('session', { active:true })
  step('resolve', { request:frame.reads[0].request, value:user })
  for (const { request } of frame.reads) step('resolve', { request, value:[] })
  check('Sam','')
  assert.equal(submit('validation'), undefined)
  assert.equal(frame.focus, 0)
  edit(' Ada  ')
  const old = step('refresh', { resource:'account.user' }).reads[0].request
  const write = step('press', { event:0 }).writes[0]
  assert.deepEqual(write, { request:write.request, method:'app/api.updateUser',
    resource:'account.user', args:[{name:'Ada'}] })
  check('Sam',' Ada  ',true)
  assert.deepEqual(frame.reads, [])
  step('press', { event:0 }, 'disabled')
  assert.equal(submit(), write.request)
  step('resolve', { request:old,value:{ ...user,name:'Old' } }, 'stale-read')
  for (const value of [{id:'other',name:'Other'}, {id:'s'}, { ...user, extra:0 }, ['s','Wrong']]) {
    step('confirm', {request:write.request,value}, 'invalid-reply')
  }
  step('decline', {request:write.request,error:{message:'Missing code'}}, 'invalid-reply')
  assert.deepEqual(send('view'), frame)
  confirm(write.request, 'Ada L.')
  check('Ada L.', 'Ada L.')
  assert.deepEqual(frame.reads, [])
  step('decline', {request:write.request,error}, 'stale-write')
  edit('Alice')
  step('decline', {request:submit(),error})
  check('Ada L.', 'Alice')
  assert.equal(frame.actionError, undefined)
  assert.deepEqual(frame.reads, [])
  assert.match(JSON.stringify(frame.view), /That name is taken/)
  edit('Mia')
  assert.doesNotMatch(JSON.stringify(frame.view), /That name is taken/)
  const latest = submit()
  edit('New draft')
  confirm(latest,'Mia')
  check('Mia','New draft')
  assert.deepEqual(frame.reads, [])
  const failed = submit()
  edit('Even newer')
  step('decline', {request:failed,error})
  check('Mia','Even newer')
  assert.doesNotMatch(JSON.stringify(frame.view), /That name is taken/)
  const lost = submit()
  step('uncertain', {request:lost})
  check('Mia','Even newer')
  assert.equal(frame.actionError.code,'write-uncertain')
  assert.deepEqual(frame.reads.map(r=>r.method), ['app/api.getCurrentUser'])
  submit('reconcile')
  const recovery = frame.reads[0].request
  step('confirm',{request:lost,value:user}, 'stale-write')
  step('reject',{request:recovery,error:{code:'network',message:'No connection'}})
  submit('reconcile')
  step('refresh', { resource:'account.user' })
  step('resolve', { request:frame.reads[0].request, value:{...user,name:'Latest'} })
  check('Latest','Even newer')
  assert.deepEqual(frame.reads, [])
  const pending = submit()
  step('session',{active:true})
  assert.equal(frame.writes, undefined)
  step('confirm',{request:pending,value:user}, 'stale-write')
  step('resolve', { request:frame.reads[0].request, value:{id:'b',name:'Bea'} })
  check('Bea','')
  assert.doesNotMatch(JSON.stringify(frame), /Even newer|Latest|Alice|taken/)
  step('session',{active:false})
  assert.equal(frame.reads, undefined)
  assert.equal(frame.writes, undefined)
})
