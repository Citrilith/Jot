import { expect, it } from 'vitest'
import { checkModule, compileLocal, type ModuleOptions } from '../../src/jotscript'

const ledger = `type Balance = { value: Int }
let initial = 3
fn double(value: Int) -> Int { value * 2 }

@app
export store score {
  state points: Int = initial
  derive doubled = double(points)
  derive summary: Balance = { value: points }
  action add(n: Int) { points += n }
}
@screen
export store local {
  state visible = true
  action toggle() { visible = !visible }
}`
const linked = (text = ledger, files: Record<string, string> = {}): ModuleOptions => {
  const read = (file: string) => {
    const source = file === './ledger.jots' ? text : files[file]
    return source === undefined ? undefined : { file, source }
  }
  return { filename: './main.jot', readScript: read, readView: read }
}
const page = (code = '', markup = '> text: &score.points · &score.doubled · &score.summary.value <') =>
  `>> script:\nimport { score } from "./ledger.jots"\n${code}\n<<\n>> document:\n${markup}\n<<`

it('checks store methods, private dependencies, derives and qualified action contracts', () => {
  expect(checkModule(ledger)).toEqual([])
  const source = page(`import { local } from "./ledger.jots"
derive count = score.points
action run(n: Int) {
  score.add(n)
  score.add(score.doubled)
  local.toggle()
}`, `> button [on.press=@score.add(&count)]: &score.doubled <
> button [on.press=@run(3)]: Run <
> button [on.press=@local.toggle]: &local.visible <`)
  const result = compileLocal(source, linked())
  expect(result.diagnostics).toEqual([])
  expect(result.actions).toEqual({ 'score.add': ['Int'], 'local.toggle': [], run: ['Int'] })
  expect(result.rust).toContain('struct Store_score')
  expect(result.rust).toContain('Screen::m0_fn_double(')
  expect(result.rust).toContain('#[serde(skip)] store_score:')
  expect(result.rust).toContain('self.store_score.act_add(')
  expect(result.rust).toContain('if mount == jotkit::Mount::Restore')
  expect(result.rust).not.toContain('"score.points" =>')
})

it('keeps account stores through screen changes and gates roots that mount them', () => {
  const module = ledger.replace('@app', '@session')
  expect(checkModule(module)).toEqual([])
  const result = compileLocal(page(), linked(module))
  expect(result.diagnostics).toEqual([])
  expect(result.rust).toContain('const REQUIRES_SESSION: bool = true')
  expect(result.rust).toContain('if mount != jotkit::Mount::Identity')
  expect(result.rust).toContain('#[serde(skip)] store_score:')
  const publicView = compileLocal(page(), linked())
  expect(publicView.rust).not.toContain('REQUIRES_SESSION')
})

it('inherits the session requirement from a mounted child', () => {
  const source = `>> script:\nimport Detail from "./Detail.jot"\n<<\n>> document:\n> Detail: <\n<<`
  const result = compileLocal(source, linked(ledger.replace('@app', '@session'), { './Detail.jot': page() }))
  expect(result.diagnostics).toEqual([])
  expect(result.rust).toContain('const REQUIRES_SESSION: bool = true')
})

it('shares a single store across separately imported children and supports a store-only child', () => {
  const files = {
    './First.jot': page(),
    './Next.jot': page('', '> button [on.press=@score.add(1)]: &score.points <'),
  }
  const code = page('import First from "./First.jot"\nimport Next from "./Next.jot"', '> First: <\n> Next: <')
  const source = code.replace('import { score } from "./ledger.jots"\n', '')
  const result = compileLocal(source, linked(ledger, files))
  expect(result.diagnostics).toEqual([])
  expect(result.rust?.match(/struct Store_score/g)).toHaveLength(1)
  expect(result.rust?.match(/"score\.add" =>/g)).toHaveLength(1)
  expect(result.rust).not.toContain('struct Store_local')
  expect(result.dependencies).toEqual(['./ledger.jots', './First.jot', './Next.jot'])
})

it.each([
  ['action write() { score.points = 3 }', 'member-write'],
  ['action write() { score = 3 }', 'script-type'],
  ['action write() { score.add("one") }', 'script-type'],
  ['fn read() { score.points }', 'script-type'],
  ['fn read() { [1].map(v => score.points) }', 'script-type'],
  ['state snapshot = score.points', 'script-type'],
  ['derive write = score.add(2)', 'script-type'],
  ['derive read = score.initial', 'script-type'],
  ['derive copy = score', 'script-type'],
  ['action alias(score: Int) {}', 'script-type'],
  ['action alias() { let score = 1 }', 'script-type'],
  ['@app\nexport store view { state a = 1 }', 'store-module'],
])('rejects an illegal store access or declaration in %s', (code, diagnostic) => {
  const result = compileLocal(page(code), linked())
  expect(result.diagnostics[0]?.code).toBe(diagnostic)
  expect(result.rust).toBeNull()
})

it.each([
  ['!> field [label="Value" bind=&score.points]', 'invalid-binding'],
  ['> button [on.press=@score.add("abc")]: Add <', 'type-mismatch'],
  ['> button [on.press=@score.remove]: Remove <', 'unknown-action'],
  ['> text: &score.initial <', 'unknown-member'],
  ['> text: &score.add <', 'unknown-member'],
])('checks store markup without leaking private members in %s', (markup, diagnostic) => {
  const result = compileLocal(page('', markup), linked())
  expect(result.diagnostics.map(d => d.code)).toContain(diagnostic)
  expect(result.rust).toBeNull()
})

it.each([
  ['export store test {}', 'store-scope'],
  ['@account export store test {}', 'store-scope'],
  ['@component export store test {}', 'store-scope'],
  ['@app store test {}', 'store-export'],
  ['@screen export store form {}', 'store-name'],
  ['@app export store nav {}', 'store-name'],
  ['@app export store test { state a = 0; action update() { missing = 3 } }', 'script-type'],
  ['@app export store test { derive a = 0; action update() { a = 3 } }', 'readonly-target'],
  ['@app export store test { state a = 0; state a = 2 }', 'script-type'],
  ['@screen export store test { fn launch() {} }', 'store-member'],
  ['@screen export store test { action launch() -> Int { 1 } }', 'script-type'],
])('checks module ownership in %s', (module, diagnostic) => {
  expect(checkModule(module)[0]?.code).toBe(diagnostic)
})

it('rejects an ambiguous qualified handler and forbids shared modules from retaining store instances', () => {
  const files = {
    './two.jots': '@app export store score { state points = 3 }',
    './Second.jot': page('', '> text: &score.points <').replace('ledger.jots', 'two.jots'),
  }
  const result = compileLocal(page('import Second from "./Second.jot"', '> Second: <'), linked(ledger, files))
  expect(result.diagnostics[0]).toMatchObject({ code: 'duplicate-store', file: './Second.jot' })
  expect(checkModule('import { score } from "./ledger.jots"', linked())[0]?.code).toBe('store-dependency')
})
