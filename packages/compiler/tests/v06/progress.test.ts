import { expect, it } from 'vitest'
import { compileTemplate, compileToIR } from '../../src/v06'
import { compileExample, compileLocal } from '../../src/jotscript'

const view = (attrs: string) => `>> document:\n  !> progress [${attrs}]\n<< document\n`

it('counts, fractional values and names reach a semantic 0.6 progress node', () => {
  const t = compileTemplate(view('aria.label="Release" value=&done max=&total'))
  expect(t.diagnostics).toEqual([])
  const data = { done: 1.5, total: 4 }
  expect(t.render(data).ir?.children[0]).toMatchObject({
    tag: 'progress', attrs: { value: 1.5, max: 4 }, aria: { label: 'Release' },
  })
  expect(t.render(data, { targetIR: '0.5' }).diagnostics).toContainEqual(expect.objectContaining({ code:'incompatible-target' }))
  for (const data of [{done:0,total:0},{done:3,total:2},{done:-1,total:3},{done:'one',total:2}]) {
    expect(t.render(data).ir).toBeNull()
  }
})

it.each(['value=1 max=2', 'aria.label=" " value=1 max=2', 'aria.label="x" max=1',
  'aria.label="x" value=1', 'aria.label="x" value=0 max=0', 'aria.label="x" value=4 max=2',
  'aria.label="x" value=2 max=3 on.press=@nav.back','aria.label="x" value=1 max=3 tablet.value=2',
])('rejects an inaccessible, invalid or responsive range %s', attrs => {
  expect(compileToIR(view(attrs)).ir).toBeNull()
})

it('checks dynamic progress in both app compilers', () => {
  const screen = (value: string) => `>> script [type=jot]:\n  state done = ${value}\n<< script\n` +
    view('aria.label="Release" value=&done max=3')
  expect(compileLocal(screen('2')).rust).not.toBeNull()
  expect(compileExample(screen('0.5')).program).not.toBeNull()
  expect(compileLocal(screen('true')).rust).toBeNull()
  expect(compileExample(screen('"two"')).program).toBeNull()
})
