import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import * as v05 from '../../src/v05'
import { compileTemplate, compileToIR } from '../../src/v06'

const fixture = (file: string) => readFileSync(new URL('../../../../conformance/v06/' + file, import.meta.url), 'utf8')
const screen = (body: string) => `>> document:\n  ${body}\n<< document\n`

it('renders the same source to the native wire format and a lossless legacy target', () => {
  const src = fixture('scoreboard.jot')
  const t = compileTemplate(src)
  expect(t.diagnostics).toEqual([])
  const data = JSON.parse(fixture('scoreboard.json'))
  expect(t.render(data, { targetIR: '0.5' }).ir).toEqual(JSON.parse(fixture('scoreboard.ir05.json')))
  const modern = t.render({ score: null })
  expect(modern.ir?.jotl).toBe('0.6')
  expect(modern.ir?.children[0]?.content).toEqual(['Score 10'])
  expect(modern.ir?.children[1]?.on?.press?.action).toBe('nav.back')
  expect(t.render({ score: '0' }).ir).toBeNull()
  expect(t.render({}).ir).toBeNull()
  expect(v05.compileToIR(src, { data }).ir).toBeNull()
})

it('keeps application actions separate from framework actions', () => {
  const src = screen('> button [on.press=@back]: App back <')
  const t = compileTemplate(src)
  expect(t.diagnostics).toMatchObject([{ code: 'unknown-action', severity: 'warning' }])
  expect(t.render({}).ir?.children[0]?.on?.press).toEqual({ action: 'back' })
  const rejected = t.render({}, { targetIR: '0.5' })
  expect(rejected.ir).toBeNull()
  expect(rejected.diagnostics.some(d => d.code === 'incompatible-target')).toBe(true)
  expect(compileTemplate(src, { strict: true }).ok).toBe(false)
  for (const action of ['nav.bak', 'nav.back(1)', 'nav.push("oops")', 'screen.refresh(1)']) {
    expect(compileTemplate(screen(`> button [on.press=@${action}]: Go <`)).ok).toBe(false)
  }
})

it('retains attribute source positions when whitespace is flexible', () => {
  const spaced = screen('> card [pad = sm gap=  md]:\n  <')
  expect(compileToIR(spaced).ir?.children[0]?.attrs).toEqual({ pad: 'sm', gap: 'md' })
  expect(v05.compileToIR(spaced).ir).toBeNull()
  const bad = compileToIR(screen('> card [pad = sm wrong = md]:\n  <'))
  expect(bad.diagnostics[0]).toMatchObject({ code: 'unknown-attribute', line: 2, column: 20, endColumn: 25 })
})

it('validates Bool for conditions and leaves unselected data reads lazy', () => {
  const t = compileTemplate(screen('~ if (&ok):\n    > text: &word <\n  ~<'))
  expect(t.render({ ok: 'true', word: 'sample' }).ir).toBeNull()
  expect(t.render({ ok: false }).ir?.children).toEqual([])
  expect(t.render({ ok: true, word: '&literal' }).ir?.children[0]?.content).toEqual(['&literal'])
})

it('keeps row identity and values typed, checks duplicates and permits another render after a failed one', () => {
  const t = compileTemplate(fixture('players.jot'))
  expect(t.diagnostics).toEqual([])
  const data = JSON.parse(fixture('players.json'))
  expect(t.render(data).ir?.children).toMatchObject([
    { attrs: { key: 0 }, content: ['1. Ada'], on: { press: { action: 'inspect', args: [0] } } },
    { attrs: { key: 1 }, content: ['2. Ben'], on: { press: { action: 'inspect', args: [1] } } },
  ])
  expect(t.render(data, { targetIR: '0.5' }).ir).toBeNull()
  expect(t.render({ players: [{ id: 0, name: 'A' }, { id: 0, name: 'B' }] }).ir).toBeNull()
  expect(t.render({ players: [] }).ir?.children[0]?.content).toEqual(['No players yet'])
})
