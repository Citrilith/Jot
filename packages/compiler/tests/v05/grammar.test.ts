/**
 * Unit tests for the v0.5 value grammars and inline text rules. The conformance
 * corpus covers whole documents; these pin down edge cases one value at a time.
 */
import { describe, expect, it } from 'vitest'
import type { Literal } from '../../src/v05/ast'
import { compileToIR } from '../../src/v05/index'
import { parseFill, parseFlowCols, parseFlowRows, parsePlacement, parseRatio, parseOptions, parseSpan, parseTracks } from '../../src/v05/layout'
import { classifyToken } from '../../src/v05/literals'

const str = (value: string): Literal => ({ type: 'string', value })
const num = (value: number): Literal => ({ type: 'number', value, raw: String(value) })
const ok = <T>(r: { ok: true; value: T } | { ok: false; message: string }): T => {
  if (!r.ok) throw new Error(r.message)
  return r.value
}

describe('literals (D26, RULEBOOK §12)', () => {
  it.each([
    ['true', { type: 'boolean', value: true }],
    ['29.99', { type: 'number', value: 29.99, raw: '29.99' }],
    ['-4', { type: 'number', value: -4, raw: '-4' }],
    ['12px', { type: 'length', px: 12, raw: '12px' }],
    ['1.5rem', { type: 'length', px: 24, raw: '1.5rem' }],
    ['5s', { type: 'duration', ms: 5000, raw: '5s' }],
    ['250ms', { type: 'duration', ms: 250, raw: '250ms' }],
    ['&user.name', { type: 'ref', sigil: '&', path: 'user.name' }],
    ['$product.id', { type: 'ref', sigil: '$', path: 'product.id' }],
    ['md', { type: 'ident', value: 'md' }],
  ])('%s', (raw, expected) => {
    expect(classifyToken(raw)).toMatchObject(expected)
  })

  it('reads actions with arguments', () => {
    const lit = classifyToken('@addToCart(42, "tote")')
    expect(lit).toMatchObject({ type: 'action', name: 'addToCart' })
    expect(lit.type === 'action' && lit.args).toEqual([
      { type: 'number', value: 42, raw: '42' },
      { type: 'string', value: 'tote' },
    ])
  })

  it('reads ranges', () => {
    expect(classifyToken('2->4')).toMatchObject({ type: 'range', from: { value: 2 }, to: { value: 4 } })
    expect(classifyToken('200px->400px')).toMatchObject({ type: 'range', from: { px: 200 }, to: { px: 400 } })
  })

  it('rejects other units', () => {
    expect(classifyToken('3em').type).toBe('invalid')
    expect(classifyToken('50%').type).toBe('invalid')
  })
})

describe('grid.fixed tracks (RULEBOOK §15.1, D8)', () => {
  it('integer shorthand is equal flex tracks', () => {
    expect(ok(parseTracks(num(3)))).toEqual([
      { kind: 'flex', factor: 1 },
      { kind: 'flex', factor: 1 },
      { kind: 'flex', factor: 1 },
    ])
  })

  it('every kind', () => {
    expect(ok(parseTracks(str('fixed 10px | fixed 1px->2px | flex | flex 3 | flex 10px->20px | auto | auto max 5rem')))).toEqual([
      { kind: 'fixed', size: 10 },
      { kind: 'fixed', min: 1, max: 2 },
      { kind: 'flex', factor: 1 },
      { kind: 'flex', factor: 3 },
      { kind: 'flex', factor: 1, min: 10, max: 20 },
      { kind: 'auto' },
      { kind: 'auto', max: 80 },
    ])
  })

  it('repetition applies to the track it follows', () => {
    expect(ok(parseTracks(str('fixed 60px | flex..2')))).toHaveLength(3)
    expect(ok(parseTracks(str('fixed 100px->500px..5')))).toHaveLength(5)
  })

  it.each(['fixed', 'fixed 1->2px', 'flex 0', 'flex -1', 'fixed 300px->100px', 'auto max', 'flex..0', 'stretch', '', 'fixed 10px |'])('rejects %j', (raw) => {
    expect(parseTracks(str(raw)).ok).toBe(false)
  })

  it('rejects zero columns', () => {
    expect(parseTracks(num(0)).ok).toBe(false)
  })
})

describe('grid.flow columns and rows (RULEBOOK §15.2, D8c, D8g)', () => {
  it.each([
    [num(4), { mode: 'count', max: 4 }],
    [str('4 250px'), { mode: 'count', max: 4, min: 250 }],
    [str('fit 250px'), { mode: 'fit', min: 250 }],
    [str('fit 250px->400px'), { mode: 'fit', min: 250, max: 400 }],
    [str('fit 250px max 4'), { mode: 'fit', min: 250, maxCount: 4 }],
  ])('%j', (lit, expected) => {
    expect(ok(parseFlowCols(lit))).toEqual(expected)
  })

  it.each([str('fit'), str('fit 250px max'), str('fit 400px->250px'), str('fixed 250px | flex'), num(0), num(2.5)])('rejects %j', (lit) => {
    expect(parseFlowCols(lit).ok).toBe(false)
  })

  it('rows are auto or fixed', () => {
    expect(ok(parseFlowRows(str('fixed 120px')))).toEqual({ mode: 'fixed', size: 120 })
    expect(ok(parseFlowRows({ type: 'ident', value: 'auto' }))).toEqual({ mode: 'auto' })
    expect(parseFlowRows(str('flex')).ok).toBe(false)
  })
})

describe('fill, placement, span, ratio, options', () => {
  it('fill (D8d)', () => {
    expect(ok(parseFill({ type: 'ident', value: 'viewport' }))).toEqual({ mode: 'viewport' })
    expect(ok(parseFill({ type: 'length', px: 600, raw: '600px' }))).toEqual({ mode: 'fixed', size: 600 })
    expect(ok(parseFill(classifyToken('200px->400px')))).toEqual({ mode: 'range', min: 200, max: 400 })
    expect(ok(parseFill(str('500px max')))).toEqual({ mode: 'max', max: 500 })
    expect(parseFill(classifyToken('400px->200px')).ok).toBe(false)
  })

  it('placement is 1-based and inclusive (D8f)', () => {
    expect(ok(parsePlacement(num(2)))).toEqual({ start: 2, end: 2 })
    expect(ok(parsePlacement(classifyToken('2->4')))).toEqual({ start: 2, end: 4 })
    expect(parsePlacement(num(0)).ok).toBe(false)
    expect(parsePlacement(classifyToken('3->1')).ok).toBe(false)
  })

  it('span', () => {
    expect(ok(parseSpan(num(2)))).toBe(2)
    expect(ok(parseSpan({ type: 'ident', value: 'full' }))).toBe('full')
    expect(ok(parseSpan(str('full')))).toBe('full')
    expect(parseSpan(num(0)).ok).toBe(false)
  })

  it('ratio', () => {
    expect(ok(parseRatio(str('16:9')))).toBeCloseTo(16 / 9)
    expect(ok(parseRatio(num(1.5)))).toBe(1.5)
    expect(parseRatio(str('16:0')).ok).toBe(false)
  })

  it('options', () => {
    expect(ok(parseOptions(str('Small | Medium | Large')))).toEqual(['Small', 'Medium', 'Large'])
    expect(parseOptions(str(' | ')).ok).toBe(false)
  })
})

/** Inline content of the first element of a one-line document. */
function inline(text: string): unknown {
  const r = compileToIR(`>> document:\n  > text: ${text} <\n<<`)
  expect(r.diagnostics).toEqual([])
  return r.ir?.children[0]?.content
}

describe('inline text (D19, D21, D29)', () => {
  it('collapses whitespace', () => {
    expect(inline('a    b')).toEqual(['a b'])
  })

  it('keeps sigils that follow word characters', () => {
    expect(inline('R&D, ada@example.com, $48 and snake_case_name')).toEqual(['R&D, ada@example.com, $48 and snake_case_name'])
  })

  it('reads references and actions', () => {
    expect(inline('Hi &user.name')).toEqual(['Hi ', { ref: 'user.name', sigil: '&' }])
    expect(inline('Run @go(1)')).toEqual(['Run ', { action: 'go', args: [1] }])
    expect(inline('{a + b}')).toEqual([{ expr: 'a + b' }])
  })

  it('emphasis needs non-space neighbours', () => {
    expect(inline('** not bold **')).toEqual(['** not bold **'])
    expect(inline('**bold**')).toEqual([{ tag: 'strong', content: ['bold'] }])
    expect(inline('_em_')).toEqual([{ tag: 'em', content: ['em'] }])
  })

  it('link shorthand', () => {
    expect(inline(`#'Docs'[url="/docs"]`)).toEqual([{ tag: 'link', attrs: { url: '/docs' }, content: ['Docs'] }])
  })

  it('escapes', () => {
    expect(inline('\\*\\*x\\*\\* \\& \\%')).toEqual(['**x** & %'])
  })
})
