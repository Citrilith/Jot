import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { compileFileToIR, findProjectConfig } from '../../src/cli/v05'

const root = mkdtempSync(join(tmpdir(), 'jotl-cli-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const write = (path: string, text: string): string => {
  const full = join(root, path)
  mkdirSync(join(full, '..'), { recursive: true })
  writeFileSync(full, text)
  return full
}

describe('project config discovery (D15)', () => {
  const config = write('app/jotl.config.jot', '>> config:\n  breakpoints {\n    phablet: 560px\n  }\n<<\n')
  const page = write('app/screens/home/page.jot', '>> document:\n  > flex [dir=col dir^phablet=row]:\n    > text: x <\n  <\n<< document\n')
  const lonely = write('elsewhere/page.jot', '>> document:\n  > flex [dir^phablet=row]:\n    > text: x <\n  <\n<< document\n')

  it('finds the nearest jotl.config.jot above the file', () => {
    expect(findProjectConfig(page)).toBe(config)
  })

  it('uses its breakpoints', () => {
    const r = compileFileToIR(page)
    expect(r.diagnostics).toEqual([])
    expect(r.ir?.breakpoints).toEqual({ phablet: 560 })
  })

  it('falls back to the defaults without one', () => {
    const r = compileFileToIR(lonely)
    expect(r.ir).toBeNull()
    expect(r.diagnostics.map((d) => d.code)).toEqual(['unknown-breakpoint'])
  })

  it('reports errors in the project config against that file', () => {
    write('bad/jotl.config.jot', '>> config:\n  breakpoints {\n    tablet: 40em\n  }\n<<\n')
    const p = write('bad/page.jot', '>> document:\n  > text: x <\n<< document\n')
    const r = compileFileToIR(p)
    expect(r.diagnostics.map((d) => [d.code, d.file?.endsWith('jotl.config.jot')])).toEqual([['invalid-config', true]])
  })
})

describe('templates from the CLI (D37)', () => {
  const page = write('tpl/page.jot', '>> document:\n  ~ for (&items as $item):\n    > text: $item.name <\n  ~<\n<< document\n')

  it('renders with --data', () => {
    const r = compileFileToIR(page, { data: { items: [{ name: 'Tote' }] } })
    expect(r.diagnostics).toEqual([])
    expect(r.ir?.children).toEqual([{ tag: 'text', variant: 'body', content: ['Tote'] }])
  })

  it('checks a template without data with --template', () => {
    expect(compileFileToIR(page, { template: true }).diagnostics).toEqual([])
    const bad = write('tpl/bad.jot', '>> document:\n  > text: $item.name <\n<< document\n')
    expect(compileFileToIR(bad, { template: true }).diagnostics.map((d) => d.code)).toEqual(['unknown-variable'])
  })

  it('reports control flow without data', () => {
    expect(compileFileToIR(page).diagnostics.map((d) => d.code)).toEqual(['needs-data'])
  })
})
