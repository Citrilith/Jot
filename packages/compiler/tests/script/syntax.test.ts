import { it, expect } from 'vitest'
import { parseModule, ScriptError } from '../../src/jotscript/syntax'

it('preserves exact spans on declarations, string literals and actions', () => {
  const m = parseModule('% comment\nstate name = "A \\"wave\\" 🌊"\naction clear() { name = "" }')
  expect(m).toHaveLength(2)
  expect(m[0]).toMatchObject({ kind: 'state', name: 'name', value: { kind: 'string', value: 'A "wave" 🌊' } })
  expect(m[1]).toMatchObject({ kind: 'action', at: { line: 3, column: 8 } })
})

it('parses annotated records and chained expressions without a semicolon', () => {
  const source = `type T = { id: Int, name: String }
state data: T[] = []
fn ids(items: T[]) -> Int[] {
  items
    .filter(x => x.id > 0)
    .map(x => x.id)
}`
  const items = parseModule(source)
  expect(items.map(d => d.name)).toEqual(['T', 'data', 'ids'])
})

it.each(['state a = "broken', 'state a = a === 1', 'state bad = 1e10',
  'action x( {', 'state x = 1; unknown method', 'let x = 1 +', 'fn f() { 3', 'type Bad = {a: Int, a: Int}',
  'action a() { loop{} }', 'state b = 0 < 1 < 2', 'state class = \`hello\`'])(
  'rejects malformed script source %s', source => {
    expect(() => parseModule(source)).toThrow(ScriptError)
  })
