import { describe, expect, it } from 'vitest'
import { compileTemplate, compileToIR } from '../../src/v06'

const screen = (body: string, declarations = '') => `${declarations}>> document:\n${body}\n<<\n`
const reasons = (body: string, data = {}) => compileToIR(screen(body), { data }).diagnostics.map(d => d.code)

describe('interface contracts', () => {
  it.each([
    '&active ? &limit : "oops"',
    '&active ? "oops" : &limit',
    '&active ? (&other ? &limit : "oops") : 0',
    '&active ? &limit : &other ? 0 : "oops"',
  ])('checks each result of a conditional action argument before rendering %s', arg => {
    const t = compileTemplate(screen(`> button [on.press=@open({${arg}})]: Open <`), {
      strict: true, props: { active: 'Bool', other: 'Bool', limit: 'Int' }, actions: { open: ['Int'] },
    })
    expect(t.ok).toBe(false)
    expect(t.diagnostics).toMatchObject([{ code: 'type-mismatch', line: 2, message: '@open argument 1 needs Int. Received String.' }])
  })

  it('checks a conditional path for built-in actions', () => {
    const src = screen('> button [on.press=@nav.push({&active ? "/guests" : 0})]: Open <')
    const t = compileTemplate(src, { strict: true, props: { active: 'Bool' } })
    expect(t.diagnostics).toMatchObject([{ code: 'type-mismatch', message: '@nav.push argument 1 needs String. Received Int.' }])
  })

  it('checks a known arm even when the other arm gets its type at render time', () => {
    const open = (fallback: string) => compileTemplate(
      screen(`> button [on.press=@open({&active ? &id : ${fallback}})]: Open <`), { actions: { open: ['Int'] } },
    )
    expect(open('"bad"').diagnostics).toMatchObject([{ code: 'type-mismatch' }])
    const t = open('0')
    expect(t.diagnostics).toEqual([])
    expect(t.render({ active: false }).ir?.children[0]?.on?.press?.args).toEqual([0])
    expect(t.render({ active: true, id: 'bad' }).diagnostics).toMatchObject([{ code: 'type-mismatch' }])
  })

  it('accepts nested results compatible with the parameter even when their shapes differ', () => {
    const t = compileTemplate(screen('> button [on.press=@open({&active ? &guest : &other ? &host : null})]: Open <'), {
      strict: true,
      props: { active: 'Bool', other: 'Bool', guest: '{ id: Int, seat: Int }', host: '{ id: Int, name: String }' },
      actions: { open: ['{ id: Int }?'] },
    })
    expect(t.diagnostics).toEqual([])
    const guest = { id: 1, seat: 7 }, host = { id: 2, name: 'Ada' }
    for (const [active, other, result] of [[true, false, guest], [false, true, host], [false, false, null]] as const) {
      const output = t.render({ active, other, guest, host })
      expect(output.ir?.children[0]?.on?.press?.args).toEqual([result])
    }
  })

  it('checks nested props and action arguments before a branch is selected', () => {
    const src = screen(`~ if (&active):
  ~ for (&people as $p):
    > button [on.press=@choose($p.name)]: $p.missing <
  ~<
~<`, `>> props:
  active: Bool
  people: List<{ id: Int, name: String }>
<<
>> actions:
  choose(id: Int)
<<
`)
    const errors = compileTemplate(src).diagnostics
    expect(errors.map(d => d.code)).toEqual(['type-mismatch', 'unknown-member'])
    expect(errors.map(d => d.line)).toEqual([11, 11])
  })

  it('allows declaration-only modules with named types, tuples, optional values and lists', () => {
    const t = compileTemplate(screen('> button [on.press=@checkout(&items, &range, &tag)]: Pay <',
      '>> props [from="./data.jots" type="Cart"]\n>> actions [from="./commands.jots"]\n'), {
      strict: true,
      modules: {
        './data.jots': `type Item = { price: Int }
export type Cart = { items: Item[], range: (Int, Int), tag: String? }`,
        './commands.jots': `export declare action checkout(items: { price: Int }[], range: (Int, Int), tag: String?)`,
      },
    })
    expect(t.diagnostics).toEqual([])
    const data = { items: [{ price: 40 }], range: [1, 2], tag: null }
    const args = t.render(data).ir?.children[0]?.on?.press?.args
    data.items[0]!.price = 91
    expect(args).toEqual([[{ price: 40 }], [1, 2], null])
    expect(Object.isFrozen(args)).toBe(true)
    expect(Object.isFrozen((args?.[0] as unknown[])?.[0])).toBe(true)
    const bad = t.render({ ...data, items: [{ price: false }] })
    expect(bad.ir).toBeNull()
    expect(bad.diagnostics[0]?.message).toContain('&items.0.price')
  })

  it('does not execute module code or data accessors', () => {
    const declarations = '>> props [from="./data.jots" type="Cart"]\n'
    const bad = compileTemplate(screen('> text: &name <', declarations), {
      modules: { './data.jots': 'export type Cart = { name: String }\nthrow new Error()' },
    })
    expect(bad.ok).toBe(false)
    expect(bad.diagnostics[0]).toMatchObject({ file: './data.jots', line: 2 })
    const t = compileTemplate(screen('> text: &name <'))
    let accessed = false
    const data = { get name() { accessed = true; return 'Jane' } }
    expect(t.render(data).ir).toBeNull()
    expect(accessed).toBe(false)
    const loop: Record<string, unknown> = {}
    loop.self = loop
    for (const input of [loop, { name: NaN }, { name: undefined }, { name: () => 1 }, { name: 1n }]) {
      expect(t.render(input).diagnostics[0]?.code).toBe('invalid-data')
    }
  })

  it('supports host discovery without duplicate declarations', () => {
    const src = screen('> button [on.press=@take(&id)]: Open <')
    const options = { strict: true, props: { id: 'Int' }, actions: { take: ['Int'] } }
    const t = compileTemplate(src, options)
    expect(t.ok).toBe(true)
    expect(t.actions).toEqual({ take: ['Int'] })
    expect(t.render({ id: 3 }).ir).toBeTruthy()
    expect(t.render({ id: '3' }).ir).toBeNull()
    expect(compileTemplate(src, { ...options, actions: { 'nav.back': [] } }).ok).toBe(false)
    expect(compileTemplate(src, { ...options, actions: { take: [] } }).ok).toBe(false)
  })

  it('keeps known signatures strict when untyped inputs are supplied later', () => {
    const t = compileTemplate(screen('> button [on.press=@take(&data)]: Open <'), { actions: { take: ['{ id: Int }'] } })
    expect(t.ok).toBe(true)
    expect(t.render({ data: { id: 0 } }).ir).toBeTruthy()
    expect(t.render({ data: { id: '0' } }).ir).toBeNull()
  })

  it.each([
    ['>> props:\n a: String\n a: String\n<<\n', 'invalid-declaration'],
    ['>> actions:\n open(s: UnknownType)\n<<\n', 'invalid-declaration'],
    ['>> actions:\n form.send(x: Int)\n<<\n', 'invalid-declaration'],
    ['>> props:\n a: Bool\n<<\n>> props:\n b: Bool\n<<\n', 'duplicate-directive'],
    ['>> script [type=jot]:\n action go() {}\n<<\n', 'unsupported-script'],
  ])('refuses invalid declarations %s', (source, code) => {
    expect(compileTemplate(screen('> text: ok <', source)).diagnostics.map(d => d.code)).toContain(code)
  })
})

describe('semantic markup', () => {
  it.each([
    ['!> image [url="a" alt="Forest"]', 'unknown-attribute'],
    ['!> image [src="a"]', 'image-description'],
    ['!> image [src="a" alt="   "]', 'image-description'],
    ['!> image [src="a" alt="Forest" decorative]', 'image-description'],
    ['> link [url="/x" on.press=@go]: Go <', 'invalid-interaction'],
    ['> text: /> span [on.press=@go]: Click </ <', 'invalid-interaction'],
    ['> button [on.press=@go]: <', 'missing-label'],
    ['> card [on.press=@go]:\n  > button [on.press=@go]: Open <\n<', 'missing-label'],
    ['> text: /> button.danger [on.press=@go]: Go </ <', 'invalid-interaction'],
    ['!> field [type=number value^desktop=12]', 'not-responsive'],
    ['!> field [type=checkbox value="false"]', 'invalid-value'],
    ['!> field [name="a" disabled^tablet=true]', 'not-responsive'],
    ['!> field [type=number value="3"]', 'invalid-value'],
    ['!> field [type=select options="A | A"]', 'invalid-value'],
    ['!> field [type=radio options="A | B" value="C"]', 'invalid-value'],
  ])('rejects %s', (body, code) => expect(reasons(body)).toContain(code))

  it.each([
    '!> image [src="a" alt="Forest"]', '!> image [src="a" decorative]',
    '> text: /> button.link [on.press=@screen.refresh]: Refresh </ <',
    '> link [url="/info"]: Learn more <',
    '> card [on.press=@nav.back]:\n  > heading: Profile <\n  > button [on.press=@screen.refresh]: Refresh <\n<',
    '!> field [type=checkbox value=false]', '!> field [type=number value=3]',
    '!> field [type=radio options="One | Two" value="Two"]',
    '!> field [label="Name" label^desktop="Full name"]',
  ])('accepts %s', body => expect(reasons(body)).toEqual([]))

  it('keeps structured option values separate from displayed labels', () => {
    const options = [{ value: 0, label: 'Zero' }]
    const simple = compileToIR(screen('!> field [type=radio options=&opts value=0]'), { data: { opts: options } })
    expect(simple.ir?.children[0]?.attrs?.options).toEqual(options)
    const mapped = compileTemplate(screen('!> field [type=select options=&opts option.value=code option.label=name value=0]'))
    expect(mapped.render({ opts: [{ code: 0, name: 'Zero' }] }).ir?.children[0]?.attrs?.options).toEqual(options)
    expect(mapped.render({ opts: [{ name: 'Zero' }] }).ir).toBeNull()
    expect(mapped.render({ opts: [{ code: 0, name: 'Zero' }, { code: 0, name: 'Zéro' }] }).ir).toBeNull()
  })
})

describe('row identity and scopes', () => {
  const rows = screen('~ for (&rows as $r):\n  > text [id="name"]: $r.name <\n~<')
  const t = compileTemplate(rows)
  it.each([
    [[{ name: 'x' }], 'missing-key'],
    [[{ name: 'x', id: '' }], 'missing-key'],
    [[{ name: 'x', id: null }], 'missing-key'],
    [[{ name: 'x', id: '0' }, { name: 'y', id: 0 }], 'mixed-keys'],
    [[{ name: 'x', id: 2 }, { name: 'y', id: 2 }], 'duplicate-key'],
  ] as const)('rejects bad rows %j', (data, code) => {
    const r = t.render({ rows: data })
    expect(r.ir).toBeNull()
    expect(r.diagnostics.map(d => d.code)).toContain(code)
  })

  it('honors explicit keys and scopes ids to iterations', () => {
    const data = { rows: [{ id: 0, name: 'A' }, { id: 1, name: 'B' }] }
    expect(t.render(data).diagnostics).toEqual([])
    const r = compileTemplate(rows.replace('id="name"', 'id="name" key=$r.name'))
    expect(r.render(data).ir?.children.map(n => n.attrs?.key)).toEqual(['A', 'B'])
    expect(r.render({ rows: [{ id: 1, name: null }] }).ir).toBeNull()
    expect(reasons('> text [id="x"]: a <\n> card:\n  > text [id="x"]: b <\n<')).toContain('duplicate-id')
    const switcher = screen('~ if (&ok):\n  > text [id="x"]: a <\n~ else:\n  > text [id="x"]: b <\n~<')
    expect(compileToIR(switcher, { data: { ok: false } }).diagnostics).toEqual([])
  })
})
