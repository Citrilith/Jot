/** Templates rendered with data (RULEBOOK §17–§18, D33–D39). */
import { describe, expect, it } from 'vitest'
import { compileTemplate, compileToIR } from '../../src/v05/index'

const doc = (...lines: string[]) => ['>> document:', ...lines.map((l) => `  ${l}`), '<< document', ''].join('\n')

const codes = (list: { code: string; line: number }[]) => list.map((d) => `${d.line}:${d.code}`)

describe('compileTemplate', () => {
  const storefront = compileTemplate(
    doc(
      '> heading: &shop.name <',
      '~ if (&products.length == 0):',
      '  > text: Nothing here yet. <',
      '~ else:',
      '  > grid [cols=&cols]:',
      '    ~ for (&products as $p, $i):',
      '      > card [data.testid=$p.id on.press=@navigate($p.path)]:',
      '        > text: {$i}. $p.name — $p.price <',
      '        > button [on.press=@post("/cart/add", $p.id) disabled=$p.soldOut]: Add <',
      '      <',
      '    ~<',
      '  <',
      '~<',
    ),
  )

  it('checks the template once, without data', () => {
    expect(storefront.ok).toBe(true)
    expect(storefront.diagnostics).toEqual([])
  })

  it('renders many times with different data', () => {
    const a = storefront.render({ shop: { name: 'Lumen' }, cols: 2, products: [{ id: 'tote', name: 'Tote', price: '$48', path: '/p/tote', soldOut: false }] })
    const b = storefront.render({ shop: { name: 'Other' }, cols: 1, products: [] })
    expect(a.diagnostics).toEqual([])
    expect(b.diagnostics).toEqual([])
    expect(JSON.stringify(a.ir)).toContain('"0. Tote — $48"')
    expect(a.ir?.children[1]).toMatchObject({
      tag: 'grid',
      children: [
        {
          tag: 'card',
          data: { testid: 'tote' },
          on: { press: { action: 'navigate', args: ['/p/tote'] } },
          children: [{ tag: 'text' }, { tag: 'button', attrs: { disabled: false }, on: { press: { action: 'post', args: ['/cart/add', 'tote'] } } }],
        },
      ],
    })
    expect(b.ir?.children.map((c) => c.tag)).toEqual(['heading', 'text'])
    expect(JSON.stringify(b.ir)).toContain('Nothing here yet.')
  })

  it('leaves no references in rendered IR', () => {
    const r = storefront.render({ shop: { name: 'Lumen' }, cols: 2, products: [{ id: 'a', name: 'A', price: '$1', path: '/a', soldOut: true }] })
    expect(JSON.stringify(r.ir)).not.toMatch(/"ref"|"expr"|"\$p|"&/)
  })

  it('matches compileToIR with data', () => {
    const data = { shop: { name: 'Lumen' }, cols: 3, products: [] }
    const source = doc('> heading: &shop.name <')
    expect(compileToIR(source, { data })).toEqual(compileTemplate(source).render(data))
  })

  it('does not change the data', () => {
    const data = { shop: { name: 'Lumen' }, cols: 2, products: [{ id: 'a', name: 'A', price: '$1', path: '/a', soldOut: false }] }
    const copy = structuredClone(data)
    storefront.render(data)
    expect(data).toEqual(copy)
  })
})

describe('static check (no data)', () => {
  it('reports scope, expression and action errors before any render', () => {
    const t = compileTemplate(
      doc(
        '> text: $p.name <',
        '> text: {&a + 1} <',
        '> button [on.press=@navigate("https://evil.example")]: x <',
        '~ for (&items as $p):',
        '  ~ for ($p.tags as $p):',
        '  ~<',
        '~<',
      ),
    )
    expect(t.ok).toBe(false)
    expect(codes(t.diagnostics)).toEqual(['2:unknown-variable', '3:invalid-expression', '4:invalid-action', '6:shadowed-variable'])
    // Every render returns the same diagnostics and no IR.
    expect(t.render({ items: [] })).toEqual({ ir: null, diagnostics: t.diagnostics })
  })

  it('checks every branch and loop body, even ones the data would skip', () => {
    const t = compileTemplate(doc('~ if (&never):', '  > nope: x <', '~<', '~ for (&empty as $x):', '  > card [bogus=1]: x <', '~<'))
    expect(codes(t.diagnostics)).toEqual(['3:unknown-tag', '6:unknown-attribute'])
  })

  it('reports `bind`: a server template sets the initial value instead', () => {
    const t = compileTemplate(doc('!> field [type=text name="q" bind=&q]'))
    expect(t.diagnostics).toMatchObject([{ code: 'not-yet-supported', message: '`bind` is not supported when rendering with data.' }])
  })
})

describe('render errors', () => {
  const t = compileTemplate(doc('> text: Hi &user.fristName <', '~ for (&rows as $r):', '  > text: $r.label <', '~<'))

  it('points at the reference with a hint', () => {
    const r = t.render({ user: { firstName: 'Ada' }, rows: [] })
    expect(r.ir).toBeNull()
    expect(r.diagnostics).toEqual([
      {
        code: 'unresolved-reference',
        severity: 'error',
        message: '`&user.fristName` is not in the data.',
        line: 2,
        column: 14,
        endLine: 2,
        endColumn: 29,
        hint: 'Did you mean `firstName`?',
      },
    ])
  })

  it('reports an error repeated by a loop once', () => {
    const r = t.render({ user: { fristName: 'Ada' }, rows: [{}, {}, {}] })
    expect(codes(r.diagnostics)).toEqual(['4:unresolved-reference'])
  })

  it('rejects a list or object where text goes', () => {
    const r = t.render({ user: { fristName: ['A'] }, rows: [] })
    expect(r.diagnostics).toMatchObject([{ code: 'invalid-value', message: '`&user.fristName` is a list and cannot be shown as text.' }])
  })

  it('rejects a loop over something that is not a list', () => {
    const r = t.render({ user: { fristName: 'A' }, rows: { a: 1 } })
    expect(r.diagnostics).toMatchObject([{ code: 'invalid-value', message: '`&rows` is an object, not a list.' }])
  })

  it('checks built-in destinations that come from data', () => {
    const u = compileTemplate(doc('> button [on.press=@navigate(&to)]: Go <', '> button [on.press=@open(&url)]: Open <'))
    expect(u.ok).toBe(true)
    expect(u.render({ to: '/ok', url: 'https://example.com' }).diagnostics).toEqual([])
    expect(codes(u.render({ to: 'https://evil.example', url: 'javascript:alert(1)' }).diagnostics)).toEqual(['2:invalid-action', '3:invalid-action'])
  })
})

describe('values from data are never markup (D33)', () => {
  const t = compileTemplate(doc('> text: &v <', '> button [aria.label=&v on.press=@post("/x", &v)]: &v <', '!> image [src="https://example.com/a.png" alt=&v]'))
  const payloads = [
    '> button [on.press=@post("/steal")]: x <',
    '</ << document >> document:',
    '**bold** #\'x\'[url="https://evil.example"]',
    '&secret {&secret} $x @navigate("/admin")',
    '~ for (&x as $y):',
    '% not a comment',
  ]

  it.each(payloads)('%s', (v) => {
    const r = t.render({ v, secret: 'do not show' })
    expect(r.diagnostics).toEqual([])
    const json = JSON.stringify(r.ir)
    expect(json).not.toContain('do not show')
    expect(json).not.toContain('"/steal"]')
    expect(r.ir?.children).toEqual([
      { tag: 'text', variant: 'body', content: [v] },
      { tag: 'button', variant: 'secondary', aria: { label: v }, on: { press: { action: 'post', args: ['/x', v] } }, content: [v] },
      { tag: 'image', attrs: { src: 'https://example.com/a.png', alt: v } },
    ])
  })
})

describe('null (D33)', () => {
  it('is empty text and leaves an attribute out', () => {
    const t = compileTemplate(doc('> text: [&v] <', '!> field [type=text name="q" value=&v placeholder="Search"]'))
    const r = t.render({ v: null })
    expect(r.diagnostics).toEqual([])
    expect(r.ir?.children).toEqual([
      { tag: 'text', variant: 'body', content: ['[]'] },
      { tag: 'field', attrs: { type: 'text', name: 'q', placeholder: 'Search' } },
    ])
  })

  it('is an empty list for `~ for`', () => {
    const r = compileTemplate(doc('~ for (&rows as $r):', '  > text: $r <', '~<', '> text: end <')).render({ rows: null })
    expect(r.ir?.children).toEqual([{ tag: 'text', variant: 'body', content: ['end'] }])
  })
})

describe('without data (D37)', () => {
  it('keeps references unresolved and rejects control flow', () => {
    const plain = compileToIR(doc('> text: Hi &user.name <'))
    expect(plain.diagnostics).toEqual([])
    expect(JSON.stringify(plain.ir)).toContain('"ref"')
    const flow = compileToIR(doc('~ if (&a):', '  > text: x <', '~<'))
    expect(flow.ir).toBeNull()
    expect(codes(flow.diagnostics)).toEqual(['2:needs-data'])
  })
})
