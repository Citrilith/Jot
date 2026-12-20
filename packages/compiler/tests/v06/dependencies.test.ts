import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterAll, expect, it } from 'vitest'
import { compareBehavior, reviewProjectFile } from '../../src/project'
import { formatInspection, formatReview } from '../../src/tooling/review-output'

const root = mkdtempSync(join(tmpdir(), 'review trace '))
afterAll(() => rmSync(root, { recursive: true, force: true }))

function snapshot(main: string, modules: Record<string, string> = {}, valid = true) {
  const dir = mkdtempSync(join(root, 'project-'))
  const manifest = { edition:'0.6', profile:'local', strict:true, services:modules['api.json'] ? { 'app/api':'./api.json' } : undefined }
  writeFileSync(join(dir,'jotkit.json'), JSON.stringify(manifest))
  for (const [file, source] of Object.entries({ 'main.jot':main, ...modules })) writeFileSync(join(dir,file),source)
  const screen = reviewProjectFile(join(dir,'main.jot'))
  if (valid) expect(screen.diagnostics.filter(d => d.severity === 'error')).toEqual([])
  return screen
}

const main = `>> script:
  import { adjust } from "./volume.jots"
  state volume = 1
  state enabled = true
  action up() { volume = adjust(volume + 1) }
  action down() { volume = adjust(volume - 1) }
  action mute() { volume = 0 }
<< script
>> document:
  > button [part="up" on.press=@up disabled={!&enabled}]: Up <
  > button [part="down" on.press=@down]: Down <
  > button [part="mute" on.press=@mute]: Mute <
<< document`
const files = {
  'volume.jots': 'import { scaled } from "./scale.jots"\nexport fn adjust(v: Int) -> Int { scaled(v) }',
  'scale.jots': 'let step = 2\nfn privateValue(v: Int) -> Int { v * step }\nexport fn scaled(v: Int) -> Int { privateValue(v) }',
}

it('finds every affected caller through private and imported helpers in two independent projects', () => {
  const before = snapshot(main, files)
  const after = snapshot(main, {...files, 'scale.jots': files['scale.jots'].replace('2', '894751')})
  const report = compareBehavior(before, after)
  expect(report.matched).toBe(3)
  expect(report.changes.map(c => [c.kind, c.after?.target])).toEqual([['dependency','up'],['dependency','down']])
  expect(report.changes[0]?.dependencies).toMatchObject([{name:'step',kind:'let',location:{file:'scale.jots',line:1}}])
  expect(formatReview(report)).toContain('let step at scale.jots:')
  expect(JSON.stringify(report) + formatReview(report) + formatInspection(after)).not.toMatch(/894751|review trace/)
})

it('leaves unused definitions, formatting and comments outside the comparison', () => {
  const after = snapshot(main, {...files, 'scale.jots': '%% review\nfn unused() -> Int { 9 }\n' + files['scale.jots']})
  expect(compareBehavior(snapshot(main,files),after).changes).toEqual([])
})

it('keeps same-named private helpers in different imported scopes distinct', () => {
  const script = main.replace('  state volume', '  import { other } from "./other.jots"\n  state volume')
    .replace('adjust(volume - 1)', 'other(volume - 1)')
  const modules = {...files, 'other.jots': files['scale.jots'].replace('scaled','other')}
  const revised = {...modules, 'other.jots': modules['other.jots'].replace('v * step','v + step')}
  const report = compareBehavior(snapshot(script, modules),snapshot(script,revised))
  expect(report.changes).toMatchObject([{ kind:'dependency', after:{target:'down'},
    dependencies:[{name:'privateValue',location:{file:'other.jots'}}] }])
})

it('checks markup expressions and conditional control availability without running a helper', () => {
  const script = main.replace('state enabled = true', 'derive enabled = adjust(volume) > 0')
    .replace('volume = adjust(volume + 1)', 'volume += 1')
    .replace('volume = adjust(volume - 1)', 'volume -= 1')
    .replace('Down <','{adjust(&volume)} <')
  const report = compareBehavior(snapshot(script,files),snapshot(script,{
    ...files, 'scale.jots': files['scale.jots'].replace('2', '3'),
  }))
  expect(report.changes.map(c => [c.kind,c.after?.target])).toEqual([['dependency','up'],['dependency','down']])
})

it('does not resolve record fields, parameters or a control label as helper calls', () => {
  const script = main.replace('action up() { volume = adjust(volume + 1) }','action up() { let local = { adjust: 3 }; volume = local.adjust }')
    .replace('Up <','adjust <').replace('volume = adjust(volume - 1)','volume -= 1')
    .replace('let local = { adjust: 3 }','let local: Item = { adjust: 3 }')
    .replace('  state volume', '  type Item = { adjust: Int }\n  state volume')
  const report = compareBehavior(snapshot(script,files),snapshot(script,{
    ...files, 'scale.jots': files['scale.jots'].replace('2','3'),
  }))
  expect(report.changes).toEqual([])
})

it('blocks a broken transitive import even when it has no visible action changes', () => {
  const report = compareBehavior(snapshot(main,files),snapshot(main,{'volume.jots': files['volume.jots']},false))
  expect(report.status).toBe('invalid')
  expect(report.after.diagnostics).toMatchObject([{code:'missing-module',file:'volume.jots'}])
  expect(report.changes).toEqual([])
})

const read = (file: string) => readFileSync(new URL('../../../../jotkit/tests/resources/' + file, import.meta.url),'utf8')
const edit = read('edit.jot').replace('form [key=', 'form [part="edit" key=')
const feed = {'api.json':read('api.json'), 'feed.jots':read('feed.jots')}

it('finds the actual service contract behind a form key and an async store write', () => {
  const screen = snapshot(edit,feed)
  const save = screen.controls.find(c => c.target === 'save')!
  expect(save.dependencies).toEqual(expect.arrayContaining([
    expect.objectContaining({name:'account.user',service:{effect:'read', operation:'app/api.getCurrentUser',
      resource:'account.user', lifetime:'session'}}),
    expect.objectContaining({name:'account.rename',service:{effect:'write', operation:'app/api.updateUser',
      resource:'account.user', lifetime:'session'}}),
  ]))
  expect(formatInspection(screen)).toContain('write app/api.updateUser')
  expect(save.dependencies?.some(d => d.name === 'account.activity')).toBe(false)
  const alternate = JSON.parse(feed['api.json'])
  alternate.operations.publish = alternate.operations.updateUser
  const changed = snapshot(edit,{'api.json':JSON.stringify(alternate),
    'feed.jots':feed['feed.jots'].replace('api.updateUser','api.publish')})
  expect(compareBehavior(screen,changed).changes).toMatchObject([{kind:'dependency',after:{target:'save'},
    dependencies:[{name:'account.rename',service:{operation:'app/api.publish'}}]}])
})

it('observes schema edits while ignoring contract key order and documentation', () => {
  const api = JSON.parse(feed['api.json'])
  api.operations.updateUser.response = 'private note'
  api.types.User = { name:'String', id:'String' }
  const screen = snapshot(edit,feed)
  const revised = () => snapshot(edit,{...feed, 'api.json':JSON.stringify(api)})
  expect(compareBehavior(screen,revised()).changes).toEqual([])
  api.types.User.revision = 'Int'
  const report = compareBehavior(screen,revised())
  expect(report.changes[0]?.dependencies?.map(d => d.name).sort()).toEqual(['account.rename','account.user'])
  expect(JSON.stringify(report)).not.toContain('private note')
})

it('recognizes direct store actions and effects behind synchronous store calls', () => {
  const screen = `>> script:
  import { audio } from "./audio.jots"
  action advance() { audio.step() }
<< script
>> document:
  > button [part="direct" on.press=@audio.step]: One <
  > button [part="via" on.press=@advance]: Two <
<< document`
  const store = `@app
export store audio {
  state volume = 0
  action step() { volume += 1 }
}`
  const report = compareBehavior(snapshot(screen,{'audio.jots':store}), snapshot(screen,{'audio.jots':store.replace('+= 1','+= 2')}))
  expect(report.changes).toMatchObject([
    {kind:'implementation', after:{target:'audio.step',writes:['audio.volume'],declaration:{file:'audio.jots'}}},
    {kind:'dependency', after:{target:'advance'}, dependencies:[{name:'audio.step'}]},
  ])
})
