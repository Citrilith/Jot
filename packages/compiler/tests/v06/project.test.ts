import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterAll, describe, expect, it } from 'vitest'
import { compileProjectFile, resolveProject } from '../../src/project'

const root = mkdtempSync(join(tmpdir(), 'jot-project-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))
function file(name: string, source: string) {
  const path = join(root, name)
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, source)
  return path
}
const view = '>> document:\n  > text: Welcome <\n<<\n'

describe('local configuration', () => {
  it('leaves standalone files on the current edition and respects explicit opt-in', () => {
    const path = file('single.jot', view)
    expect(resolveProject(path)).toMatchObject({ edition: '0.5', profile: 'document', strict: false })
    expect(compileProjectFile(path).ir?.jotl).toBe('0.5')
    expect(compileProjectFile(path, { edition: '0.6' }).ir?.jotl).toBe('0.6')
    expect(compileProjectFile(path, { edition: '0.6', targetIR: '0.5' }).ir?.jotl).toBe('0.5')
    expect(compileProjectFile(path, { targetIR: '0.6' }).ir).toBeNull()
  })

  it('keeps document references passive and requires a template for computations', () => {
    const path = file('docs/Page.jot', view.replace('Welcome', '&title'))
    const settings = { edition: '0.6' as const }
    expect(compileProjectFile(path, settings).ir?.children[0]?.content).toEqual([{ sigil: '&', ref: 'title' }])
    const source = view.replace('Welcome', '{1 + 2}')
    expect(compileProjectFile(path, { ...settings, source }).diagnostics[0]?.code).toBe('profile-mismatch')
    expect(compileProjectFile(path, { ...settings, source, profile: 'template' }).ir?.children[0]?.content).toEqual(['3'])
  })

  it('resolves the nearest profile inside a project and traces its origin', () => {
    const config = file('app/jotkit.json', '{"edition":"0.6","profile":"local","strict":true}')
    const home = file('app/src/Home.jot', view)
    const override = file('app/templates/jot.config.json', '{"profile":"template"}')
    const welcome = file('app/templates/mail/Welcome.jot', view)
    const deeper = file('app/templates/mail/help/Guide.jot', view)
    file('app/templates/mail/help/jot.config.json', '{"profile":"document"}')
    expect(resolveProject(home)).toMatchObject({ profile: 'local', profileSource: config })
    expect(resolveProject(welcome)).toMatchObject({ edition: '0.6', profile: 'template', profileSource: override, strict: true })
    expect(resolveProject(deeper).profile).toBe('document')
    const nested = file('app/templates/other/start.jot', view)
    file('app/templates/other/jotkit.json', '{"edition":"0.6"}')
    expect(resolveProject(nested)).toMatchObject({ profile: 'document', strict: false })
    expect(compileProjectFile(welcome, { check: true, source: view.replace('Welcome', '&title') }).diagnostics[0]?.code).toBe('unknown-input')
  })

  it.each(['joss', 'jotstyle'])('checks shared .%s rules in local and server profiles with the same token policy and package boundary', suffix => {
    const dir = 'styles-' + suffix + '/'
    const path = file(dir + 'Home.jot', '>> style [from="./view/kit.' + suffix + '"]\n' +
      view.replace('text:', 'text [class="card"]:'))
    const sheet = file(dir + 'view/kit.' + suffix, '.card [color="#175395" pad=4px]')
    for (const profile of ['local', 'document', 'template']) {
      file(dir + 'jotkit.json', JSON.stringify({ edition:'0.6', profile, style:{ tokens:{colors:'require',spacing:'warn'} } }))
      const result = compileProjectFile(path, { check:true })
      expect(result.diagnostics.filter(d => d.file === sheet).map(d => d.severity)).toEqual(['error','warning'])
      expect(compileProjectFile(sheet, { check:true }).diagnostics).toEqual(result.diagnostics)
      const repaired = compileProjectFile(path, { check:true, buffer:file => file === sheet ? '.card [color=accent pad=sm]' : undefined })
      expect(repaired.diagnostics).toEqual([])
    }
    file(dir + 'view/jotkit.json', '{"edition":"0.6"}')
    expect(compileProjectFile(path, { check:true }).diagnostics[0]?.code).toBe('missing-style')
    for (const style of [null, 42, {tokens:{space:'warn'}}, {tokens:{colors:'wrong'}}, {tokens:[]}, {token:{}}]) {
      file(dir + 'jotkit.json', JSON.stringify({edition:'0.6',style}))
      expect(compileProjectFile(path).diagnostics[0]?.code).toBe('invalid-config')
    }
  })

  it('reports invalid configuration and requires an explicit edition', () => {
    const path = file('bad/Home.jot', view)
    for (const config of ['nope', '{}', '{"edition":"0.7"}', '{"edition":"0.6","strict":"true"}', '{"edition":"0.6","profile":"server"}']) {
      file('bad/jotkit.json', config)
      expect(compileProjectFile(path).diagnostics[0]).toMatchObject({ severity: 'error', code: 'invalid-config' })
    }
  })

  it('limits imports to .jots declarations in the same project, including through symlinks', () => {
    file('cart/jotkit.json', '{"edition":"0.6","profile":"template"}')
    const src = '>> props [from="../types.jots" type="Cart"]\n' + view.replace('Welcome', '&name')
    const path = file('cart/screens/Home.jot', src)
    const types = 'export type Cart = { name: String }'
    file('cart/types.jots', types)
    const outside = file('outside.jots', types)
    const input = { data: { name: 'Jane' } }
    expect(compileProjectFile(path, input).ir?.children[0]?.content).toEqual(['Jane'])
    symlinkSync(outside, join(root, 'cart/escaped.jots'))
    for (const from of ['../../outside.jots', '../escaped.jots', outside, 'https://example.org/a.jots']) {
      expect(compileProjectFile(path, { ...input, source: src.replace('../types.jots', from) }).ir).toBeNull()
    }
  })
})
