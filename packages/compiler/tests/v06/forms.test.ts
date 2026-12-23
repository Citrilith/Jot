import { describe, expect, it } from 'vitest'
import { compileTemplate, compileToIR } from '../../src/v06'

const screen = (body: string) => `>> document:\n${body}\n<<`
const form = (fields: string) => screen(`> form [on.submit=@save]:\n${fields}\n<`)
const options = { actions: { save: [] } }
const guests = form(`  ~ if (&editing):
    ~ for (&guests as $guest):
      !> field [name="guests[]" value=$guest.name disabled=&locked]
    ~<
  ~<
  > button [on.press=@form.submit]: Save <`)

describe('form participation', () => {
  const t = compileTemplate(guests, options)
  it('distinguishes an active empty collection from a skipped collection', () => {
    expect(t.diagnostics).toEqual([])
    const data = { editing: true, guests: [], locked: false }
    const active = t.render(data)
    expect(active.ir?.children[0]?.attrs?.collections).toEqual(['guests'])
    const absent = t.render({ editing: false })
    expect(absent.diagnostics).toEqual([])
    expect(absent.ir?.children[0]?.attrs?.collections).toBeUndefined()
    expect(t.render({ ...data, locked: true }).ir?.children[0]?.attrs?.collections).toBeUndefined()
    expect(active.ir?.children[0]?.children).toEqual(absent.ir?.children[0]?.children)
    expect(t.render(data, { targetIR: '0.5' }).ir).toBeNull()
  })

  it('keeps one participation record for ordered enabled entries', () => {
    const guests = [{ id: 1, name: 'Ada' }, { id: 2, name: 'Ben' }]
    const result = t.render({ editing: true, guests, locked: false })
    expect(result.ir?.children[0]?.attrs?.collections).toEqual(['guests'])
    expect(result.ir?.children[0]?.children?.slice(0, 2).map(n => n.attrs?.value)).toEqual(['Ada', 'Ben'])
  })

  it('validates computed collection names before and after removing the last guest', () => {
    const editor = compileTemplate(guests.replace('"guests[]"', '&fieldName'), options)
    const people = [{ id: 1, name: 'Ada' }]
    const render = (fieldName: string, rows: typeof people, locked = false) =>
      editor.render({ editing: true, guests: rows, fieldName, locked })
    expect(editor.diagnostics).toEqual([])
    for (const rows of [people, [], people]) {
      for (const name of ['[]', 'attendees[][]', ' x[]']) {
        const result = render(name, rows)
        expect(result.ir).toBeNull()
        expect(result.diagnostics).toMatchObject([{ code: 'invalid-field-name', line: 5 }])
      }
      expect(render('attendees[]', rows).ir?.children[0]?.attrs?.collections).toEqual(['attendees'])
      const locked = render('attendees[]', rows, true)
      expect(locked.diagnostics).toEqual([])
      expect(locked.ir?.children[0]?.attrs?.collections).toBeUndefined()
    }
    expect(editor.render({ editing: false }).diagnostics).toEqual([])
  })

  it('does not resolve a row-dependent field name for an empty list', () => {
    const editor = compileTemplate(guests.replace('"guests[]"', '$guest.fieldName'), options)
    const empty = editor.render({ editing: true, guests: [] })
    expect(empty.diagnostics).toEqual([])
    expect(empty.ir?.children[0]?.attrs?.collections).toBeUndefined()
  })

  it('allows names on distinct forms, on mutually exclusive branches and in collections', () => {
    const valid = `> form:
  ~ if (&active):
    !> field [name="email" persist]
  ~ else:
    !> field [name="email" persist]
  ~<
<
> form:
  !> field [name="email"]
  !> field [name="names[]"]
  !> field [name="names[]"]
<`
    expect(compileTemplate(screen(valid)).diagnostics).toEqual([])
    expect(compileToIR(screen(valid), { data: { active: true } }).diagnostics).toEqual([])
  })

  it.each([
    ['!> field [name="email"]\n!> field [name="email"]', 'duplicate-field'],
    ['!> field [name="email"]\n!> field [name="email[]"]', 'duplicate-field'],
    ['!> field [name="[]"]', 'invalid-field-name'],
    ['!> field [name="email[][]"]', 'invalid-field-name'],
    ['!> field [persist]', 'invalid-value'],
    ['> form:\n<', 'nested-form'],
    ['!> field [name="a" minLength=5 maxLength=3]', 'invalid-constraint'],
    ['!> field [type=number min=7 max=1]', 'invalid-constraint'],
    ['!> field [type=number step=0]', 'invalid-constraint'],
    ['!> field [validateOn=every]', 'invalid-value'],
  ])('refuses %s', (fields, code) => {
    expect(compileTemplate(form(fields), options).diagnostics.map(d => d.code)).toContain(code)
  })

  it('checks dynamic name conflicts after expansion', () => {
    const t = compileTemplate(form('!> field [name=&first]\n!> field [name=&second]'), options)
    expect(t.ok).toBe(true)
    expect(t.render({ first: 'a', second: 'b' }).ir).toBeTruthy()
    expect(t.render({ first: 'a', second: 'a' }).ir).toBeNull()
    expect(t.render({ first: 'a[]', second: 'a' }).ir).toBeNull()
    expect(t.render({ first: 'a[]', second: 'a[]' }).ir?.children[0]?.attrs?.collections).toEqual(['a'])
  })

  it.each(['!> field [name="name" persist]', '> button [on.press=@form.submit]: Send <', '> form [on.submit=@form.submit]:\n<'])(
    'requires form operations to have a valid owner for %s', body => {
      expect(compileTemplate(screen(body)).diagnostics.map(d => d.code)).toContain('form-context')
    },
  )
})
