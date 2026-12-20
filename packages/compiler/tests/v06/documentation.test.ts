import { expect, it } from 'vitest'
import { checkModule, compileLocal } from '../../src/jotscript'
import { compileTemplate } from '../../src/v06'
import { apiMarkdown, apiPage, docMarkdown, formatJot, outline } from '../../src/tooling'

const local = { profile: 'local' as const, filename: 'main.jot' }
const module = { ...local, filename: 'game.jots' }
const file = (body: string) => '>> script:\n' + body + '\n<< script\n>> document:\n  > text: Ready <\n<< document'

it('uses the same line, opaque block and documentation comments in Jot and JotScript', () => {
  const code = [
    '% regular',
    '%{ disabled',
    '<< script',
    '%% not a real function',
    'fn phantom() {}',
    '}%',
    'let url = "https://example.org/%%" // old script notation',
    '%% Increase a score by one.',
    '%% @param amount Starting score.',
    '%% @return New score.',
    '%% @example next(3)',
    'fn next(amount: Int) -> Int { amount + 1 }',
  ].join('\n')
  const source = '\uFEFF%% Puzzle board.\r\n' + file(code).replaceAll('\n', '\r\n')
  expect(checkModule(code, module)).toEqual([])
  expect(compileLocal(source, local).diagnostics).toEqual([])
  const info = outline(source, local)
  expect(info.documentation?.summary).toBe('Puzzle board.')
  expect(info.symbols.map((s) => s.name)).toEqual(['url', 'next'])
  expect(info.symbols[1]!.documentation).toEqual(outline(code, module).symbols[1]!.documentation)
  const page = apiPage('main.jot', info)
  expect(page.symbols[1]).toMatchObject({
    signature: 'fn next(amount: Int) -> Int',
    line: 14,
    documentation: { returns: 'New score.', examples: ['next(3)'] },
    children: [{ name: 'amount', kind: 'parameter', summary: 'Starting score.' }],
  })
  expect(apiMarkdown([page])).not.toContain('example.org')
  expect(formatJot(source).source).toContain('%% @param amount Starting score.')
})

it('never attaches a separated, trailing or blocked comment to the next declaration', () => {
  const code = [
    '%% forgotten',
    '',
    'let one = 1 %% trailing',
    'let two = 2',
    '%{ disabled',
    '%% hidden }%',
    'let three = 3',
    '%% Use %{ a block }% here.',
    'let four = 4',
  ].join('\n')
  for (const info of [outline(code, module), outline(file(code), local)]) {
    expect(info.symbols.map((s) => s.documentation?.summary)).toEqual([
      undefined,
      undefined,
      undefined,
      'Use %{ a block }% here.',
    ])
  }
})

it('documents the store above its lifetime and actions at the definition in another module', () => {
  const source = [
    '%% Game session.',
    '@session',
    'export store score {',
    '  %% Current score.',
    '  state points = 0',
    '  %% Reward a pair.',
    '  %% @param n Number to add.',
    '  action add(n: Int) { points += n }',
    '}',
  ].join('\n')
  expect(checkModule(source, module)).toEqual([])
  const own = apiPage('game.jots', outline(source, module))
  const store = own.symbols[0]!
  expect(store).toMatchObject({ summary: 'Game session.', kind: 'store', exported: true })
  expect(store.children[1]).toMatchObject({ summary: 'Reward a pair.', children: [{ summary: 'Number to add.' }] })
  const app = outline(file('import { score } from "./game.jots"\nstate turns = 0'), {
    ...local,
    readScript: () => ({ file: 'game.jots', source }),
  })
  expect(apiPage('main.jot', app).symbols.map((s) => s.name)).toEqual(['turns'])
  expect(apiPage('main.jot', app, true).symbols.find((s) => s.kind === 'store')?.children).toEqual(store.children)
})

it('includes typed fields, component inputs and event parameters, even without prose', () => {
  const source = [
    '%% Tile selector.',
    '%% @prop active Whether this is the chosen tile.',
    '>> props:',
    '  active: Bool',
    '<<',
    '>> script:',
    '  %% Submit a choice.',
    '  %% @param id Stable tile ID.',
    '  event choose(id: Int)',
    '<<',
    '>> document:',
    '  > button [on.press=@choose(2)]: Select <',
    '<<',
  ].join('\n')
  expect(compileLocal(source, { ...local, checkOnly: true }).diagnostics).toEqual([])
  const { symbols } = apiPage('Tile.jot', outline(source, local))
  expect(symbols[0]).toMatchObject({ signature: 'active: Bool', summary: 'Whether this is the chosen tile.' })
  expect(symbols[1]).toMatchObject({ kind: 'event', children: [{ kind: 'parameter', summary: 'Stable tile ID.' }] })
  const types = '%% @field value Points on the tile.\nexport type Tile = { id: Int, value: Int }'
  expect(checkModule(types, module)).toEqual([])
  expect(apiPage('game.jots', outline(types, module)).symbols[0]).toMatchObject({
    kind: 'record',
    children: [
      { kind: 'field', summary: '', signature: 'id: Int' },
      { kind: 'field', summary: 'Points on the tile.' },
    ],
  })
})

it('preserves the parameter names and explanations of template actions', () => {
  const source = [
    '>> props:',
    '  %% Number on the tile.',
    '  points: Int',
    '<<',
    '>> actions:',
    '  %% Pick a tile.',
    '  %% @param value The score to count.',
    '  choose(value: Int)',
    '<<',
    '>> document:',
    '  > button [on.press=@choose(&points)]: Choose <',
    '<<',
  ].join('\n')
  expect(compileTemplate(source, { profile: 'template' }).diagnostics).toEqual([])
  const page = apiPage('tile.jot', outline(source, { profile: 'template' }))
  expect(page.symbols[0]!.summary).toBe('Number on the tile.')
  expect(page.symbols[1]).toMatchObject({
    signature: 'choose(value: Int)',
    children: [{ summary: 'The score to count.' }],
  })
})

it('escapes hostile documentation in Markdown and never copies source bodies or initial values', () => {
  const source = [
    '%% [link](command:run) <img src="bad">',
    '%% @deprecated use a replacement',
    '%% @example ```',
    '%% still a code sample',
    '%% @example second()',
    'export let value = "SECRET"',
  ].join('\n')
  const info = outline(source, module)
  const page = apiPage('score.jots', info)
  expect(page.symbols[0]?.documentation?.examples).toHaveLength(2)
  expect(JSON.stringify(page)).not.toContain('SECRET')
  for (const doc of [docMarkdown(info.symbols[0]!), apiMarkdown([page])]) {
    expect(doc).not.toContain('](command:')
    expect(doc).not.toContain('<img')
    expect(doc).toContain('````jot')
    expect(doc).toContain('**Deprecated**')
  }
})
