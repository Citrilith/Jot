import { expect, it } from 'vitest'
import { compileExample, compileLocal, type ModuleOptions } from '../../src/jotscript'
import { checkStyle, compileToIR, type IRNode, type StyleSettings } from '../../src/v06'
import { compileToIR as legacy } from '../../src/v05'

const sheet = (rules: string) => '>> style:\n' + rules + '\n<< style\n'
const doc = (body: string, rules = '') => (rules ? sheet(rules) : '') + '>> document:\n' + body + '\n<< document'
const at = (node: IRNode, width: number) => {
  const result = { ...node.attrs }
  for (const [k, list] of Object.entries(node.responsive ?? {})) {
    for (const item of list) if (width >= item.min) result[k] = item.value
  }
  return result
}
const score = 'color=accent fontSize=lg fontSize^tablet=xl fontWeight=bold'
const sample = (attrs: string, rules = '') => doc('> text [part="score" ' + attrs + ']: 9 <', rules)
const style: StyleSettings = { tokens: { colors: 'require', spacing: 'warn', radius: 'allow' } }

it('extracts inline styles losslessly for documents, templates, previews and local Rust', () => {
  const a = sample(score), b = sample('class="score"', '.score [' + score + ']')
  const expected = compileToIR(a)
  expect(expected.diagnostics).toEqual([])
  expect(expected).toEqual(compileToIR(b))
  expect(compileToIR(b, { data: {} })).toEqual(expected)
  expect(compileLocal(b).rust).toBeTruthy()
  expect(compileLocal(b)).toEqual(compileLocal(a))
  expect(compileExample(b)).toEqual(compileExample(a))
  expect(compileExample(b).program?.document).toMatchObject({ children: expected.ir!.children })
  expect(expected.ir).not.toHaveProperty('styles')
  const node = expected.ir!.children[0]!
  expect(at(node, 639)).toEqual({ part: 'score', color: 'accent', fontWeight: 'bold', fontSize: 'lg' })
  expect(at(node, 640)).toEqual({ ...at(node, 639), fontSize: 'xl' })
})

it('merges property by resolved width and class order, independent of rule order', () => {
  const rules = ['.panel [pad=md pad^tablet=lg gap=xs radius=lg]', '.compact [pad=xs pad^640px=sm]']
  for (const pair of [rules, [...rules].reverse()]) {
    for (const [attrs, base, tablet] of [
      ['class="panel compact"', 'xs', 'sm'], ['class="compact panel"', 'md', 'lg'],
      ['class="panel compact" pad=sm', 'sm', 'sm'], ['pad=sm class="compact panel" pad^640px=md', 'sm', 'md'],
    ]) {
      const result = compileToIR(doc('> card [' + attrs + ']: Item <', pair.join('\n')))
      expect(result.diagnostics).toEqual([])
      for (const w of [390, 639, 640, 1024]) expect(at(result.ir!.children[0]!, w)).toEqual({
        pad: w < 640 ? base : tablet, gap: 'xs', radius: 'lg',
      })
    }
  }
  const config = '>> config:\n  breakpoints {\n    tablet: 777px\n  }\n<<\n'
  const src = sample('class="score" fontSize^777px=md', '.score [fontSize^tablet=xl]')
  expect(compileToIR(config + src).ir!.children[0]!.responsive).toEqual({ fontSize: [{ min: 777, value: 'md' }] })
})

it('uses the original source location, checks unused rules and preserves attribute grammar', () => {
  const src = doc('> text: Fine <', '  % reusable\n  .item [\n    radius = lg\n    color = accnt\n  ]').replace(/\n/g, '\r\n')
  const result = compileLocal(src)
  expect(result.diagnostics).toEqual([expect.objectContaining({
    line: 5, column: 13, endColumn: 18, code: 'invalid-style-value', hint: expect.stringContaining('accent'),
  })])
  expect(compileLocal(src.replace('accnt', 'accent')).diagnostics).toEqual([])
})

it.each([
  ['pad=md pad=sm', 'duplicate-attribute'], ['gap^tablet=md gap^640px=12px', 'duplicate-attribute'],
  ['color=primari', 'invalid-style-value'], ['bg="#FFF"', 'invalid-style-value'],
  ['fontSize=0px', 'invalid-style-value'], ['fontWeight=lg', 'invalid-style-value'],
  ['radius=-1px', 'invalid-style-value'], ['color=&unsafe', 'invalid-style-value'],
  ['bg="url(https://bad)"', 'invalid-style-value'], ['color^palm=muted', 'unknown-breakpoint'],
  ['color^constructor=muted', 'unknown-breakpoint'],
])('rejects invalid inline and named styles %s', (attrs, code) => {
  for (const source of [sample(attrs), sample('class="rule"', '.rule [' + attrs + ']')]) {
    const result = compileExample(source)
    expect(result.program).toBeNull()
    expect(result.diagnostics.map(x => x.code)).toContain(code)
    expect(compileToIR(source).ir).toBeNull()
  }
})

it('keeps events and data outside styles and diagnoses misspellings and duplicates', () => {
  for (const attr of ['on.press=@go', 'aria.hidden', 'part="heading"', 'colur=muted', 'id="text"', 'bind=&state']) {
    expect(compileLocal(sample('color=primary', '.unused [' + attr + ']')).diagnostics[0]?.code).toBe('unknown-style-property')
  }
  expect(compileLocal(sample('colur=primary')).diagnostics[0]?.code).toBe('unknown-attribute')
  expect(compileLocal(sample('class="private"')).diagnostics[0]?.code).toBe('unknown-style')
  expect(compileLocal(sample('class="red"', '.red [color=danger]\n.red [color=accent]')).diagnostics[0]?.code).toBe('duplicate-style')
  expect(compileLocal(sample('class^tablet="red"', '.red [color=danger]')).diagnostics[0]?.code).toBe('not-responsive')
  expect(compileLocal(sample('color=accent', '.a [pad=sm] .b [gap=xs]')).rust).toBeNull()
})

it('checks literals independently of strictness and preserves explicit custom lengths', () => {
  const props = 'color=accent bg=surface pad=md gap=6px radius=12px fontSize=1.5rem'
  for (const source of [sample(props), sample('class="panel"', '.panel [' + props + ']')]) {
    const fields = compileToIR(source).ir?.children[0]?.attrs
    expect(fields).toMatchObject({ color: 'accent', gap: 6, radius: 12, fontSize: 24 })
    expect(compileLocal(source).diagnostics).toEqual([])
    for (const strict of [true, false]) {
      expect(compileToIR(source, { style, strict }).diagnostics).toEqual([
        expect.objectContaining({ code: 'style-token', severity: 'warning' }),
      ])
      const result = compileToIR(source.replace('accent', '"#175395"'), { style, strict })
      expect(result.ir).toBeNull()
      expect(result.diagnostics.map(d => d.severity)).toEqual(['error', 'warning'])
    }
    expect(compileLocal(source, { style }).rust).toBeTruthy()
    expect(compileLocal(source.replace('accent', '"#175395"'), { style }).rust).toBeNull()
  }
})

it('exposes only the declared parts of a built-in control with independent responsive values', () => {
  const src = doc('> drawer [label="Open" part.trigger="accent wide" part.title="accent"]:\n> text: Settings <\n< drawer',
    '.accent [color=accent pad=6px color^wide=muted color^tablet=brand]\n.wide [pad^tablet=lg]')
  const output = compileExample(src)
  expect(output.diagnostics).toEqual([])
  expect(output.program!.document).toMatchObject({ children: [{
    attrs: { label: 'Open' },
    parts: {
      trigger: { attrs: { color: 'accent', pad: 6 }, responsive: {
        color: [{ min: 640, value: 'brand' }, { min: 1440, value: 'muted' }], pad: [{ min: 640, value: 'lg' }],
      } },
      title: { attrs: { color: 'accent', pad: 6 } },
    },
  }] })
  expect(compileLocal(src).rust).toContain('"parts"')
  expect(compileLocal(src.replace('part.title', 'part.internal')).diagnostics[0]?.code).toBe('unknown-part')
  expect(compileLocal(src.replace('part.title', 'part.trigger')).diagnostics[0]?.code).toBe('duplicate-attribute')
  expect(compileLocal(src.replace('part.title', 'part.title^tablet')).diagnostics[0]?.code).toBe('not-responsive')
})

it('lets a drag source style its grip without exposing it on ordinary containers', () => {
  const sample = '>> script:\n  state item = "Map"\n  action move(name: String) { item = name }\n<< script\n' +
    doc('> flex [part.handle="accent" drag=&item aria.label=&item]:\n> text: &item <\n< flex\n> card [aria.label="Done" on.drop=@move]: Done <', '.accent [bg=brand color=onBrand radius=sm]')
  const result = compileExample(sample)
  expect(result.diagnostics).toEqual([])
  expect(result.program!.document).toMatchObject({ children: [{
    parts: { handle: { attrs: { bg: 'brand', color: 'onBrand', radius: 'sm' } } },
  }, { tag: 'card' }] })
  expect(compileLocal(sample.replace('drag=&item ', '')).diagnostics[0]?.code).toBe('unknown-part')
})

const player = doc('> text [part="score" class="points" color^tablet=primary]: Score <', '.points [color=muted fontSize=xl]')
const board = '>> script:\n  import Player from "./Player.jot"\n<<\n' + doc(
  '> flex:\n> Player [part.score="standard" forward.score="homeScore"]: <\n> Player: <\n< flex',
  '.standard [color=primary fontWeight=bold]')
const match = '>> script:\n  import Board from "./Board.jot"\n<<\n' + doc(
  '> Board [part.homeScore="highlight"]: <', '.highlight [color=accent color^640px=brand]')
function graph(child = player, wrapper = board): ModuleOptions {
  return {
    filename: './main.jot', readView(file) { return { file, source: file === './Player.jot' ? child : wrapper } },
  }
}
it('forwards part styles outward, keeps inline overrides and isolates each instance', () => {
  const result = compileLocal(match, graph())
  expect(result.diagnostics).toEqual([])
  const rust = result.rust!
  expect(rust).toContain('"accent"')
  expect(rust.match(/"bold"/g)).toHaveLength(1)
  expect(rust.match(/"muted"/g)).toHaveLength(1)
  expect(rust.match(/"primary"/g)).toHaveLength(2)
  expect(rust).not.toContain('"brand"')
  expect(compileLocal(match, graph(player.replace(' color^tablet=primary', ''))).rust).toContain('"brand"')
  const missing = compileLocal(match, graph(player, board.replace(' forward.score="homeScore"', '')))
  expect(missing.diagnostics[0]?.code).toBe('unknown-part')
  expect(compileLocal(match.replace('homeScore', 'score'), graph()).diagnostics[0]?.code).toBe('unknown-part')
  expect(compileLocal(match, graph(player.replace('class="points"', 'class="highlight"'))).diagnostics[0])
    .toMatchObject({ file: './Player.jot', code: 'unknown-style' })
})

it.each(['joss', 'jotstyle'])('shares .%s rules with precise diagnostics and a self-contained preview', suffix => {
  const file = './theme.' + suffix
  const source = '>> style [from="' + file + '"]\n' + sample('class="score"')
  const readStyle = (spec: string) => spec === file ? { file, source: '.score [' + score + ']' } : undefined
  expect(compileLocal(source, { readStyle }).dependencies).toEqual([file])
  expect(compileToIR(source, { readStyle })).toEqual(compileToIR(sample(score)))
  expect(compileLocal(source, { readStyle: () => ({ file, source: '.score [color=wrong]' }) }).diagnostics[0])
    .toMatchObject({ file, line: 1, code: 'invalid-style-value' })
  expect(compileExample(source).diagnostics[0]?.code).toBe('missing-style')
  expect(compileLocal(source.replace('./theme', '/theme'), { readStyle }).diagnostics[0]?.code).toBe('invalid-style-import')
})

it('checks an explicit Joss block, shorthand and legacy spelling with one grammar', () => {
  const page = sample('class="score"', '.score [' + score + ']')
  for (const scheme of ['joss', 'jot']) {
    const explicit = page.replace('>> style:', '>> style [type=' + scheme + ']:')
    expect(compileToIR(explicit)).toEqual(compileToIR(page))
    expect(compileLocal(explicit)).toEqual(compileLocal(page))
  }
})

it('checks Joss in isolation with the same settings and source positions as an imported file', () => {
  const filename = './theme.joss'
  const projectConfig = '>> config:\n  breakpoints {\n    kiosk: 712px\n  }\n<<\n'
  const rules = '% Demo\r\n.score [color="#175395" pad^kiosk=4px]'
  const result = checkStyle(rules, { filename, style, projectConfig })
  expect(result).toMatchObject([
    { file: filename, line: 2, code: 'style-token', severity: 'error' },
    { file: filename, line: 2, code: 'style-token', severity: 'warning' },
  ])
  const page = '>> style [from="./theme.joss"]\n' + sample('class="score"')
  expect(compileToIR(page, { style, projectConfig, readStyle: () => ({ file: filename, source: rules }) }).diagnostics)
    .toEqual(result)
  expect(checkStyle(rules, { projectConfig })).toEqual([])
  expect(checkStyle(rules)[0]?.code).toBe('unknown-breakpoint')
  expect(checkStyle('>> style [from="./other.joss"]')[0]?.code).toBe('invalid-style')
})

it('rejects other extensions and remote paths before calling the Joss loader', () => {
  const readStyle = () => { throw new Error('Unexpected read') }
  for (const path of ['./theme.jots', './theme.css', './theme.joss.js', './theme.joss?x', 'https://example.org/x.joss']) {
    const result = compileToIR('>> style [from="' + path + '"]\n' + sample(''), { readStyle })
    expect(result.diagnostics[0]).toMatchObject({ code:'invalid-style-import', message:expect.stringContaining('.joss') })
  }
})

it('preserves legacy CSS and refuses a lossy projection', () => {
  const css = '>> style [type=css]:\n.score { color: blue }\n<<\n' + doc('> text [class="score"]: Note <')
  expect(compileToIR(css, { targetIR: '0.5' })).toEqual(legacy(css))
  expect(compileToIR(css.replace(' [type=css]', '')).ir?.styles).toEqual(legacy(css).ir?.styles)
  const selector = css.replace(' [type=css]', '').replace('.score {', '.score[data-name=main] {')
  expect(compileToIR(selector).ir?.styles).toEqual(legacy(selector).ir?.styles)
  expect(compileToIR(doc('> text [color^tablet=accent]: 9 <'), { targetIR: '0.5' }).diagnostics[0]?.code).toBe('incompatible-target')
  expect(legacy(doc('> text [color=accent]: Welcome <')).ir).toBeNull()
})

it('carries a checked screen palette as metadata across document, Rust and preview', () => {
  for (const key of ['luma','ocean','juniper','sunset','iris','graphite']) {
    const source = '>> meta [theme='+key+']\n'+sample('color=accent')
    expect(compileToIR(source).ir?.meta).toEqual({theme:key})
    expect(compileExample(source).program?.document).toMatchObject({meta:{theme:key}})
    expect(compileLocal(source).rust).toContain('"'+key+'"')
    expect(compileToIR(source,{targetIR:'0.5'}).diagnostics.map(d=>d.code)).toContain('incompatible-target')
  }
  for (const bad of ['forest','1','true','&dynamic']) {
    expect(compileLocal('>> meta [theme='+bad+']\n'+sample('')).diagnostics.some(d=>d.code==='invalid-theme')).toBe(true)
  }
  expect(compileLocal('>> meta [theme=iris]\n>> meta [theme=sunset]\n'+sample('')).diagnostics.some(d=>d.code==='duplicate-attribute')).toBe(true)
})
