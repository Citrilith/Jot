import { expect, it } from 'vitest'
import { compareJotData, formatDataReview } from '../../src/tooling/data-review'
import { parseJotData } from '../../src/jotdata'

const a = '    # Night [level: 4]\n'
const b = '    # "Day One" [level: 4]\n'
const data = (items = a + b, source = '&mixes.Night') => `>> set
  > mixes
` + items + '  chosen: ' + source + '\n'
const diff = (one: string, two: string) => compareJotData({source:one},{source:two})

it('keeps a labelled selection through reorder, but notices a positional retarget with equal values', () => {
  const before = data()
  const after = data(b+a)
  expect(diff(before,after).changes.map(c => c.kind)).toEqual(['order'])
  const pair = [data(a+b, '&mixes[0]'),data(b+a, '&mixes[0]')] as const
  expect(parseJotData(pair[0]).project()).toEqual(parseJotData(pair[1]).project())
  const report = diff(...pair)
  expect(report.references).toEqual({before:1,after:1,matched:1,retargeted:1,affected:0})
  expect(report.changes).toMatchObject([{kind:'order'}, {kind:'retargeted',after:{selector:'position'}}])
})

it('distinguishes label text from an integer, and changes of selector from destination', () => {
  const rows = a + b.replace('"Day One"','0')
  const labelled = data(rows,'&mixes["0"]')
  expect(diff(labelled,data(rows,'&mixes[0]')).references.retargeted).toBe(1)
  const report = diff(labelled,data(rows,'&mixes[1]'))
  expect(report.references.retargeted).toBe(0)
  expect(report.changes).toMatchObject([{kind:'selector',before:{selector:'label'},after:{selector:'position'}}])
})

it('tracks equal scalar destinations through references, including forward aliases', () => {
  const doc = (rows: string) => data(rows,'&mixes[0]') +
    '  shown: &value\n  value: &chosen.level\n  title: &mixes.Night.level\n'
  const result = diff(doc(a+b),doc(b+a))
  expect(result.references).toMatchObject({matched:4,retargeted:3,affected:0})
  expect(result.changes.filter(c=>c.kind === 'retargeted').map(c=>c.after?.line)).toEqual([5,6,7])
})

it('follows aliases into a referenced object and propagates one change per consumer', () => {
  const old = data() + '  backup: &chosen\n  copy: &mixes.Night\n  other: &mixes["Day One"]\n'
  const report = diff(old,old.replace('level: 4','level: 9'))
  expect(report.references).toMatchObject({matched:4,retargeted:0,affected:3})
  expect(report.changes.map(c=>c.kind)).toEqual(['value','affected','affected','affected'])
})

it('accepts concrete cycles and propagates a change just once around a cycle', () => {
  const old = '>> tree\n  # a [next: &b]\n  # b [next: &a self: &b size: 8]\n'
  expect(diff(old,old).changes).toEqual([])
  const report = diff(old,old.replace('size: 8','size: 9'))
  expect(report.status).toBe('compared')
  expect(report.references.affected).toBe(3)
  expect(report.changes).toHaveLength(4)
})

it('reports moved fields and rejects loops with no concrete target or stale paths', () => {
  const old = '>> tree\n  # a [size: 1]\n  # b\n  shown: &a.size'
  const moved = '>> tree\n  # a\n  # b [size: 1]\n  shown: &b.size'
  expect(diff(old,moved).changes.map(c=>c.kind).sort()).toEqual(['added','removed','retargeted'])
  const report = diff(moved.replace('&b.size','&a.size'),'>> tree\n  a: &b\n  b: &a')
  expect(report.status).toBe('invalid')
  expect(report.changes).toEqual([])
  expect(report.diagnostics).toMatchObject([{side:'before',code:'missing-target'},{side:'after',code:'link-cycle'}])
})

it('handles an imported scalar root and a field name collision without revealing keys or values', () => {
  const revision = (val: string) => ({
    source:'>> import [lib: "./private/base.jd"]\n>> doc\n  __proto__: &lib\n  "secret-key": &__proto__',
    options:{files:{'private/base.jd':'| ' + val}},
  })
  const report = compareJotData(revision('null'),revision('"private-contents"'))
  expect(report.references.affected).toBe(2)
  expect(JSON.stringify(report) + formatDataReview(report)).not.toMatch(/private|secret|__proto__/)
  const root = { source:'>> import [lib: "./v.jd"]\n| &lib', options:{files:{'v.jd':'| null'}} }
  expect(compareJotData(root,root).changes).toEqual([])
  expect(compareJotData(root,{...root,options:{files:{'v.jd':'| 4'}}}).references.affected).toBe(1)
})

it('does not infer labels from id fields or use line numbers as identity', () => {
  const old = data('    # [id: a]\n    # [id: b]\n','&mixes[0]')
  expect(diff(old,'\n\n'+old).changes).toEqual([])
  const report = diff(old,old.replace('id: a','id: c'))
  expect(report.references).toMatchObject({affected:1,retargeted:0})
  expect(diff(old,old.replace('&mixes[0]','&mixes.a')).status).toBe('invalid')
})

it('compares each label relative to its list and ignores display names and object property order', () => {
  const before = '>> before\n  > a\n    # Night [x: 1 y: 2]\n  > b\n    # Night [x: 1 y: 2]\n  pick: &a.Night'
  const reordered = before.replace('before','after').replace('x: 1 y: 2','y: 2 x: 1')
  expect(diff(before,reordered).changes).toEqual([])
  expect(diff(before,reordered.replace('&a.Night','&b.Night')).references.retargeted).toBe(1)
})
