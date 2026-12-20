import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const tool = fileURLToPath(new URL('../tools/review.mjs', import.meta.url))
const native = process.env.JOT_NATIVE_REVIEW && resolve(process.env.JOT_NATIVE_REVIEW)
const local = `>> script:
  state position = 0
  action advance() { position += 1 }
  action rewind() { position = 0 }
<< script
>> document:
  > button [part="step" on.press=@advance]: Next <
<< document
`
const template = `>> props:
  track: Int
<< props
>> actions:
  play(id: Int)
  queue(id: Int)
<< actions
>> document:
  > button [data.testid="track" on.press=@play(&track)]: Listen <
<< document
`

function fixture(t, profile = 'local') {
  const root = mkdtempSync(join(tmpdir(), 'Jot private workspace '))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const save = (side, source) => {
    const dir = join(root, side)
    mkdirSync(dir)
    writeFileSync(join(dir, 'jotkit.jd'), `>> jotkit\n  edition: "0.6"\n  profile: ${profile}\n  strict: true\n`)
    const file = join(dir, 'main.jot')
    writeFileSync(file, source)
    return file
  }
  const run = (...args) => {
    const cli = args[0] === '--inspect' ? ['inspect', ...args.slice(1)] : ['review', ...args]
    const result = spawnSync(native || process.execPath, native ? cli : [tool, ...args], {
      cwd: root, encoding: 'utf8', timeout: 10000,
      env: native ? { ...process.env, PATH: join(root, 'no tools') } : process.env,
    })
    assert.ifError(result.error)
    assert(!result.stdout.includes(root) && !result.stderr.includes(root))
    assert.doesNotMatch(result.stdout + result.stderr, /[\x1b\x9b\u202e]/)
    return result
  }
  return { root, save, run }
}

test('reports a same-signature action change with locations and possible writes', t => {
  const { save, run } = fixture(t)
  const before = save('before', local)
  const after = save('after', '\n' + local.replace('@advance', '@rewind'))
  const text = run(before, after)
  assert.equal(text.status, 0, text.stderr)
  assert.match(text.stdout, /Action changed/)
  assert.match(text.stdout, /Before.*main\.jot:7:\d+.*Next.*on\.press → @advance\(\).*may write position/)
  assert.match(text.stdout, /After.*main\.jot:8:\d+.*Next.*on\.press → @rewind\(\)/)
  const json = run(before, after, '--json')
  assert.equal(json.status, 0, json.stderr)
  assert.equal(json.stderr, '')
  const report = JSON.parse(json.stdout)
  assert.equal(report.version, 1)
  const changed = report.changes.find(c => c.kind === 'action')
  assert.equal(changed.before.target, 'advance')
  assert.equal(changed.after.target, 'rewind')
})

test('ignores moved lines and points to the declaration when only the action body changes', t => {
  const { save, run } = fixture(t)
  const a = save('a', local)
  const moved = run(a, save('b', '\n' + local))
  assert.equal(moved.status, 0, moved.stderr)
  assert.match(moved.stdout, /No changes among matched controls/)
  const changed = run(a, save('c', local.replace('+= 1', '+= 2')))
  assert.equal(changed.status, 0, changed.stderr)
  assert.match(changed.stdout, /Implementation changed/)
  assert.match(changed.stdout, /declared at main\.jot:3:\d+/)
  assert.doesNotMatch(changed.stdout, /\+=|Action changed/)
})

test('shows declared argument sources and marks external effects as unknown', t => {
  const { save, run } = fixture(t, 'template')
  const r = run(save('a', template), save('b', template.replace('@play', '@queue')))
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /@play\(&track: Int\).*effects unknown/)
  assert.match(r.stdout, /@queue\(&track: Int\).*effects unknown/)
})

test('detects changed string arguments without disclosing either literal', t => {
  const { save, run } = fixture(t, 'template')
  const source = template.replace('id: Int', 'id: String').replace('@play(&track)', '@play("private-old")')
  const a = save('a', source)
  const b = save('b', source.replace('private-old', 'private-new'))
  const text = run(a, b)
  const json = run(a, b, '--json')
  assert.equal(text.status, 0, text.stderr)
  assert.equal(json.status, 0, json.stderr)
  assert.match(text.stdout, /Arguments changed/)
  assert.match(text.stdout, /details hidden/)
  assert.doesNotMatch(text.stdout + text.stderr + json.stdout + json.stderr, /private-(old|new)/)
  const [change] = JSON.parse(json.stdout).changes
  assert.equal(change.kind, 'arguments')
  assert.deepEqual(change.before.arguments, [{ source: '<literal>', type: 'String' }])
  assert.deepEqual(change.before.arguments, change.after.arguments)
})

test('identifies a changed disabled condition even when the references stay the same', t => {
  const { save, run } = fixture(t)
  const source = local.replace('@advance]', '@advance disabled={&position == 0}]')
  const r = run(save('a', source), save('b', source.replace('== 0', '== 1')))
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /Binding changed/)
  assert.match(r.stdout, /disabled=\{&position\}/)
  assert.match(r.stdout, /Expression details hidden/)
})

test('separates copy edits from action changes and renders terminal controls safely', t => {
  const { save, run } = fixture(t)
  const a = save('a', local)
  const b = save('b', local.replace('Next', 'Forward\u202e now'))
  const r = run(a, b)
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /Label changed/)
  assert.doesNotMatch(r.stdout, /Action changed/)
  const json = run(a, b, '--json')
  assert.equal(JSON.parse(json.stdout).changes[0].after.label, 'Forward\u202e now')
})

test('reports unidentified control sites instead of guessing a match', t => {
  const { save, run } = fixture(t)
  const anonymous = local.replace('part="step" ', '')
  const r = run(save('a', anonymous), save('b', anonymous.replace('@advance', '@rewind')))
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /Unmatched event sites/)
  assert.match(r.stdout, /2 unidentified/)
  assert.doesNotMatch(r.stdout, /Action changed|No changes/)
})

test('unsupported project settings explain the required edition and profiles', t => {
  const { save, run } = fixture(t, 'document')
  const r = run(save('a', local), save('b', local))
  assert.equal(r.status, 1)
  assert.equal(r.stdout, '')
  assert.match(r.stderr, /0\.6.*local or template/)
})

test('diagnostics block a comparison and avoid exposing rejected source or internal paths', t => {
  const { root, save, run } = fixture(t)
  const a = save('a', local)
  const b = save('b', local.replace('@advance', '@unavailable("private-token")'))
  const invalid = run(a, b, '--json')
  assert.equal(invalid.status, 1)
  assert.doesNotMatch(invalid.stdout + invalid.stderr, /private-token/)
  const report = JSON.parse(invalid.stdout)
  assert.deepEqual(report.changes, [])
  assert(report.after.diagnostics.some(d => d.code === 'unknown-action'))
  const text = run(a, b)
  assert.equal(text.status, 1)
  assert.match(text.stdout, /Review unavailable/)
  assert.doesNotMatch(text.stdout, /No changes|private-token/)
  const missing = run(a, join(root, 'missing.jot'))
  assert.equal(missing.status, 1)
  assert.match(missing.stdout + missing.stderr, /Review unavailable/)
})

test('help and usage errors do not attempt a comparison', t => {
  const { run } = fixture(t)
  assert.equal(run('--help').status, 0)
  assert.equal(run('one.jot').status, 2)
  assert.equal(run('one.jot', 'two.jot', '--invalid').status, 2)
})

test('inspection separates checked declarations, an accepted sample and rejected values', t => {
  const { root, save, run } = fixture(t, 'template')
  const file = save('screen', template)
  const sample = join(root, 'input.jd')
  const standalone = run('--inspect', file)
  assert.equal(standalone.status, 0, standalone.stderr)
  assert.match(standalone.stdout, /without sample data/)
  assert.match(standalone.stdout, /&track: Int.*declared.*deferred/)
  assert.match(standalone.stdout, /@play\(Int\).*host.*declared/)
  writeFileSync(sample, '>> page [track: 803194]')
  const valid = run('--inspect', file, '--data', sample, '--json')
  assert.equal(valid.status, 0, valid.stderr)
  assert.doesNotMatch(valid.stdout, /803194/)
  const report = JSON.parse(valid.stdout)
  assert.equal(report.version, 1)
  assert.equal(report.coverage.sample, 'checked')
  assert.equal(report.coverage.inputs[0].value, 'validated')
  writeFileSync(sample, '>> page [track: 007]')
  const rejected = run('--inspect', file, '--data', sample, '--json')
  assert.equal(rejected.status, 1)
  assert.equal(JSON.parse(rejected.stdout).coverage.sample, 'rejected')
  assert.match(rejected.stdout, /jd-leading-zero/)
  assert.doesNotMatch(rejected.stdout, /007/)
  const change = run(file, file, '--data', sample)
  assert.equal(change.status, 1)
  assert.match(change.stdout, /Sample rejected/)
  assert.doesNotMatch(change.stdout, /No changes/)
})

test('a local inspection refuses an external template payload', t => {
  const { save, run } = fixture(t)
  const r = run('--inspect', save('screen', local), '--data', 'unused.jd')
  assert.equal(r.status, 1)
  assert.match(r.stderr, /only with templates/)
})

test('compares samples independently of source, order and secret values', t => {
  const { root, save, run } = fixture(t, 'template')
  const file = save('screen', template.replace('track: Int', 'albums: List<{ id: String, track: Int }>')
    .replace('  > button', '  ~> for (&albums as $album):\n    > button')
    .replace('@play(&track)', '@play($album.track)').replace('<< document', '  <~\n<< document'))
  const before = join(root, 'before.json'), after = join(root, 'after.json')
  const a = {id:'secret-first',track:532008}
  const b = {id:'secret-second',track:681239}
  writeFileSync(before, JSON.stringify({albums:[a,b]}))
  writeFileSync(after, JSON.stringify({albums:[{...b,track:a.track},a]}))
  const args = [file, file, '--before-data', before, '--after-data', after]
  const text = run(...args)
  assert.equal(text.status, 0, text.stderr + text.stdout)
  assert.match(text.stdout, /Rendered controls.*2 matched.*1 keyed row/)
  assert.match(text.stdout, /row 1 .*button on.press.*arguments/)
  const json = run(...args, '--json')
  assert.equal(json.status, 0, json.stderr)
  assert.doesNotMatch(json.stdout + text.stdout, /secret-|532008|681239/)
  const report = JSON.parse(json.stdout)
  assert.deepEqual(report.changes, [])
  assert.equal(report.rendered.changes.length, 1)
  const change = report.rendered.changes[0]
  assert.deepEqual(change.before.rows, [2])
  assert.deepEqual(change.after.rows, [1])
  assert.deepEqual(change.after.keyTypes, ['String'])
  assert.equal(change.after.location.line, 10)
  assert.equal(run(file, file, '--before-data', before).status, 2)
  assert.equal(run(file, file, '--after-data', after).status, 2)
  assert.equal(run(...args, '--data', before).status, 2)
  assert.equal(run('--inspect', ...args.slice(1)).status, 2)
  writeFileSync(after, JSON.stringify({albums:[a,a]}))
  const invalid = run(...args,'--json')
  assert.equal(invalid.status, 1)
  assert.equal(JSON.parse(invalid.stdout).rendered, undefined)
  assert.doesNotMatch(invalid.stdout, /secret-/)
})

test('follows the same named imports in separate projects without leaking their implementation', t => {
  const { root, save, run } = fixture(t)
  const revision = (side, value) => {
    const file = save(side, local.replace('  state position', '  import { step } from "./step.jots"\n  state position')
      .replace('position += 1', 'position += step()'))
    writeFileSync(join(root,side,'step.jots'), 'import { amount } from "./data.jots"\nexport fn step() -> Int { amount }')
    writeFileSync(join(root,side,'data.jots'), 'export let amount = ' + value)
    return file
  }
  const pair = [revision('before',12341), revision('after',12342)]
  const report = run(...pair,'--json')
  const text = run(...pair)
  assert.equal(report.status,0,report.stderr)
  assert.equal(text.status,0,text.stderr)
  assert.match(text.stdout,/Dependency changed\s+let amount at data\.jots:1:/)
  assert.doesNotMatch(text.stdout + report.stdout,/1234[12]/)
  const {changes} = JSON.parse(report.stdout)
  assert.deepEqual(changes.map(c => [c.kind,c.after.target,c.dependencies[0].name]),[['dependency','advance','amount']])
  assert.deepEqual(JSON.parse(run(pair[1],pair[1],'--json').stdout).changes,[])
})

test('reviews JD in two import scopes, preserving labels, positions and aliases without printing data', t => {
  const { root, run } = fixture(t)
  function save(name,items,selector) {
    const dir = join(root,name)
    mkdirSync(dir)
    writeFileSync(join(dir,'tracks.jd'),'> tracks\n'+items)
    const entry = join(dir,'picker.jd')
    writeFileSync(entry,'>> import [db: "./tracks.jd"]\n>> picker\n  current: &db'+selector+'\n  next: &current\n')
    return entry
  }
  const a='  # PrivateOne [key: "hidden-value"]\n', b='  # PrivateTwo [key: "hidden-value"]\n'
  const one = save('one',a+b,'[0]')
  const two = save('two',b+a,'[0]')
  const text = run(one,two)
  assert.equal(text.status,0,text.stderr)
  assert.match(text.stdout,/Reference retargeted/)
  assert.doesNotMatch(text.stdout,/Private|hidden-value/)
  const report = run(one,two,'--json')
  assert.equal(report.status,0)
  assert.doesNotMatch(report.stdout,/Private|hidden-value/)
  assert.deepEqual(JSON.parse(report.stdout).references,{before:2,after:2,matched:2,retargeted:2,affected:0})
  const named = run(save('left',a+b,'.PrivateOne'),save('right',b+a,'.PrivateOne'),'--json')
  assert.deepEqual(JSON.parse(named.stdout).changes.map(c=>c.kind),['order'])
})

test('accepts JD object cycles, redacts errors and refuses mixed input and extra samples', t => {
  const { root, run,save } = fixture(t)
  const data=join(root,'tree.jd'), bad=join(root,'bad.jd')
  writeFileSync(data,'>> tree\n  # branch [loop: &branch]\n')
  writeFileSync(bad,'>> tree\n  secret: &unavailableSensitiveKey\n')
  assert.deepEqual(JSON.parse(run(data,data,'--json').stdout).changes,[])
  const failed=run(data,bad,'--json')
  assert.equal(failed.status,1)
  assert.doesNotMatch(failed.stdout+failed.stderr,/unavailableSensitiveKey|secret/)
  assert.deepEqual(JSON.parse(failed.stdout).diagnostics,[{side:'after',file:'bad.jd',line:2,code:'missing-target'}])
  const other=save('project',local)
  for (const args of [[data,other],[data,data,'--data',data],[data,join(root,'project','jotkit.jd')]]) {
    assert.equal(run(...args).status,2)
  }
})

test('lets CI require a complete comparison or deny changes independently', t => {
  const { root, run, save } = fixture(t)
  const first=save('first',local), second=save('second',local.replace('Next','More'))
  const missing=save('unnamed',local.replace('part="step" ',''))
  assert.equal(run(first,second,'--require-complete').status,0)
  const renamed=run(first,second,'--fail-on-change','--json')
  assert.equal(renamed.status,1)
  assert.equal(JSON.parse(renamed.stdout).changes[0].kind,'label')
  assert.equal(run(missing,missing,'--fail-on-change').status,0)
  assert.equal(run(missing,missing,'--require-complete').status,1)
  assert.equal(run(first,first,'--require-complete','--fail-on-change').status,0)
  assert.equal(run('--inspect',first,'--fail-on-change').status,2)
  const a=join(root,'a.jd'), b=join(root,'b.jd')
  writeFileSync(a,'| 1')
  writeFileSync(b,'| 2')
  assert.equal(run(a,b,'--fail-on-change').status,1)
  assert.equal(run(a,a,'--fail-on-change').status,0)
  assert.equal(run(a,b,'--require-complete').status,2)
})
