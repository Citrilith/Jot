import { readFileSync } from 'node:fs'
import { it, expect } from 'vitest'
import { compileLocal } from '../../src/jotscript'
import { compileTemplate } from '../../src/v06'
import { compileProjectFile } from '../../src/project'

const make = (script: string, body: string) => `>> script [type=jot]:\n${script}\n<< script\n>> document:\n${body}\n<< document`
it.each(['counter', 'players', 'pairs', 'profile', 'guests', 'registration', 'preferences'])('links %s locally and rejects the script as a remote template', name => {
  const path = '../../jotkit/examples/' + name + '.jot'
  const src = readFileSync(path, 'utf8')
  const result = compileLocal(src)
  expect(result.diagnostics).toEqual([])
  expect(result.rust).toContain('impl Model for Screen')
  expect(result.rust).not.toMatch(/[ \t]+$/m)
  expect(result.rust).toContain('jotkit::object([')
  expect(compileProjectFile(path, { check: true }).diagnostics).toEqual([])
  expect(compileTemplate(src).diagnostics.map(d => d.code)).toContain('unsupported-script')
})

it('preserves original coordinates for errors in the script and markup', () => {
  const result = compileLocal(make('state count = 0\naction clear() { count = "no" }', '> text: &count <'))
  expect(result.rust).toBeNull()
  expect(result.diagnostics[0]).toMatchObject({ line: 3, column: 26, code: 'script-type' })
  const ref = compileLocal(make('state count = 0', '> text: &missing <'))
  expect(ref.diagnostics[0]).toMatchObject({ line: 5, column: 9, code: 'unknown-input' })
})

it('links a pure collection operation directly inside markup', () => {
  const src = make('state scores: Int[] = [2, 3]', '> text: {&scores.filter(p => p > 2).length} <')
  const result = compileLocal(src)
  expect(result.diagnostics).toEqual([])
  expect(result.rust).toContain('.filter(')
  expect(compileTemplate('>> document:\n> text: {&scores.filter(p => p > 2).length} <\n<<').ok).toBe(false)
})

it.each([
  ['state n = 0', '> button [on.press=@typo]: Tap <'],
  ['action set(n: Int) {}', '> button [on.press=@set("1")]: Tap <'],
  ['action set(n: Int) {}', '> button [on.press=@set(2147483648)]: Tap <'],
  ['state s = "hi"\nderive x = s', '!> field [bind=&x]'],
  ['state s = 1', '!> field [bind=&s]'],
  ['state s = "hi"', '!> field [bind=&s value="both"]'],
  ['state data: Int[] = [1]', '~ for (&data as $x):\n > text: $x <\n~<'],
  ['state n = 0\naction change() { n = 1 }', '> text: {change()} <'],
  ['state n = 0', '> text: {&n = 4} <'],
  ['state n = 0', '> text: {$i} <'],
  ['state n = 0', '> text: {n} <'],
  ['state n = 0', '> text: {std::fs::read("file")} <'],
])('rejects an invalid screen with %s and %s', (script, body) => {
  const result = compileLocal(make(script, body))
  expect(result.rust).toBeNull()
  expect(result.diagnostics.some(d => d.severity === 'error')).toBe(true)
})

it('borrows strings in comparisons and keeps owned copies for writes', () => {
  const src = make(`state name = "Ada"
state saved = ""
derive ready = name != "" && "Z" > name
action save() { saved = name }`, `> button [on.press=@save disabled={!&ready}]: Save <`)
  const app = compileLocal(src)
  expect(app.diagnostics).toEqual([])
  expect(app.rust).toContain('(self.v_name).as_str()')
  expect(app.rust).not.toContain('String::from("Z")')
  expect(app.rust).toContain('self.v_saved = (self.v_name).clone()')
  expect(app.rust).not.toContain('-> () {')
  expect(app.rust).not.toContain('Value::Array(vec![json!("Save")])).into()')
})

it('derives literal defaults without turning an optional zero into null', () => {
  const pure = compileLocal(make('state count = 0\nstate title = ""\nstate busy = false\nstate code: Int? = null', '> text: &count <'))
  expect(pure.diagnostics).toEqual([])
  expect(pure.rust).toContain('#[derive(Default)]')
  const custom = compileLocal(make('state count: Int? = 0', '> text: &count <'))
  expect(custom.diagnostics).toEqual([])
  expect(custom.rust).toContain('v_count: Some(0_i32)')
})

it.each([
  ['fn reveal() -> Int { count }', 'effect-in-pure-context'],
  ['fn reveal() -> Int { double }', 'effect-in-pure-context'],
  ['fn reveal() -> Int[] { [1,2].map(n => n + count) }', 'effect-in-pure-context'],
  ['fn reveal() -> Int { if true { 1 } else { count } }', 'effect-in-pure-context'],
  ['let value = count', 'effect-in-pure-context'],
  ['action edit() { double = 2 }', 'readonly-target'],
  ['action edit() { div(count, 2); }', 'unhandled-result'],
  ['action edit() { let _ = div(count, 2) }', 'unhandled-result'],
])('S-04 rejects hidden state, derive writes and discarded failures in %s', (body, diagnostic) => {
  const source = make('state count = 1\nderive double = count + count\n'+body, '> text: &count <')
  for (const checkOnly of [false,true]) {
    const result = compileLocal(source,{checkOnly})
    expect(result.rust).toBeNull()
    expect(result.diagnostics[0]).toMatchObject({code:diagnostic,line:4,severity:'error'})
  }
})

it('permits pure reads of constants, parameters and immutable captures', () => {
  const source = make(`let base = 2
fn size(amount: Int) -> Int {
  let offsets = [1, 2, 3]
  offsets.map(n => n + amount + base).reduce((sum, n) => sum + n, 0)
}
state count = 0
derive value = size(count)`, '> text: &value <')
  expect(compileLocal(source).diagnostics).toEqual([])
  const prop = '>> props:\n  value: Int\n<< props\n' + make('fn leak() -> Int { value }', '> text: &value <')
  expect(compileLocal(prop).diagnostics[0]?.code).toBe('effect-in-pure-context')
})
