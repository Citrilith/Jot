/** Expressions (RULEBOOK §17.4, D36): parsing, truthiness and evaluation. */
import { describe, expect, it } from 'vitest'
import { type Expr, evaluate, lookup, parseExpr, refsOf, truthy } from '../../src/v05/expr'

const parse = (source: string): Expr => {
  const r = parseExpr(source)
  if (!r.ok) throw new Error(`${source}: ${r.message}`)
  return r.expr
}

/** A compact, readable form of a parsed expression. */
const show = (e: Expr): string => {
  switch (e.kind) {
    case 'lit':
      return JSON.stringify(e.value)
    case 'ref':
      return `${e.sigil}${e.path.join('.')}`
    case 'not':
      return `!${show(e.operand)}`
    case 'binary':
      return `(${show(e.left)} ${e.op} ${show(e.right)})`
    case 'cond':
      return `(${show(e.test)} ? ${show(e.then)} : ${show(e.else)})`
  }
}

const run = (source: string, data: unknown = {}, locals: Record<string, unknown> = {}) =>
  evaluate(parse(source), { data, locals: new Map(Object.entries(locals)) })

const value = (source: string, data: unknown = {}, locals: Record<string, unknown> = {}) => {
  const r = run(source, data, locals)
  if (!r.ok) throw new Error(`${source}: ${r.message}`)
  return r.value
}

describe('parseExpr', () => {
  it.each([
    ['&a', '&a'],
    ['$item.tags.0', '$item.tags.0'],
    ['"text"', '"text"'],
    ["'single'", '"single"'],
    ['-2.5', '-2.5'],
    ['true', 'true'],
    ['null', 'null'],
    ['!&a', '!&a'],
    ['!!&a', '!!&a'],
    ['&a || &b && &c', '(&a || (&b && &c))'],
    ['(&a || &b) && &c', '((&a || &b) && &c)'],
    ['&a == 1 && &b != "x"', '((&a == 1) && (&b != "x"))'],
    ['!&a == &b', '(!&a == &b)'],
    ['&n >= 3 ? "many" : &n > 0 ? "some" : "none"', '((&n >= 3) ? "many" : ((&n > 0) ? "some" : "none"))'],
    ['&items.length > 0', '(&items.length > 0)'],
  ])('%s', (source, expected) => {
    expect(show(parse(source))).toBe(expected)
  })

  it.each([
    ['&count + 1', /Arithmetic/],
    ['&a * 2', /Arithmetic/],
    ['format(&price)', /Function calls/],
    ['&a = 1', /`=` is not an operator/],
    ['&a === 1', /==/],
    ['total', /`total` is not a reference/],
    ['@go', /Actions cannot/],
    ['&a < &b < &c', /cannot be chained/],
    ['&a ==', /ends too early/],
    ['(&a', /\)/],
    ['&a ? 1', /:/],
    ['', /./],
  ])('rejects %s', (source, message) => {
    const r = parseExpr(source)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.message).toMatch(message)
  })

  it('gives hints that point at the data loader', () => {
    const r = parseExpr('&count + 1')
    expect(!r.ok && r.hint).toMatch(/data loader/)
  })

  it('lists the references it uses', () => {
    expect(refsOf(parse('&a && ($b.c || !&d) ? &e : 1')).map((r) => `${r.sigil}${r.path.join('.')}`)).toEqual(['&a', '$b.c', '&d', '&e'])
  })
})

describe('truthy (D36)', () => {
  it.each([
    [false, false],
    [null, false],
    [undefined, false],
    [0, false],
    ['', false],
    [[], false],
    [true, true],
    [1, true],
    [-1, true],
    ['0', true],
    ['false', true],
    [[0], true],
    [{}, true],
  ])('%j → %s', (v, expected) => {
    expect(truthy(v)).toBe(expected)
  })
})

describe('evaluate', () => {
  const data = { user: { name: 'Ada', admin: false, note: null }, items: [{ title: 'Tote' }, { title: 'Apron' }], count: 3, empty: [] }

  it('reads data and loop variables', () => {
    expect(value('&user.name', data)).toBe('Ada')
    expect(value('&items.1.title', data)).toBe('Apron')
    expect(value('$p.title', data, { p: { title: 'Tote' } })).toBe('Tote')
    expect(value('$i', data, { i: 0 })).toBe(0)
  })

  it('has `length` on lists and text', () => {
    expect(value('&items.length', data)).toBe(2)
    expect(value('&user.name.length', data)).toBe(3)
    expect(value('&empty.length == 0', data)).toBe(true)
  })

  it('compares strictly', () => {
    expect(value('&count == 3', data)).toBe(true)
    expect(value('&count == "3"', data)).toBe(false)
    expect(value('&user.note == null', data)).toBe(true)
    expect(value('&user.name != "Ada"', data)).toBe(false)
    expect(value('&count >= 3 && &count < 4', data)).toBe(true)
    expect(value('"apple" < "banana"', data)).toBe(true)
  })

  it('returns the deciding value from && and || (a default for text)', () => {
    expect(value('&user.note || "No note"', data)).toBe('No note')
    expect(value('&user.name && &count', data)).toBe(3)
    expect(value('!&user.admin', data)).toBe(true)
  })

  it('evaluates only the branch it takes', () => {
    expect(value('&count > 0 ? &items.0.title : &missing', data)).toBe('Tote')
    expect(value('&user.admin && &missing', data)).toBe(false)
  })

  it('rejects comparing different kinds', () => {
    const r = run('&user.name < 3', data)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.message).toBe('`<` compares two numbers or two texts, not text and a number.')
  })

  it('reports a missing key with the closest name', () => {
    const r = run('&user.nmae', data)
    expect(r).toEqual({ ok: false, message: '`&user.nmae` is not in the data.', hint: 'Did you mean `name`?' })
  })

  it('reports reading through null, text and lists', () => {
    expect(run('&user.note.text', data)).toMatchObject({ ok: false, message: '`&user.note.text` cannot be read: `&user.note` is null.' })
    expect(run('&user.name.first', data)).toMatchObject({ ok: false, message: '`&user.name.first` is not in the data: `&user.name` is text.' })
    expect(run('&items.5', data)).toMatchObject({ ok: false, message: '`&items.5` is not in the data: `&items` has 2 items.' })
    expect(run('&empty.0', data)).toMatchObject({ ok: false, message: '`&empty.0` is not in the data: `&empty` is an empty list.' })
  })

  it('reports a loop variable that is not in scope', () => {
    expect(run('$p', data)).toMatchObject({ ok: false, message: '`$p` is not a loop variable here.' })
  })

  it('sees only the data’s own fields', () => {
    for (const path of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      expect(lookup({ data: {}, locals: new Map() }, '&', [path]).ok).toBe(false)
      expect(lookup({ data: { user: {} }, locals: new Map() }, '&', ['user', path]).ok).toBe(false)
    }
    expect(lookup({ data: ['a'], locals: new Map() }, '&', ['map']).ok).toBe(false)
    expect(lookup({ data: 'text', locals: new Map() }, '&', ['toUpperCase']).ok).toBe(false)
  })
})
