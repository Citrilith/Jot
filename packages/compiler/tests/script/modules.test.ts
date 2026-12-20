import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, expect, it } from 'vitest'
import { checkModule, compileLocal, type ModuleOptions } from '../../src/jotscript'
import { compileProjectFile, resolveProject, scriptSettings } from '../../src/project'
import { compileTemplate } from '../../src/v06'

function screen(script: string, body = '> text: OK <') {
  return `>> script [type=jot]:\n${script}\n<< script\n>> document:\n${body}\n<< document`
}
function graph(files: Record<string, string>): ModuleOptions {
  return { filename: 'main.jot', readScript: path => {
    const source = files[path]
    return source !== undefined ? { source, file: path } : undefined
  } }
}
const money = 'let suffix = " coins"\nexport fn format(n: Int) -> String { toString(n) + suffix }'
const totals = `import { format } from "./money.jots"
export type Row = { id: Int, n: Int }
export let maxRows = 9
export fn initial() -> Row[] { [{ id: 10, n: maxRows }] }
export fn total(rows: Row[]) -> String { format(rows.reduce((s, row) => s + row.n, 0)) }`
const options = graph({ './money.jots': money, './totals.jots': totals })

it('links explicit imports transitively, retains private helpers and emits a shared dependency once', () => {
  const page = screen(`import { Row, initial, total, maxRows } from "./totals.jots"
import { format } from "./money.jots"
state rows: Row[] = initial()
state count = maxRows
derive summary = total(rows)`, '> text: &summary {format(&count)} &maxRows <')
  const result = compileLocal(page, options)
  expect(result.diagnostics).toEqual([])
  expect(result.dependencies).toEqual(['./money.jots', './totals.jots'])
  expect(result.rust?.match(/fn m0_fn_format/g)).toHaveLength(1)
  expect(result.rust).toContain('Self::m1_fn_initial()')
  expect(result.rust).toContain('struct m1_Record_Row')
  expect(result.rust).not.toContain('./money.jots')
  expect(compileTemplate(page).diagnostics.map(d => d.code)).toContain('unsupported-script')
})

it('checks only explicit access across scopes including validators, constants and declaration privacy', () => {
  const modules = graph({
    './names.jots': 'let banned = "root"\nexport fn allowed(name: String) -> Validation { if name == banned { return Err("Taken") } }',
  })
  const page = screen('import { allowed } from "./names.jots"', '!> field [label="Name" validate=allowed]')
  expect(compileLocal(page, modules).rust).toContain('Self::m0_fn_allowed(jotkit::decode(value)?)')
  const bypass = screen('import { allowed } from "./names.jots"\nstate test = banned')
  expect(compileLocal(bypass, modules).diagnostics[0]?.message).toContain('Unknown value')
  const injected = screen('import { format } from "./money.jots"\nstate secret = "mine"')
  expect(compileLocal(injected, graph({ './money.jots': 'export fn format() -> String { secret }' })).diagnostics[0])
    .toMatchObject({ file: './money.jots', code: 'script-type' })
  expect(compileLocal(screen('import { maxRows } from "./totals.jots"\naction update() { maxRows = 2 }'), options)
    .diagnostics[0]?.message).toContain('not writable')
})

it.each([
  ['import { suffix } from "./money.jots"', 'missing-export'],
  ['import { format, format } from "./money.jots"', 'duplicate-import'],
  ['import { format } from "./money.jots"\nlet format = 5', 'script-type'],
  ['import { format } from "./missing.jots"', 'missing-module'],
  ['import {} from "./money.jots"', 'script-syntax'],
  ['import { format } from "./money.jot"', 'invalid-import'],
  ['import { f } from "https://example.com/a.jots"', 'invalid-import'],
  ['import { f } from "/a.jots"', 'invalid-import'],
  ['import { f } from "./a.jots?x.jots"', 'invalid-import'],
  ['import { f } from "./a\\\\b.jots"', 'invalid-import'],
  ['import { f } from "./a\\u0000b.jots"', 'invalid-import'],
  ['state a = 1\nimport { format } from "./money.jots"', 'script-syntax'],
])('reports a bad import before producing Rust for %s', (source, code) => {
  const result = compileLocal(screen(source), options)
  expect(result.rust).toBeNull()
  expect(result.diagnostics[0]?.code).toBe(code)
})

it('rejects cycles with the importing filename, and does not recurse through getter initializers', () => {
  const a = 'import { b } from "./b.jots"\nexport let a = b'
  const b = 'import { a } from "./a.jots"\nexport let b = a'
  expect(compileLocal(screen('import { a } from "./a.jots"'), graph({ './a.jots': a, './b.jots': b })).diagnostics[0])
    .toMatchObject({ file: './b.jots', code: 'import-cycle', line: 1 })
  expect(checkModule('export let x = get()\nfn get() -> Int { x }')[0]?.message).toContain('depends on itself')
  expect(compileLocal(screen('derive x = get()\nfn get() -> Int { x }')).diagnostics[0]?.message).toContain('depends on itself')
})

it('keeps separate private names and nominal record identities even across a diamond', () => {
  const source = 'type User = { id: Int }\nlet unit = 1\n'
  const modules = graph({
    './a.jots': source + 'export fn a() -> User { { id: unit } }',
    './b.jots': source + 'export fn b(user: User) -> Int { user.id + unit }',
  })
  const page = screen('import { a } from "./a.jots"\nimport { b } from "./b.jots"')
  expect(compileLocal(page, modules).rust).toContain('struct m1_Record_User')
  const mismatch = page.replace('<< script', 'derive x = b(a())\n<< script')
  expect(compileLocal(mismatch, modules).diagnostics[0]?.code).toBe('script-type')
})

it('checks shared files independently and preserves positions in transitive modules', () => {
  expect(checkModule(totals, options)).toEqual([])
  expect(checkModule('export state x = 0')[0]?.code).toBe('module-declaration')
  expect(checkModule('action add() {}')[0]?.code).toBe('module-declaration')
  const modules = graph({ './totals.jots': totals, './money.jots': '\ufeff% bad\r\nexport fn format(n: Int) -> String { n }\r\n' })
  expect(compileLocal(screen('import { total } from "./totals.jots"'), modules).diagnostics[0])
    .toMatchObject({ file: './money.jots', line: 2, code: 'script-type' })
})

const root = mkdtempSync(join(tmpdir(), 'jot-script-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))
function file(name: string, source: string) {
  const path = join(root, name)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, source)
  return path
}

it('resolves relative dependencies at their own locations, accepts unsaved inputs and limits file access', () => {
  file('app/jotkit.json', '{"edition":"0.6","profile":"local"}')
  const path = file('app/src/main.jot', screen('import { total } from "../lib/totals.jots"'))
  const module = file('app/lib/totals.jots', totals)
  const dependency = file('app/lib/money.jots', money)
  const foreign = file('outside.jots', money)
  file('app/sub/jotkit.json', '{"edition":"0.6","profile":"local"}')
  file('app/sub/money.jots', money)
  expect(compileProjectFile(path, { check: true }).diagnostics).toEqual([])
  expect(compileProjectFile(module, { check: true }).diagnostics).toEqual([])
  expect(compileProjectFile(path, { check: true, buffer: name => name === dependency ? 'export let format = 1' : undefined })
    .diagnostics[0]).toMatchObject({ file: module, code: 'script-type' })
  const project = resolveProject(path)
  const reader = scriptSettings(path, project).readScript!
  expect(reader('../../outside.jots')).toBeUndefined()
  expect(reader('../sub/money.jots')).toBeUndefined()
  if (process.platform !== 'win32') {
    symlinkSync(foreign, join(root, 'app/src/linked.jots'))
    symlinkSync(root, join(root, 'app/src/directory'))
    expect(reader('./linked.jots')).toBeUndefined()
    expect(reader('./directory/outside.jots')).toBeUndefined()
  }
})
