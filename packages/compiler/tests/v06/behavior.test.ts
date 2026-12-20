import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterAll, expect, it } from 'vitest'
import { compareBehavior, reviewProjectFile } from '../../src/project'

const root = mkdtempSync(join(tmpdir(), 'jot review '))
afterAll(() => rmSync(root, { recursive: true, force: true }))

function snapshot(source: string, profile = 'local') {
  const dir = mkdtempSync(join(root, 'revision-'))
  const file = join(dir, 'main.jot')
  writeFileSync(join(dir, 'jotkit.json'), JSON.stringify({ edition: '0.6', profile, strict: true }))
  writeFileSync(join(dir, 'commands.jots'), 'export declare action play(id: Int)')
  writeFileSync(file, source)
  return reviewProjectFile(file)
}

function compare(before: string, after: string, profile = 'local') {
  const a = snapshot(before, profile), b = snapshot(after, profile)
  expect([...a.diagnostics, ...b.diagnostics].filter(d => d.severity === 'error')).toEqual([])
  return compareBehavior(a, b)
}

const undo = '> button [part="undo" on.press=@undo]: Undo <'
const reset = '> button [part="reset" on.press=@confirm]: Clear <'
const mixer = `>> script:
  state volume = 1
  state previous = 2
  state prompt = false
  action undo() { volume = previous }
  action confirm() { prompt = true }
  action set(a: Int, b: Int) { volume = a }
  action change(n: Int) { volume = n }
<< script
>> document:
  CONTROL
<< document
`
const local = (control: string) => mixer.replace('CONTROL', () => control)
const playlist = `>> props:
  tracks: List<{ id: Int, alternate: Int, name: String }>
<< props
>> actions [from="./commands.jots"]
>> document:
  ~> for (&tracks as $t):
    > button [part="listen" aria.label=$t.name on.press=@play($t.id)]: Play <
    > button [part="sample" on.press=@play($t.alternate)]: Sample <
  <~
<< document
`

it('finds a valid Undo swap after movement without relying on labels, position or target', () => {
  const a = local(undo + '\n  ' + reset)
  const b = local(reset + '\n  ' + undo)
  expect(compare(a, b).changes).toEqual([])
  const report = compare(a, b.replace('@undo', '@confirm'))
  expect(report.status).toBe('compared')
  expect(report.matched).toBe(2)
  expect(report.changes).toMatchObject([{
    kind: 'action',
    before: { label: 'Undo', target: 'undo', event: 'press', writes: ['volume'], location: { line: 11 } },
    after: { label: 'Undo', target: 'confirm', writes: ['prompt'], location: { line: 12 } },
  }])
})

it('does not pair any member of a duplicated identity group', () => {
  const r = compare(local(undo), local(undo + '\n  ' + undo.replace('@undo', '@confirm')))
  expect(r.status).toBe('partial')
  expect(r.matched).toBe(0)
  expect(r.changes).toEqual([])
  expect(r.unmatched.map(u => u.reason)).toEqual(['ambiguous', 'ambiguous', 'ambiguous'])
})

it('keeps the owning part in scope and accounts for removals and additions', () => {
  const owner = (name: string) => '> flex [part="' + name + '"]:\n    ' + undo + '\n  < flex'
  const r = compare(local(owner('top') + '\n  ' + owner('bottom')), local(owner('bottom') + '\n  ' + reset))
  expect(r.matched).toBe(1)
  expect(r.changes.map(c => c.kind)).toEqual(['removed', 'added'])
})

it('compares an imported template signature, row references and an accessible name', () => {
  const b = playlist.replace('aria.label=$t.name', 'aria.label="Play"').replace('@play($t.id)', '@play($t.alternate)')
  const r = compare(playlist, b, 'template')
  expect(r.matched).toBe(2)
  expect(r.changes.map(c => c.kind)).toEqual(['arguments', 'binding'])
  expect(r.before.controls[0]).toMatchObject({
    resolution: 'host', accessibleName: '$t.name', arguments: [{ source: '$t.id', type: 'Int' }],
  })
  expect(r.after.controls[0]?.arguments).toEqual([{ source: '$t.alternate', type: 'Int' }])
})

it('leaves repeated buttons of the same kind ambiguous when their roles are missing', () => {
  const a = playlist.replace(/part="\w+" /g, '')
  const r = compare(a, a.replace('@play($t.id)', '@play(1)'), 'template')
  expect(r.status).toBe('partial')
  expect(r.changes).toEqual([])
  expect(r.unmatched.filter(u => u.reason === 'ambiguous')).toHaveLength(4)
})

it('blocks comparison on a rejected edit and keeps rejected source out of the report', () => {
  const b = playlist.replace('@play($t.id)', '@play("hidden-input")')
  const r = compareBehavior(snapshot(playlist, 'template'), snapshot(b, 'template'))
  expect(r.status).toBe('invalid')
  expect(r.changes).toEqual([])
  expect(r.after.diagnostics).toContainEqual(expect.objectContaining({ code: 'type-mismatch', file: 'main.jot' }))
  expect(JSON.stringify(r)).not.toContain('hidden-input')
})

it('tracks a parameter reorder even when all parameter types and writes stay the same', () => {
  const a = local(undo.replace('@undo', '@set(3, 5)'))
  const r = compare(a, a.replace('a: Int, b: Int', 'b: Int, a: Int'))
  expect(r.changes.map(c => c.kind)).toEqual(['implementation'])
})

it('compares dynamic labels privately and ignores whitespace inside an expression', () => {
  const a = local(undo.replace('Undo', '{if &prompt { "Withdraw" } else { "Revert" }}'))
  expect(compare(a, a.replace('if &prompt', 'if    &prompt')).changes).toEqual([])
  const r = compare(a, a.replace('Withdraw', 'Cancel'))
  expect(r.changes.map(c => c.kind)).toEqual(['label'])
  expect(JSON.stringify(r)).not.toMatch(/Withdraw|Revert|Cancel/)
})

it('reports controlled value changes and the implicit typed event parameter', () => {
  const a = local('!> pagination [part="page" pages=4 value=&volume on.change=@change]')
  const r = compare(a, a.replace('value=&volume', 'value=&previous'))
  expect(r.changes.map(c => c.kind)).toEqual(['binding'])
  expect(r.before.controls[0]).toMatchObject({
    arguments: [{ source: '$event', type: 'Int' }], bindings: ['value=&volume'],
  })
})

it('tracks the expression that computes a dynamic key', () => {
  const a = local(undo.replace('part=', 'key={&volume + 1} part='))
  const r = compare(a, a.replace('&volume + 1', '&previous + 1'))
  expect(r.changes.map(c => c.kind)).toEqual(['binding'])
})

it('detects changed branch conditions with unchanged reference names', () => {
  const a = local('~> if (&volume == 1):\n    ' + undo + '\n  <~')
  const r = compare(a, a.replace('== 1', '!= 1'))
  expect(r.changes.map(c => c.kind)).toEqual(['binding'])
})

it('refuses to compare reloaded reports that lack private comparison details', () => {
  const a = snapshot(local(undo))
  expect(() => compareBehavior(JSON.parse(JSON.stringify(a)), a)).toThrow(/original review snapshots/)
})
