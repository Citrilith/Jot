import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { migrateJot } from '../../src/tooling'
import { compileToIR as current } from '../../src/v06'
import { compileToIR as legacy } from '../../src/v05'
import { previewDiff } from '../../src/cli/migrate'

const view = (body: string) => '>> document:\n' + body + '\n<<'
const submit = (attrs: string) => view('> form [on.submit=@save]:\n  > button [' + attrs + ']: Save <\n<')
const remote = { remote: true }

it('migrates only confirmed event names and preserves every remote argument and visual occurrence', () => {
  const original = '\ufeff' + view([
    '% @back',
    '> text: \\@back and `@reload` <',
    '> button [data.hint="@back" on.press=@back]: 🪐 <',
    '> button [on.press=@reload]: Reload <',
    '> button [on.press=@navigate("/cart")]: Cart <',
    '> button [on.press=@open("https://example.com")]: Home <',
    '> button [on.press=@post("/cart", "@back", 42, true)]: Post <',
    '> button [on.press=@backUp]: Backup <',
  ].join('\n')).replaceAll('\n', '\r\n')
  const plan = migrateJot(original, remote)
  expect(plan.diagnostics).toEqual([])
  expect(plan.targetDiagnostics.filter(d => d.severity === 'error')).toEqual([])
  expect(plan.ready).toBe(true)
  expect(plan.edits.map(e => e.newText)).toEqual(['@nav.back', '@screen.refresh', '@nav.push', '@system.open', '@server.post'])
  expect(plan.source).toContain('> text: \\@back and `@reload` <')
  expect(plan.source).toContain('on.press=@server.post("/cart", "@back", 42, true)')
  expect(plan.source).toContain('data.hint="@back"')
  expect(plan.source).toContain('on.press=@backUp')
  expect(plan.source).toContain('\ufeff>> document:\r\n% @back\r\n')
  const page = current(plan.source, { targetIR: '0.5' })
  expect(page.ir).not.toBeNull()
  expect(page.ir).toEqual(legacy(original).ir)
})

it('does not rename displayed inline actions as event handlers', () => {
  const source = view('> text: @back <')
  expect(migrateJot(source, remote)).toMatchObject({ edits: [], source, ready: false, diagnostics: [{ code: 'review-inline-action' }] })
})

it('leaves a host name ambiguous unless the old remote dispatcher was confirmed', () => {
  const source = view('> button [on.press=@back]: Back <')
  const result = migrateJot(source)
  expect(result.edits).toEqual([])
  expect(result.diagnostics).toContainEqual(expect.objectContaining({ code: 'review-dispatch', line: 2, column: 20 }))
  expect(result.ready).toBe(false)
  expect(migrateJot(source, { edition: '0.6', remote: true })).toMatchObject({ edits: [], ready: true, source })
  expect(migrateJot(view('> button [on.press=@nav.back]: Mine <'), remote).diagnostics[0]?.code).toBe('review-namespace')
})

it('presents the safe diff independently from each remaining issue', () => {
  const source = submit('type=submit on.press=@save').replace('>> document:', '>> document:\n> button [on.press=@back]: Go back <')
  const plan = migrateJot(source, remote)
  expect(plan.source).toBe(source.replace('@back', '@nav.back'))
  expect(plan.ready).toBe(false)
  expect(plan.diagnostics).toContainEqual(expect.objectContaining({ line: 4, code: 'review-submit-and-press' }))
  expect(plan.targetDiagnostics.some(d => d.severity === 'error')).toBe(true)
})

it('converts a plain submit in a real form and retains an ordinary press', () => {
  const plain = submit('type="submit"')
  const plan = migrateJot(plain)
  expect(plan.source).toBe(plain.replace('type="submit"', 'on.press=@form.submit'))
  expect(plan.ready).toBe(true)
  const ordinary = migrateJot(submit('type=button on.press=@save'))
  expect(ordinary.ready).toBe(true)
  expect(ordinary.source).toContain('on.press=@save')
  expect(ordinary.source).not.toContain('type=button')
  expect(migrateJot(submit('type=reset')).diagnostics.some(d => d.code === 'review-reset')).toBe(true)
  expect(migrateJot(view('> button [type=submit]: Orphan <')).diagnostics[0]?.code).toBe('review-submit')
})

it('keeps descriptions and source choices separate from the url alias', () => {
  const good = view('!> image [url="a" alt="Home"]\n> link [url="/cart"]: Cart <')
  expect(migrateJot(good)).toMatchObject({ ready: true, source: good.replace('url="a"', 'src="a"') })
  const missing = migrateJot(view('!> image [url="a" alt=""]'))
  expect(missing.source).toContain('src="a"')
  expect(missing.targetDiagnostics.some(d => d.code === 'image-description')).toBe(true)
  expect(missing.ready).toBe(false)
  const both = migrateJot(view('!> image [url="a" src="b" alt="Home"]'))
  expect(both.edits).toEqual([])
  expect(both.diagnostics[0]?.code).toBe('review-image-source')
})

it('marks truthiness, possible string length, list identity and field-name changes for review', () => {
  const source = view([
    '> text: {&count || 7} <',
    '~ if (&ok):',
    '  > text: {&name.length} <',
    '~<',
    '~ for (&users as $user):',
    '  > text: $user.name <',
    '~<',
    '> form [on.submit=@save]:',
    '  !> field [name="people[]" label="Name"]',
    '<',
  ].join('\n'))
  const plan = migrateJot(source, { profile: 'template' })
  expect(plan.diagnostics.map(d => d.code)).toEqual(['review-truthiness', 'review-truthiness', 'review-length', 'review-key', 'review-collection'])
  expect(plan.ready).toBe(false)
  expect(plan.source).toBe(source.replaceAll('~ ', '~> ').replaceAll('~<', '<~'))
  const compared = view('~ if (&count > 0 && &ready == true):\n> text: Ready <\n~<')
  expect(migrateJot(compared, { profile: 'template' }).ready).toBe(true)
})

it('rejects invalid old source and cannot change a view into executable local code', () => {
  const broken = view('> button [on.press=@back(42)]: Back <')
  const result = migrateJot(broken, remote)
  expect(result).toMatchObject({ edits: [], source: broken, ready: false })
  expect(result.diagnostics.some(d => d.severity === 'error')).toBe(true)
  expect(migrateJot(view('> text: X <'), { profile: 'local' }).ready).toBe(false)
})

it('preserves expression references when migrating existing conformance cases', () => {
  const file = readFileSync('../../conformance/cases/204-data-actions.jot', 'utf8')
  const plan = migrateJot(file, { profile: 'template', remote: true })
  expect(plan.edits.length).toBe(10)
  expect(plan.source).toContain('~> for (&products as $p, $i):')
  expect(plan.source).toContain('<~')
  expect(plan.source).toContain('on.press=@server.post("/cart/add", $p.id, $i)')
  expect(plan.diagnostics.some(d => d.code === 'review-key')).toBe(true)
})

it('keeps all non-adjacent groups and a missing final newline in the preview', () => {
  const original = 'a\nb\nc\nd\ne\nf\ng\nh\ni\nj'
  const source = original.replace('b', 'B').replace('j', 'J')
  expect(previewDiff({ path: '', original, source }, 'f.jot')).toBe(
    '--- a/f.jot\n+++ b/f.jot\n@@ -1,3 +1,3 @@\n a\n-b\n+B\n c\n' +
    '@@ -9,2 +9,2 @@\n i\n-j\n\\ No newline at end of file\n+J\n\\ No newline at end of file\n')
})
