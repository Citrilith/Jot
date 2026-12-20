import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { SourceText } from '../../src/v05/source'
import { DiagnosticBag } from '../../src/v05/diagnostics'
import { parseFile } from '../../src/v05/parser'
import { parseModule, ScriptError } from '../../src/jotscript/syntax'
import { ScriptModel } from '../../src/jotscript/model'

const compile = (body: string) => new ScriptModel(parseModule(body))
it.each(['counter', 'profile', 'players'])('typechecks %s with the shared Jot parser', (name) => {
  const raw = readFileSync(new URL('../../../../jotkit/examples/' + name + '.jot', import.meta.url), 'utf8')
  const source = new SourceText(raw, '0.6')
  const bag = new DiagnosticBag()
  const file = parseFile(source, bag)
  expect(bag.items).toEqual([])
  const script = file.script!.body!
  const model = new ScriptModel(parseModule(script.source, source, script.offset))
  expect(model.rust('Ok(json!({}))', 'sample')).toContain('impl Model for Screen')
})

it('checks implicit Ok, explicit Err and propagation only at return sites', () => {
  const script = compile(`fn count(a: Int, b: Int) -> Result<Int, String> {
  if b > a { return Err("Too many") }
  a - b
}
fn forward(a: Int) -> Result<Int, String> { count(a, 2) }
fn through(a: Int) -> Result<Int, String> { try count(a, 2) }
fn recover() -> Int { count(1, 2) catch 0 }
fn nested(n: Int) -> Result<Int, String> { if n == 0 { Err("empty") } else { n } }`)
  const rust = script.rust('Ok(json!({}))', 'sample')
  expect(rust).toContain('return Err(String::from("Too many"));')
  expect(rust).toContain('Ok((p_a).wrapping_sub(p_b))')
  expect(rust).toContain('Ok((self.fn_count(p_a,2_i32))?)')
  expect(rust).not.toContain('Ok(self.fn_count(p_a,2_i32))')
})

it.each([
  'state n = 1\nfn change() { n = 2 }',
  'state n = 1\nderive d = n\naction nope() { d = 3 }',
  'state n = 1\naction change(n: Int) { n = 2 }',
  'action save() {}\nderive broken = save()',
  'state n: Bool = 1',
  'state n = 2147483648',
  'fn bad(a: Int) -> Bool { !a }',
  'fn bad() -> Int { if 0 { 1 } else { 0 } }',
  'fn bad() -> Int { try div(1, 0) }',
  'fn bad() -> Result<Int, String> { let x: Result<Int, String> = 1\n x }',
  'action bad() { div(1, 0); }',
  'fn bad(x: Int[]) -> Int { x.filter(v => v).length }',
  'state n: Int[] = [0, "1"]',
  'state item: Missing = 1',
  'type T = { name: String }\nstate row: T = { title: "missing" }',
  'state a = 1\nstate b = a',
  'state a = 1\nstate b = [0].map(x => a + x)',
])('rejects %s', body => expect(() => compile(body)).toThrow(ScriptError))

it('binds the declared error lazily and limits it to the catch block', () => {
  const declarations = `type Issue = { code: String }
fn parseIt(n: Int) -> Result<Int, Issue> {
  if n < 0 { return Err({ code:"negative" }) }
  n
}`
  const program = compile(declarations + `
fn value(n: Int) -> Int {
  parseIt(n) catch issue { issue.code.length }
}
fn status(n: Int) -> String {
  let parsed = parseIt(n) catch issue { return issue.code }
  toString(parsed)
}`)
  expect(program.rust('Ok(json!({}))','result')).toContain('Err(p_issue)')
  for (const invalid of [
    'fn f(n:Int) -> Int { parseIt(n) catch n { 0 } }',
    'fn f(n:Int) -> Int { parseIt(n) catch issue { issue.message } }',
    'fn f(n:Int) -> Int { parseIt(n) catch issue { issue.code } }',
    'fn f(n:Int) -> Int { let m = parseIt(n) catch issue { 0 }\n issue.code.length }',
    'fn f(n:Int) -> Int { n catch issue { 0 } }',
    'state issue = 1\nfn f(n:Int) -> Int { parseIt(n) catch issue { 0 } }',
  ]) expect(()=>compile(declarations+'\n'+invalid),invalid).toThrow(ScriptError)
})
