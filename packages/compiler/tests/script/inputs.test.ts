import { expect, it } from 'vitest'
import { compileExample, compileLocal, type ModuleOptions } from '../../src/jotscript'
import { outline } from '../../src/tooling/symbols'

function screen(inputs: string, code: string, body = '> text: &round <') {
  const props = inputs.startsWith('>>') ? inputs : `>> props:\n${inputs}\n<< props`
  const script = code ? `>> script:\n${code}\n<< script\n` : ''
  return `${props}\n${script}>> document:\n${body}\n<< document`
}

it('checks read-only root props in scripts, multi-root views, action parameters and the editor', () => {
  const source = screen('round: Int\nplayer: Player', `type Player = { id: Int, name:String }
state draft = ""
derive next = round + 1
action choose(p: Player) { draft = p.name }`, `> text: &player.name · &next <
> button [on.press=@choose(&player)]: Choose <`)
  const built = compileLocal(source)
  expect(built.diagnostics).toEqual([])
  expect(built.rust).toContain('fn replace_props(')
  expect(built.rust).toContain('struct ScreenInputs')
  expect(built.rust).toContain('self.inputs.v_round')
  expect(compileLocal(source, {checkOnly:true}).diagnostics).toEqual([])
  expect(compileExample(source).diagnostics[0]?.code).toBe('local-interface')
  const symbols = outline(source, {profile:'local'}).symbols
  expect(symbols.find(s => s.name === 'player')).toMatchObject({kind:'prop', detail:'player: Player'})
  expect(symbols.find(s => s.name === 'next')).toMatchObject({kind:'derive', value:'Int'})
})

it('shares record inputs by declaration identity, including nested values', () => {
  const text = `export type Player = { id: Int, name: String }
export type Board = { player: Player, round: Int, replay: (Int,Player)? }`
  const options: ModuleOptions = { filename:'main.jot',
    readScript: p => p === './board.jots' ? {file:'board.jots', source:text} : undefined }
  const source = screen('>> props [from="./board.jots" type="Board"]',
    'import { Player } from "./board.jots"\naction select(p: Player) {}',
    '> button [on.press=@select(&player)]: &round <')
  const result = compileLocal(source, options)
  expect(result.diagnostics).toEqual([])
  expect(result.dependencies).toEqual(['board.jots'])
  const props = outline(source, {...options,profile:'local'}).symbols.filter(s => s.kind === 'prop')
  expect(props.map(p => p.name)).toEqual(['player','round','replay'])
  expect(props[0]?.origin?.file).toBe('board.jots')
})

it('accepts a display-only root and keeps ordinary screens and lightweight previews independent', () => {
  const text = screen('round: Int', '')
  expect(compileLocal(text).diagnostics).toEqual([])
  expect(compileLocal('>> document:\n> text: Hi <\n<<').rust).not.toContain('ScreenInputs')
  expect(compileExample(text).program).toBeNull()
})

it.each([
  ['round: Int', 'action set() { round = 2 }', 'readonly-target'],
  ['round: Int', 'state counter = round'],
  ['round: Int', 'derive round = 1'],
  ['round: Int', 'action update(round: Int) {}'],
  ['round: Int', 'action update() { let round = 1 }'],
  ['round: Int', 'action round() {}'],
  ['round: Int\nround: String', ''],
  ['round: Result<Int, String>[]', ''],
  ['round: Problem', 'type Problem = { issue: Result<Unit, String> }'],
  ['round: (Unit, Int)', ''],
])('rejects mutable, ambiguous and non-data inputs with %s and %s', (props, code, diagnostic = 'script-type') => {
  const source = screen(props, code)
  for (const checkOnly of [true, false]) {
    const built = compileLocal(source, {checkOnly})
    expect(built.diagnostics[0]?.code).toBe(diagnostic)
    expect(built.rust).toBeNull()
  }
})

it('does not offer writable editor bindings for immutable inputs', () => {
  const source = screen('name: String', '', '!> field [label="Name" bind=&name]')
  expect(compileLocal(source).diagnostics.some(d => d.code === 'invalid-binding')).toBe(true)
})
