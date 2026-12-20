import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { compileLocal, type ModuleOptions } from '../../src/jotscript'
import { compileProjectFile } from '../../src/project'

function view(body: string, script = '', props = '') {
  const inputs = props.startsWith('>>') ? props + '\n' : props ? `>> props:\n${props}\n<< props\n` : ''
  return `${inputs}>> script [type=jot]:\n${script}\n<< script\n>> document:\n${body}\n<< document`
}
const button = view('> button [on.press=@change(&amount)]: &label <', 'event change(amount: Int)', 'label: String\namount: Int')
const tag = '> Step [label="Add" amount=1 on.change=@add($event.amount)]: <'
const source = 'import Step from "./Step.jot"\nstate total = 0\naction add(n: Int) { total += n }'
const page = view(tag, source)
function graph(files: Record<string, string> = {}): ModuleOptions {
  const all: Record<string, string> = { './main.jot': page, './Step.jot': button, ...files }
  const read = (path: string) => path in all ? { file: path, source: all[path]! } : undefined
  return { filename: './main.jot', readScript: read, readView: read }
}

it('offers a root layout to schema policy only when the snapshot owns all state', () => {
  const layout = (screen: string, files: Record<string, string> = {}) => {
    let called = false
    let seen: unknown
    const result = compileLocal(screen, { ...graph(files), schema(_, fields) { called = true; seen = fields; return 'dev' } })
    expect(result.diagnostics).toEqual([])
    expect(called).toBe(true)
    return seen
  }
  expect(layout(page)).toEqual({ cells: { total: 'Int' }, records: {} })
  expect(layout(view('> text: &label <', '', 'label: String'))).toBeUndefined()
  const local = view('> text: &clicks <', 'state clicks = 0')
  expect(layout(view('> Count: <', 'import Count from "./Count.jot"'), { './Count.jot': local })).toBeUndefined()
})

it('specializes repeated components with lexical inputs and optional listeners', () => {
  const result = compileLocal(view(tag + '\n' + tag.replace('amount=1', 'amount=-1').replace('Add', 'Remove') +
    '\n> Step [label="Read only" amount=8]: <', source), graph())
  expect(result.diagnostics).toEqual([])
  expect(result.dependencies).toEqual(['./Step.jot'])
  expect(result.actions).toEqual({ add: ['Int'] })
  expect(result.rust).toContain('String::from("Add")')
  expect(result.rust).toContain('String::from("Remove")')
  expect(result.rust?.match(/"action",json!\("add"\)/g)).toHaveLength(2)
  expect(result.rust).not.toContain('"change"')
})

it('checks standalone props, event types and unused imports without treating a component as an app', () => {
  const standalone = compileLocal(button, { checkOnly: true })
  expect(standalone.diagnostics).toEqual([])
  expect(standalone.rust).toBeNull()
  expect(compileLocal(button).diagnostics[0]?.code).toBe('local-interface')
  const invalid = button.replace('&amount', '&label')
  expect(compileLocal(invalid, { checkOnly: true }).diagnostics[0]?.code).toBe('type-mismatch')
  const unused = compileLocal(view('> text: unused <', source), graph({ './Step.jot': invalid }))
  expect(unused.rust).toBeNull()
  expect(unused.diagnostics[0]).toMatchObject({ file: './Step.jot', code: 'type-mismatch' })
})

it('checks nullable props and binds a nested event field to a parent action', () => {
  const type = 'export type Info = { amount: Int }\nexport type Args = { info: Info, label: String? }'
  const step = view('> button [on.press=@change(&info)]: {&label ?? "Add"} <',
    'import { Info } from "./data.jots"\nevent change(info: Info)', '>> props [from="./data.jots" type="Args"]')
  const app = view('> Step [info=&row on.change=@add($event.info.amount)]: <',
    'import { Info } from "./data.jots"\n' + source + '\nstate row: Info = { amount: 1 }')
  const result = compileLocal(app, graph({ './data.jots': type, './Step.jot': step }))
  expect(result.diagnostics).toEqual([])
  expect(result.rust).toContain('None::<String>')
  expect(result.dependencies).toEqual(['./data.jots', './Step.jot'])
})

it('compiles lexical component members without exporting private actions or capturing the root', () => {
  const body = view('> button [on.press=@add(2)]: {double(&total)} <',
    'state total = 0\nderive scale = total * amount\nlet start = 1\nfn double(n: Int) -> Int { n * 2 }\naction add(n: Int) { total += n }',
    'label: String\namount: Int')
  const local = tag.replace(' on.change=@add($event.amount)', '')
  const result = compileLocal(view(local+'\n'+local,source),graph({'./Step.jot':body}))
  expect(result.diagnostics).toEqual([])
  expect(result.actions).toEqual({add:['Int']})
  expect(result.rust).toContain('component_1.fn_double')
  expect(result.rust).toContain('component_2.fn_double')
  expect(result.rust).toContain('#[serde(skip)] locals: Locals')
  expect(result.rust).toContain('fn render_frame')
  const unused = compileLocal(view('> text: Hello <',source),graph({'./Step.jot':body}))
  expect(unused.diagnostics).toEqual([])
  expect(unused.rust).not.toContain('struct Locals')
})

it('preserves the row identity through a component with a component root', () => {
  const outer = view('> Step [label=&title amount=-1 on.change=@subtract($event.amount)]: <',
    'import Step from "./Step.jot"\nevent subtract(n: Int)', 'title: String')
  const board = view('~ for (&items as $row):\n> Outer [title=$row.title on.subtract=@adjust($row, $event.n)]: <\n~<',
    'import Outer from "./Outer.jot"\ntype Item = { id: String, title: String }\nstate items: Item[] = []\naction adjust(item: Item, amount: Int) {}')
  const result = compileLocal(board, graph({ './Outer.jot': outer }))
  expect(result.diagnostics).toEqual([])
  expect(result.rust).toContain('"key"')
  expect(result.rust).toContain('"adjust"')
  expect(result.rust).not.toContain('"Outer"')
  expect(compileLocal(board.replace('id: String, ', ''), graph({ './Outer.jot': outer })).diagnostics[0]?.message).toContain('explicit key')
  expect(compileLocal(board.replace('id: String, ', '').replace('[title=', '[key=$row.title title='), graph({ './Outer.jot': outer })).diagnostics).toEqual([])
})

it.each([
  ['amount=1', '', 'Missing input'],
  ['amount=1', 'amount="one"', 'Expected Int'],
  ['amount=1', 'nothing=1', 'Unknown input'],
  ['amount=1', 'amount=-2147483649', '32 bits'],
  ['amount=1', 'amount=1 amount=2', 'already set'],
  ['amount=1', 'amount=1 key=true', 'key'],
  ['change=@add', 'foo=@add', 'Unknown event'],
  ['$event.amount', '$event.n', 'Unknown event argument'],
  ['$event.amount', '', 'expects 1'],
  ['@add($event.amount)', 'add', 'Subscribe'],
  ['<\n<< document', 'content <\n<< document', 'empty component'],
  ['Step.jot', 'Missing.jot', 'Cannot resolve'],
  ['./Step.jot', 'https://example.com/Step.jot', 'relative .jot'],
  ['import Step', 'import step', 'uppercase'],
])('rejects a malformed invocation replacing %s with %s', (a, b, issue) => {
  const result = compileLocal(page.replace(a, b), graph())
  expect(result.rust).toBeNull()
  expect(result.diagnostics.map(d => d.message).join(' ')).toContain(issue)
})

it.each([
  [button.replace('&label', '&total'), 'unknown-input'],
  [button.replace('event change', 'type Member = { a: Int }\nevent change'), 'component-scope'],
  [button.replace('event change', 'action change() {}\nevent change'), 'script-type'],
  [button.replace('event change', 'state scratch = label\nevent change'), 'script-type'],
  [button.replace('event change', 'action write() { amount = 3 }\nevent change'), 'readonly-target'],
  [button.replace('label: String', 'label: Unknown'), 'script-type'],
  [button.replace('label: String', 'label: String\nlabel: Int'), 'script-type'],
  [button.replace('amount: Int\n<< props', 'amount: Result<Int, String>\n<< props'), 'script-type'],
  [button.replace('event change', 'import Root from "./main.jot"\nevent change'), 'import-cycle'],
  [button.replace('event change', 'import Step from "./Step.jot"\nevent change'), 'import-cycle'],
  [button.replace('<< document', '> text: Extra <\n<< document'), 'component-root'],
  [button.replace('on.press=', 'key=1 on.press='), 'script-type'],
  [button.replace('> button [on.press=@change(&amount)]: &label <', '!> field [label=&label]'), 'component-form'],
])('attributes an invalid child to its own source (%s)', (child, code) => {
  const result = compileLocal(page, graph({ './Step.jot': child }))
  expect(result.rust).toBeNull()
  expect(result.diagnostics).toContainEqual(expect.objectContaining({ code, file: './Step.jot' }))
})

it('retains diagnostics from a nested child and deduplicates repeated mounts', () => {
  const step = button.replace('event change', 'import Label from "./Label.jot"\nevent change')
    .replace('> button [on.press=@change(&amount)]: &label <', '> Label: <')
  const result = compileLocal(view(tag + '\n' + tag, source), graph({
    './Step.jot': step, './Label.jot': view('> text: &missing <'),
  }))
  expect(result.rust).toBeNull()
  expect(result.diagnostics).toHaveLength(1)
  expect(result.diagnostics[0]).toMatchObject({ file: './Label.jot', code: 'unknown-input' })
})

it('resolves child files and a transitive unsaved edit for the packaged Basket example', () => {
  const base = resolve('../../jotkit/examples')
  const child = resolve(base, 'basket/Adjust.jot')
  const root = resolve(base, 'basket.jot')
  for (const file of [root, child, resolve(base, 'basket/Quantity.jot')]) {
    expect(compileProjectFile(file, { check: true }).diagnostics).toEqual([])
  }
  const edit = readFileSync(child, 'utf8').replace('&amount)', '&unavailable)')
  expect(compileProjectFile(root, { check: true, buffer: file => file === child ? edit : undefined }).diagnostics[0])
    .toMatchObject({ file: child, code: 'unknown-input' })
})
