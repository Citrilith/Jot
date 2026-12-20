import { describe, expect, it } from 'vitest'
import { parseExpr as legacy, evaluate as evaluateLegacy } from '../../src/v05'
import { parseExpr, evaluate } from '../../src/v06'

const scope = { data: { n: 0, s: '', f: false, x: null, b: true, xs: [1, 2] }, locals: new Map() }
function run(source: string, data: unknown = scope.data) {
  const parsed = parseExpr(source)
  if (!parsed.ok) return parsed
  return evaluate(parsed.expr, { data, locals: scope.locals })
}

describe('Jot 0.6 expressions', () => {
  it.each([
    ['&n ?? 2', 0], ['&s ?? "name"', ''], ['&f ?? true', false],
    ['&x ?? 3', 3], ['&x ?? &x ?? 4', 4], ['&n ?? &absent', 0],
    ['&f && &absent', false], ['&b || &absent', true], ['&b ? 1 : &absent', 1],
    ['&b && !&f', true], ['1 + 2 * 3', 7], ['(1 + 2) * 3', 9],
    ['(4 - 1) / 2', 1.5], ['4--1', 5], ['-(&n + 1)', -1],
    ['8 % 3', 2], ['1 + 2 == 3', true], ['&x ?? 2 + 3', 5],
    ['&xs.length', 2], ['&xs.1 + &xs.0', 3],
  ])('%s', (expr, expected) => expect(run(String(expr))).toEqual({ ok: true, value: expected }))

  it.each(['&n && &b', '&b && &s', '&f || &n', '&s || &b', '&n ? 1 : 0', '!&xs',
    '&missing ?? 1', '1 / 0', '3 % 0', '"abc" + 1', '&b - 1', '2 < 3 < 4',
    'format(&s)', '&xs.filter(x => x)', '@go', '1 = 2', '&n++', '-"3"'])(
    'rejects %s', (expr) => expect(run(expr)).toMatchObject({ ok: false }),
  )

  it('counts graphemes, code points, code units and UTF-8 bytes independently', () => {
    for (const [name, counts] of [
      ['A🌊', [2, 2, 3, 5]],
      ['👩‍💻', [1, 3, 5, 11]],
      ['e\u0301', [1, 2, 2, 3]],
      ['🇵🇹', [1, 2, 4, 8]],
    ] as const) {
      const units = ['length', 'codePoints', 'utf16Length', 'byteLength']
      units.forEach((key, i) => expect(run('&name.' + key, { name })).toEqual({ ok: true, value: counts[i] }))
    }
    expect(run('&xs.codePoints')).toMatchObject({ ok: false })
    expect(run('&person.length', { person: { length: 7 } })).toEqual({ ok: true, value: 7 })
  })

  it('keeps the original language available in the same process', () => {
    for (const src of ['1 + 2', '&n ?? 1']) expect(legacy(src).ok).toBe(false)
    const parsed = legacy('&n || 1')
    expect(parsed.ok && evaluateLegacy(parsed.expr, scope)).toEqual({ ok: true, value: 1 })
    const ref = legacy('&s.length')
    expect(ref.ok && evaluateLegacy(ref.expr, { ...scope, data: { s: '👩‍💻' } })).toEqual({ ok: true, value: 5 })
  })
})
