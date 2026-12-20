import { afterAll, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { compareBehavior, compareRendered, reviewProjectFile } from '../../src/project'
import { compileTemplate, type IRAction, type IRNode, type Span } from '../../src/v06'

const root = mkdtempSync(join(tmpdir(), 'jot instances '))
afterAll(() => rmSync(root, { recursive: true, force: true }))
writeFileSync(join(root, 'jotkit.jd'), '>> jotkit [edition: "0.6" profile: template strict: true]')

const page = `>> props:
  albums: List<{ id: Int, title: String }>
<< props
>> actions:
  play(id: Int)
  info()
<< actions
>> document:
  ~> for (&albums as $a):
    > card [on.press=@play($a.id) aria.label=$a.title]:
      > button [on.press=@play($a.id)]: Play <
    < card
  <~
<< document
`
const albums = [0, 7, 9, 15].map(id => ({id, title: 'private-' + id}))

function review(source: string, rows = albums) {
  const input = join(root, 'screen.jot'), dataFile = join(root, 'albums.json')
  writeFileSync(input, source)
  writeFileSync(dataFile, JSON.stringify({albums: rows}))
  return reviewProjectFile(input, {dataFile})
}

it('maps a constant target to the three affected rows and preserves same-typed source arguments', () => {
  const report = compareBehavior(review(page), review(page.replace('@play($a.id)', '@play(0)')))
  expect(report.status).toBe('compared')
  expect(report.changes).toMatchObject([{
    kind: 'arguments', before: { arguments: [{source: '$a.id', type: 'Int'}] },
    after: { arguments: [{source: '0', type: 'Int'}] },
  }])
  expect(report.rendered).toMatchObject({matched: 8, retargetedRows: 3, unmatched: []})
  expect(report.rendered?.changes).toEqual([2, 3, 4].map(row => expect.objectContaining({
    kinds: ['arguments'], after: expect.objectContaining({ tag: 'card', rows: [row], keyTypes: ['Int'],
      location: expect.objectContaining({line: 10}) }),
  })))
  expect(JSON.stringify(report)).not.toContain('private-')
})

it('counts two agreeing but changed destinations separately, and each row once', () => {
  const r = compareBehavior(review(page), review(page.replaceAll('@play($a.id)', '@play(0)')))
  expect(r.rendered?.retargetedRows).toBe(3)
  expect(r.rendered?.changes.map(c => c.after?.tag)).toEqual(['card', 'button', 'card', 'button', 'card', 'button'])
})

it('ignores reordering and permits a distinct nested action with no destination rule', () => {
  const info = page.replace('button [on.press=@play($a.id)]: Play', 'button [on.press=@info]: Details')
  const r = compareBehavior(review(info), review(info, [...albums].reverse()))
  expect(r.changes).toEqual([])
  expect(r.rendered).toEqual({matched: 8, changes: [], retargetedRows: 0, unmatched: []})
})

it('separates a rendered accessible name edit from an action change and handles insertions', () => {
  const modified = [{ id: 7, title: 'hidden name' }, ...albums.slice(2), {id: 10, title: 'new'}]
  const r = compareBehavior(review(page), review(page, modified))
  expect(r.changes).toEqual([])
  expect(r.rendered?.retargetedRows).toBe(0)
  expect(r.rendered?.changes.map(c => c.kinds)).toEqual([['removed'], ['removed'], ['accessible-name'], ['added'], ['added']])
  expect(JSON.stringify(r)).not.toContain('hidden name')
})

it('leaves no metadata in IR and skips rendered claims for rejected or absent data', () => {
  const t = compileTemplate(page)
  const eventLocations = new WeakMap<IRAction, Span>()
  const result = t.render({albums}, {eventLocations})
  expect(result).toEqual(t.render({albums}))
  expect(eventLocations.get(result.ir!.children[0]!.on!.press!)?.line).toBe(10)
  const bad = compareBehavior(review(page), review(page, [albums[0]!, albums[0]!]))
  expect(bad.status).toBe('invalid')
  expect(bad.rendered).toBeUndefined()
  const source = reviewProjectFile(join(root, 'screen.jot'))
  expect(compareBehavior(source, source).rendered).toBeUndefined()
  expect(() => compareBehavior(source, review(page))).toThrow(/both screens/)
})

function button(key: string | number, arg: number, event = 0) {
  return {tag: 'button', attrs: { key }, on: { press: { action: 'open', args: [arg], event } }}
}

it('keeps typed keys distinct, treats a captured handle as ephemeral and never exposes key text', () => {
  const a = {children: [button(0, 1)]}
  const moved = compareRendered(a, {children: [button(0, 1, 971)]})
  expect(moved.changes).toEqual([])
  const changed = compareRendered(a, {children: [button('0', 1)]})
  expect(changed.matched).toBe(0)
  expect(changed.changes.map(c => c.kinds)).toEqual([['removed'], ['added']])
  const secret = compareRendered({children:[button('private-id', 12345)]}, {children:[button('private-id', 67890)]})
  expect(JSON.stringify(secret)).not.toMatch(/private-id|12345|67890/)
})

it('isolates matching keys by owner and accepts multiple independent scopes', () => {
  const section = (part: string, n: number) => ({tag:'section', attrs:{part}, children:[button(0,n)]})
  const r = compareRendered({children:[section('left', 1),section('right', 2)]},
    {children:[section('right', 2),section('left', 7)]})
  expect(r).toMatchObject({matched:2, retargetedRows:1, changes:[{kinds:['arguments']}]})
  const both = compareRendered({children:[section('left', 1),section('right', 2)]},
    {children:[section('right', 8),section('left', 7)]})
  expect(both.retargetedRows).toBe(2)
})

it('tracks nested row keys and inherits blocked controls across ancestors', () => {
  const branch = (key: string, disabled: boolean) => ({
    tag: 'flex', attrs: {key, disabled}, children: [button(0, 1)],
  })
  const a = {children: [branch('a', false),branch('b', false)]}
  const b = {children: [branch('b', true),branch('a', false)]}
  const r = compareRendered(a,b)
  expect(r.changes).toMatchObject([{
    kinds:['disabled'], before:{rows:[2,1]}, after:{rows:[1,1],keyTypes:['String','Int']},
  }])
})

it('declines ambiguous pairs instead of matching by title, action name, handle or position', () => {
  const group = (children: IRNode[]) => ({children:[{tag:'card',attrs:{key:0},children}]})
  const entry = (name: string) => ({tag:'button',content:[name],on:{press:{action:name}}})
  const r = compareRendered(group([entry('read'),entry('help')]), group([entry('help'),entry('write')]))
  expect(r.changes).toEqual([])
  expect(r.matched).toBe(0)
  expect(r.unmatched.map(u => u.reason)).toEqual(Array(4).fill('ambiguous'))
})

it('compares record arguments independently of property order and traverses inline actions', () => {
  const view = (value: Record<string, number>): {children: IRNode[]} => ({children:[{ tag:'text', content:[
    'Details', {tag:'button',attrs:{id:'inline'},on:{press:{action:'read',args:[value]}}},
  ]}]})
  expect(compareRendered(view({a:1,b:2}),view({b:2,a:1}))).toMatchObject({matched:1,changes:[]})
  expect(compareRendered(view({a:1,b:2}),view({b:3,a:1})).changes).toHaveLength(1)
})

it('follows a forward label reference inside the right row and excludes nested button text', () => {
  const row = (key: number, name: string, inner: string) => ({
    tag: 'section', attrs: {key}, children: [
      {tag: 'card', aria: {labelledby: 'name'}, on: {press: {action: 'open'}}, children: [
        {tag: 'button', on: {press: {action: 'edit'}}, content: [inner]},
      ]},
      {tag: 'text', attrs: {id: 'name'}, content: [name]},
    ],
  })
  const r = compareRendered({children:[row(1,'One','Edit'),row(2,'Two','Edit')]},
                            {children:[row(2,'private','Edit'),row(1,'One','Update')]})
  expect(r.changes).toMatchObject([
    {kinds:['label'], after:{tag:'button',rows:[2]}},
    {kinds:['accessible-name'], after:{tag:'card',rows:[1]}},
  ])
  expect(JSON.stringify(r)).not.toContain('private')
})
