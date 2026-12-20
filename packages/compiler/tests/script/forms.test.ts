import { expect, it } from 'vitest'
import { compileLocal } from '../../src/jotscript'
import { compileTemplate } from '../../src/v06'

const screen = (script: string, fields: string, on = '') =>
  `>> script:\n${script}\n<< script\n>> document:\n> form [${on}]:\n${fields}\n  > button [on.press=@form.submit]: Save <\n< form\n<< document`
const code = (script: string, fields: string, on = 'on.submit=@save') => compileLocal(screen(script, fields, on))

it('discovers a trailing submission record without shadowing a same-named app action', () => {
  const app = code('type Entry = { title: String, active: Bool }\naction submit(a: Int, e: Entry) {}',
    '!> field [name="title"]\n!> field [name="active" type=checkbox]', 'on.submit=@submit(1)')
  expect(app.diagnostics).toEqual([])
  expect(app.rust).toContain('"payload", (true).into()')
  expect(app.rust).toContain('"form.submit"')
  expect(code('action save() {}', '!> field [name="title"]').rust).toContain('"payload", (false).into()')
})

it.each([
  ['type Entry = { title: String }\naction save(e: Entry) {}', '!> field [name="other"]', 'missing from Entry'],
  ['type Entry = { title: String }\naction save(e: Entry) {}', '!> field [name="title" disabled]', 'never submits'],
  ['type Entry = { title: String }\naction save(e: Entry) {}', '!> field [name="title[]"]', 'list type'],
  ['type Entry = { title: Bool }\naction save(e: Entry) {}', '!> field [name="title"]', 'incompatible'],
  ['action save(x: String) {}', '!> field [name="x"]', 'expects 1 arguments'],
  ['action save() {}', '!> field [validate=missing]', 'pure function'],
  ['action check(x: String) {}\naction save() {}', '!> field [validate=check]', 'pure function'],
  ['fn check(x: String) -> Bool { true }\naction save() {}', '!> field [validate=check]', 'Validation'],
  ['fn check(x: Bool) -> Validation {}\naction save() {}', '!> field [validate=check]', 'incompatible'],
  ['action change(x: Bool) {}\naction save() {}', '!> field [on.input=@change]', 'incompatible'],
  ['state title = ""\naction save() {}', '!> field [type=checkbox bind=&title]', 'incompatible'],
  ['state items: Int[] = [1, 2]\naction save() {}', '!> field [type=radio options=&items]', 'strings or option records'],
  ['state items = ["A"]\naction save() {}', '!> field [type=radio options=&items option.value=k option.label=v]', 'strings or option records'],
  ['type Item = { value: Int, label: String }\nstate rows: Item[] = []\nstate s = ""\naction save() {}', '!> field [type=select options=&rows bind=&s]', 'incompatible'],
])('refuses an invalid local form involving %s', (script, fields, problem) => {
  const result = code(script, fields)
  expect(result.rust).toBeNull()
  expect(result.diagnostics.map(d => d.message).join(' ')).toContain(problem)
})

it('emits only the optional runtime features required by a field', () => {
  expect(code('action save() {}', '!> field [pattern="[a-z]+"]').features).toEqual(['patterns'])
  expect(code('action save() {}', '!> field [type=checkbox]').features).toEqual([])
})

it('allows an explicit named cancel handler and rejects recursive form dispatch', () => {
  const app = code('action cancel() {}', '> button [on.press=@form.cancel]: No <', 'on.cancel=@cancel')
  expect(app.diagnostics).toEqual([])
  expect(code('action save() {}', '!> field', 'on.cancel=@form.cancel').diagnostics.map(d => d.code)).toContain('form-context')
})

it('keeps executable validators out of remote templates', () => {
  const page = compileTemplate('>> document:\n!> field [name="title" validate=check]\n<<')
  expect(page.diagnostics.map(d => d.code)).toContain('profile-mismatch')
  expect(page.render({}).ir).toBeNull()
})

it('links pure validators returning structured errors and string operations', () => {
  const app = code(`type Issue = { reason: String }
fn check(x: String) -> Result<Unit, Issue> {
  if x.trim().toLowerCase().contains(" ") { return Err({ reason: "spaces" }) }
}
action save() {}`, '!> field [validate=check]')
  expect(app.diagnostics).toEqual([])
  expect(app.rust).toContain('Fault::new("custom",json!(e))')
})

const withRules = `state first = "someone"
state second = "someone else"
derive names = [first, second]
fn allowed(value: String, excluded: String[]) -> Validation {
  if excluded.some(item => value == item) { return Err("Already used.") }
}
action save() {}`
it('links a typed validator context without copying the policy into the view', () => {
  const result = code(withRules, '!> field [label="Name" validate=allowed validateWith=&names]')
  expect(result.diagnostics).toEqual([])
  expect(result.rust).toContain('"allowed@names" => self.fn_allowed(jotkit::decode(value)?, self.get_names())')
  expect(result.rust).not.toContain('validateWith')
  const other = code(withRules.replace('derive names', 'let other = ["Ada"]\nderive names'),
    '!> field [label="Name" validate=allowed validateWith=&names]\n!> field [label="Other" validate=allowed validateWith=&other]')
  expect(other.diagnostics).toEqual([])
  expect(other.rust).toContain('allowed@other')
  expect(other.rust).toContain('allowed@names')
})

it.each(['validate=allowed','validateWith=&names','validate=allowed validateWith=&first',
  'validate=allowed validateWith=names','validate=allowed validateWith=&names.length',
  'validate=allowed validateWith=&missing','validate="allowed@names"'])('rejects invalid validator context %s',attrs=>{
  const result = code(withRules, '!> field [label="Name" '+attrs+']')
  expect(result.rust).toBeNull()
  expect(result.diagnostics.some(d=>d.severity==='error')).toBe(true)
})

it('keeps contextual validators local to trusted models', () => {
  const remote = compileTemplate('>> document:\n!> field [label="Name" validateWith=&names]\n<<')
  expect(remote.diagnostics.some(d => d.code==='profile-mismatch')).toBe(true)
})
