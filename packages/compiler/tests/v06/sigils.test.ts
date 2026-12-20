import { describe, expect, it } from 'vitest'
import { compileTemplate, compileToIR } from '../../src/v06'
import { compileTemplate as legacyTemplate, compileToIR as legacy } from '../../src/v05'
import { checkModule, compileLocal } from '../../src/jotscript'
import { formatJot, migrateJot } from '../../src/tooling'

const view = (body: string) => '>> document:\n' + body + '\n<< document'
const comment = '%{ example\n<< document\n~> if (false):\n>> document:\n}%'

describe('0.6 control markers', () => {
  const conditional = view(`~>if (&ready):
  ~> for (&rows as $row, $index):
    > button [on.press=@choose($row.id, $index)]: $row.name <
  <~
~> else if (&error):
  > text: Trouble <
~> else:
  Loading
<~`)
  const input = { ready:true, rows:[{id:3,name:'Three'}, {id:4,name:'Four'}], error:false }
  const actions = { choose:['Int','Int'] }

  it('gives each chain one close and keeps loop keys, indices and typed action values', () => {
    const template = compileTemplate(conditional, { actions })
    expect(template.diagnostics).toEqual([])
    const rows = template.render(input).ir?.children
    expect(rows?.map(row => [row.attrs?.key, row.on?.press?.args])).toEqual([[3,[3,0]],[4,[4,1]]])
    for (const error of [true, false]) {
      expect(template.render({ ...input, ready:false, error }).ir?.children[0]?.content)
        .toEqual([error ? 'Trouble' : 'Loading'])
    }
    const old = conditional.replaceAll('~>', '~').replaceAll('<~', '~<')
    expect(compileTemplate(old, { actions }).render(input)).toEqual(template.render(input))
    expect(formatJot(old).source).toEqual(formatJot(conditional).source)
    expect(legacyTemplate(conditional).diagnostics.some(d => d.code === 'invalid-syntax')).toBe(true)
  })

  it('uses the real width of the prefix when highlighting an expression', () => {
    for (const marker of ['~', '~ ', '~>', '~> ', '~>\t  ']) {
      const prefix = '  ' + marker + 'if ('
      const result = compileTemplate(view(prefix + '&age + ):\nHi\n<~'))
      expect(result.diagnostics).toContainEqual(expect.objectContaining({
        code: 'invalid-expression', line: 2, column: prefix.length + 1, endColumn: prefix.length + 8,
      }))
    }
  })

  it.each([
    ['~> if (&ready):\nHi', 'unclosed-control', '<~'],
    ['~> if &ready:\nHi\n<~', 'invalid-syntax', '~> if'],
    ['~> else (true):\nHi\n<~', 'invalid-syntax', '~> else if'],
    ['~> for ($r in &rows):\nHi\n<~', 'invalid-syntax', '~> for'],
    ['~> boundary\nHi', 'invalid-syntax', '~> catch'],
    ['<~ trailing', 'invalid-syntax', '<~'],
  ])('suggests the edition spelling for %s', (body, code, marker) => {
    expect(compileTemplate(view(body)).diagnostics).toContainEqual(expect.objectContaining({
      code, hint: expect.stringContaining(marker),
    }))
    expect(formatJot(view(body)).edits).toEqual([])
  })

  it('escapes a literal old closer and never rewrites markers in code, quoted text or comments', () => {
    const old = '\ufeff>> document:\r\n  %{ ~ if &old ~< %}\r\n' +
      '  ~if (true):\n    <~ literal\r    > text [data.title="~< %{ %}"]: 50% off <\r\n' +
      '    ```jot\n~ if (true):\n~<\n%{ untouched %}\n    ```\r\n  ~<\n<< document'
    const result = migrateJot(old, { profile:'template' })
    expect(result.diagnostics).toEqual([])
    expect(result.ready).toBe(true)
    expect(result.source).toBe(old.replace('~< %}', '~< }%').replace('~if', '~> if')
      .replace('<~ literal', '\\<~ literal').replace('  ~<\n<<', '  <~\n<<'))
    expect(formatJot(result.source).edits).toEqual([])
    expect(compileTemplate(result.source).render({}).ir?.children)
      .toEqual(legacyTemplate(old).render({}).ir?.children)
  })
})

describe('mirrored block comments', () => {
  it('ignores structural-looking lines in all markup positions, including after a closer', () => {
    const source = [
      comment, '>> document: ' + comment, '> card: ' + comment, '~> if (true): ' + comment,
      '> text [' + comment, 'data.title="%{ literal %}"]: 50% off < ' + comment,
      '<~ ' + comment, '< card ' + comment, '<< document ' + comment,
    ].join('\n')
    const result = compileToIR(source, { data:{} })
    expect(result.diagnostics).toEqual([])
    const expected = compileToIR(view('> card:\n> text [data.title="%{ literal %}"]: 50% off <\n<'))
    expect(result.ir).toEqual(expected.ir)
    const old = source.replaceAll(comment, comment.replace('}%', '%}'))
    const first = formatJot(old)
    expect(first.diagnostics).toEqual([])
    expect(first.source).toBe(formatJot(source).source)
    expect(formatJot(first.source).edits).toEqual([])
  })

  it('looks through comments in config, styles, properties and action declarations', () => {
    const source = [
      '>> config:', 'breakpoints { ' + comment, ' large: 999px }', '<< config',
      '>> style:', comment.replace('example', '] {'), '.title [color=accent ' + comment + ']', '<< style',
      '>> props:', 'ready: Bool ' + comment, '<< props',
      '>> actions:', comment, 'choose(id: Int)', '<< actions',
      view('~> if (&ready):\n> button [class="title" on.press=@choose(7)]: Choose <\n<~'),
    ].join('\n')
    const template = compileTemplate(source, { strict:true })
    expect(template.diagnostics).toEqual([])
    const result = template.render({ ready:true })
    expect(result.ir?.breakpoints.large).toBe(999)
    expect(result.ir?.children[0]?.attrs?.color).toBe('accent')
    expect(result.ir?.children[0]?.on?.press?.args).toEqual([7])
    const formatted = formatJot(source.replaceAll('}%', '%}'))
    expect(formatted.diagnostics).toEqual([])
    expect(formatted.source).toBe(formatJot(source).source)
  })

  it('keeps script strings, line comments and imported declarations separate', () => {
    const script = [
      '>> script:', '// %{ not a block', '% line %{ ignored', 'state name = "%{keep %}" ' + comment,
      'action save() { name = "OK" }', '<< script', view('> button [on.press=@save]: &name <'),
    ].join('\n')
    expect(compileLocal(script).diagnostics).toEqual([])
    const formatted = formatJot(script.replace('}%', '%}'))
    expect(formatted.source).toBe(formatJot(script).source)
    expect(formatted.source).toContain('"%{keep %}"')
    const source = '>> props [from="./user.jots" type="User"]\n' + view('> text: &name <')
    const module = (code: string) => compileTemplate(source, { modules: { './user.jots': code } })
    expect(module(comment + '\nexport type User = { name:String }').diagnostics).toEqual([])
    expect(module('\n%{ missing').diagnostics[0]).toMatchObject({ file:'./user.jots', line:2, column:1 })
    expect(checkModule('%{ missing', {filename:'external.jots'})[0]).toMatchObject({code:'unclosed-comment'})
  })

  it('keeps keyframes, raw CSS comments, quoted delimiters and selector braces in legacy CSS', () => {
    for (const type of ['', ' [type=css]']) {
      const css = '/* %{\n<< example\n*/\n@keyframes x { 50%{color:red} }\n.a[data-x] {content:"%{ %}"}'
      const source = '>> style' + type + ':\n' + css + '\n<< style\n' + view('  Hi')
      expect(compileToIR(source).ir?.styles).toEqual([{ css }])
      expect(formatJot(source)).toEqual({ source, edits:[], diagnostics:[] })
    }
  })

  it('flags unclosed blocks using the selected edition and keeps 0.5 input pinned', () => {
    const source = view('  %{ example }%\n  Hi')
    expect(compileToIR(source).diagnostics).toEqual([])
    expect(legacy(source).diagnostics).toContainEqual(expect.objectContaining({
      code:'unclosed-comment', message:expect.stringContaining('%}'),
    }))
    const broken = source.replace('}%', '')
    expect(formatJot(broken)).toMatchObject({ source:broken, edits:[] })
    expect(compileToIR(broken).diagnostics).toContainEqual(expect.objectContaining({
      line:2, column:3, code:'unclosed-comment', message:expect.stringContaining('}%'),
    }))
  })

  it('refuses an ambiguous migration and separates the final percent from the new closer', () => {
    const unsafe = view('%{ hidden }%\n> text: Still hidden <\n%}\nHi')
    expect(migrateJot(unsafe)).toMatchObject({
      source:unsafe, ready:false, edits:[], diagnostics:[{ code:'review-comment' }],
    })
    const safe = view('%{ old 100%%}\nHi')
    expect(migrateJot(safe).source).toBe(view('%{ old 100% }%\nHi'))
    expect(formatJot(safe).source).toBe(view('%{ old 100% }%\n  Hi'))
  })

  it.each(['> card: %{ old\n> text: Kept <\n%}\n<', '> text: First < %{ old\n> text: Kept <\n%}'])(
    'preserves old single-line comments after structural markers in %s', body => {
      const old = view(body)
      const result = migrateJot(old)
      expect(result.ready).toBe(true)
      expect(result.source).toContain('% { old')
      expect(compileToIR(result.source).ir?.children).toEqual(legacy(old).ir?.children)
    })
})
