// The storefront example is the G1 target. Its committed IR (rendered by the
// Flutter goldens) and the generated Dart screen in the example app must match
// what the compiler produces now. Regenerate with:
//   node packages/compiler/dist/jotl.mjs compile examples/storefront/storefront.jot --target ir -o examples/storefront/storefront.ir.json
//   node packages/compiler/dist/jotl.mjs compile examples/storefront/storefront.jot --target flutter-dart \
//     -o flutter/jotl_flutter/example/lib/storefront.jot.dart
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { compileFileToIR } from '../../src/cli/v05'
import { dartString, irToDart } from '../../src/v05'

const repo = join(__dirname, '../../../..')
const source = join(repo, 'examples/storefront/storefront.jot')
const result = compileFileToIR(source)

describe('examples/storefront', () => {
  it('compiles without diagnostics', () => {
    expect(result.diagnostics).toEqual([])
    expect(result.ir).not.toBeNull()
  })

  it('matches the committed IR', () => {
    const committed = readFileSync(join(repo, 'examples/storefront/storefront.ir.json'), 'utf8')
    expect(JSON.stringify(result.ir, null, 2) + '\n').toBe(committed)
  })

  it('matches the generated Dart screen in the example app', () => {
    const committed = readFileSync(join(repo, 'flutter/jotl_flutter/example/lib/storefront.jot.dart'), 'utf8')
    expect(irToDart(result.ir!, { sourceName: source })).toBe(committed)
  })
})

describe('flutter-dart output', () => {
  const ir = compileFileToIR(source).ir!

  it('names the widget after the file', () => {
    const name = (file: string) => /class (\w+) extends/.exec(irToDart(ir, { sourceName: file }))![1]
    expect(name('screens/product-detail.jot')).toBe('ProductDetailView')
    expect(name('001-hello.jot')).toBe('Jotl001HelloView')
    expect(name('jotl.jot')).toBe('JotlScreenView')
    expect(name('---.jot')).toBe('ScreenView')
    expect(/const String (\w+) =/.exec(irToDart(ir, { sourceName: 'product-detail.jot' }))![1]).toBe('productDetailIr')
  })

  it('embeds the IR as a raw string, escaping only when it must', () => {
    expect(dartString('{"a": "$x \\\\ \'q\'"}')).toBe(`r'''\n{"a": "$x \\\\ 'q'"}\n'''`)
    const tricky = `{"t": "it''' $s \\\\"}`
    const literal = dartString(tricky)
    expect(literal).toBe(`'{"t": "it\\'\\'\\' \\$s \\\\\\\\"}'`)
  })
})
