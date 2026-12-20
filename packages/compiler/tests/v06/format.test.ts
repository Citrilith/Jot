import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { formatJot, splitNestedBlock } from '../../src/tooling'
import { compileToIR } from '../../src/v06'
import { SourceBuffer } from '../../src/tooling/source'
import { DiagnosticBag } from '../../src/v05/diagnostics'
import { parseFile } from '../../src/v05/parser'
import { SourceText } from '../../src/v05/source'

const view = (body: string) => '>> document:\n' + body + '\n<<'
function stable(source: string) {
  const first = formatJot(source)
  expect(first.diagnostics).toEqual([])
  expect(formatJot(first.source)).toEqual({ source: first.source, edits: [], diagnostics: [] })
  return first.source
}

describe('markup formatting', () => {
  it('formats real assignments only, keeping nested expressions, quoted values, comments and bare attributes', () => {
    const source = view('> button [on.press \t= @send("x = y") label = " a  = b " disabled]: 12 > 8 < % title = "keep"')
    expect(stable(source)).toBe(view('  > button [on.press=@send("x = y") label=" a  = b " disabled]: 12 > 8 < % title = "keep"'))
    expect(stable(view('> text: /> badge [data.a = "x = 4"]: A </ <'))).toContain('data.a="x = 4"')
    expect(stable(view('!> field [\n label^desktop \t =  "Large"\n]'))).toContain('label^desktop="Large"')
  })

  it('preserves BOM, Unicode positions, mixed line breaks, script, style and fenced literals', () => {
    const source = '\ufeff>> script [type = jot]:\r\n  state title = "🪐 = " \n<< script\r\n' +
      '>> style:\r\n.foo[data-x = a] { padding: 1px }\r\n<<\r\n' +
      '>> document:\r\n  ```jot\r\n  > x [a = b]\r\n  ```\r\n' +
      '  > text [data.q = "🌱" id = "x"]: A <\r<<'
    expect(stable(source)).toBe(source.replace('type = jot', 'type=jot').replace('data.q = "🌱" id = ', 'data.q="🌱" id='))
  })

  it('adds names only to complex blocks, preserving authored names and comments', () => {
    const body = '> section:\n> card.bordered:\n> heading.2: Score <\n<\n< % done'
    expect(stable(view(body))).toBe(view('  > section:\n    > card.bordered:\n      > heading.2: Score <\n    <\n  < section % done'))
    expect(stable(view(body.replace('\n<\n', '\n< card.bordered\n')))).toContain('< card.bordered')
    expect(stable(view('> :\n> card:\n  One\n<\n<'))).toMatch(/\n  <\n<<$/)
  })

  it.each([10, 11])('counts all %i lines and keeps single-line siblings compact', n => {
    const body = ['> card.flat:', ...Array<string>(n - 2).fill('> text: line <'), '<', '> card: Short <'].join('\n')
    const result = stable(view(body))
    expect(result.split('\n')[n]).toBe(n === 10 ? '  <' : '  < card')
    expect(result).toContain('> card: Short <')
    expect(compileToIR(result).ir).toEqual(compileToIR(view(body)).ir)
  })

  it('puts a trailing complex closer on its own line and keeps nested control flow stable', () => {
    const body = ['> section:', '~ if (&yes):', 'First', '~ else:', 'Second', '~<', 'Final < % tail'].join('\n')
    const result = stable(view(body))
    expect(result).toContain('    ~> if (&yes):\n      First\n    ~> else:\n      Second\n    <~\n    Final\n  < section % tail')
    for (const yes of [true, false]) {
      const before = compileToIR(view(body), { data: { yes } })
      expect(before.ir).not.toBeNull()
      expect(compileToIR(result, { data: { yes } }).ir).toEqual(before.ir)
    }
  })

  it('accepts tab indentation and can leave authored indentation alone', () => {
    const source = view(' > card:\n> text [id = "x"]: One <\n <')
    expect(formatJot(source, { indent: '\t' }).source).toBe(view('\t> card:\n\t\t> text [id="x"]: One <\n\t<'))
    expect(formatJot(source, { indent: false }).source).toBe(source.replace('id = ', 'id='))
  })

  it.each(['> card.bordered:\n< card.flat', '> section:\n< card', '!> field [name=]', '~ if (&ready):\nhello <\n~<'])(
    'keeps invalid structure unchanged and reports diagnostics for %s', body => {
      const source = view(body)
      const result = formatJot(source)
      expect(result.edits).toEqual([])
      expect(result.source).toBe(source)
      expect(result.diagnostics.some(d => d.severity === 'error')).toBe(true)
    })

  it('keeps the parsed meaning of the conformance corpus and every local example', () => {
    const ast = (text: string) => {
      const bag = new DiagnosticBag()
      const file = parseFile(new SourceText(text, '0.6'), bag)
      const keys = /^(span|tagSpan|keySpan|valueSpan|offset)$/
      return JSON.parse(JSON.stringify(file, (name, value) => keys.test(name) ? undefined : value))
    }
    let checked = 0
    for (const dir of ['../../conformance/cases', '../../conformance/v06', '../../jotkit/examples']) {
      for (const name of readdirSync(dir).filter(x => x.endsWith('.jot'))) {
        const source = readFileSync(join(dir, name), 'utf8')
        if (formatJot(source).diagnostics.length) continue
        const result = stable(source)
        expect(ast(result), name).toEqual(ast(source))
        checked++
      }
    }
    expect(checked).toBeGreaterThan(70)
  })
})

describe('nested block quick fix', () => {
  it.each(['> heading.2: Score <', '!> image [src="a" alt="home"]'])('splits one complete child %s', child => {
    const source = view('  > card: ' + child + ' < % keep').replaceAll('\n', '\r\n')
    const diagnostic = compileToIR(source).diagnostics.find(d => d.code === 'structural-in-text')!
    const edit = splitNestedBlock(source, diagnostic)!
    const result = new SourceBuffer(source).apply([edit])
    expect(result).toBe(view('  > card:\n    ' + child + '\n  < % keep').replaceAll('\n', '\r\n'))
    expect(compileToIR(result).ir?.children[0]?.children).toHaveLength(1)
  })

  it.each(['> text: 12 > 8 <', '> text: \\> literal <', '> card: > text: X <', '> card: > text: X < > text: Y < <',
    '> text: > text: Not a container < <', '> card: > unknown: A < <'])('avoids guesses on %s', body => {
    const source = view(body)
    expect(splitNestedBlock(source, { code: 'structural-in-text', line: 2, column: 9 })).toBeUndefined()
  })
})
