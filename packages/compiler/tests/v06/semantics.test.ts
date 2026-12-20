import { expect, it } from 'vitest'
import { compileToIR as prior } from '../../src/v05'
import { compileToIR } from '../../src/v06'
import { compileLocal } from '../../src/jotscript'

const document = (body:string) => `>> document:\n  ${body}\n<< document`

it('keeps accessibility references and image loading hints specific to 0.6',()=>{
  const input = document(`> heading.1 [id="title"]: Reader <
  > section [aria.labelledby="title" aria.describedby="sub" aria.busy=false aria.atomic=true]:
    > text [id="sub"]: Chapter one <
    > link [url="/one" aria.current=page]: One <
    !> image [src="/one.webp" alt="Harbor" loading=lazy decoding=async fetchPriority=low]
  < section`)
  const compiled = compileToIR(input)
  expect(compiled.diagnostics).toEqual([])
  const part = compiled.ir?.children[1]
  expect(part?.aria).toMatchObject({labelledby:'title',describedby:'sub',busy:false,atomic:true})
  expect(part?.children?.[1]?.aria?.current).toBe('page')
  expect(part?.children?.[2]?.attrs).toMatchObject({loading:'lazy',decoding:'async',fetchPriority:'low'})
  expect(prior(input).diagnostics.some(d=>d.code==='unknown-attribute')).toBe(true)
  const old = compileToIR(input,{targetIR:'0.5'})
  expect(old.ir).toBeNull()
  expect(old.diagnostics.some(d=>d.code==='incompatible-target')).toBe(true)
})

it.each(['aria.unchecked=true','aria.current=frame','aria.busy="yes"','aria.controls^tablet="nav"'])(
  'rejects unsupported accessibility attribute %s', attr=>{
    expect(compileToIR(document(`> text [${attr}]: Hello <`)).ir).toBeNull()
  })

it('type checks references and booleans in local accessibility expressions',()=>{
  const src=`>> script:
state shown = true
<< script
${document('> text [aria.controls=&shown]: Hello <')}`
  expect(compileLocal(src).rust).toBeNull()
  expect(compileLocal(src.replace('aria.controls','aria.busy')).diagnostics).toEqual([])
})

it('validates image hints',()=>{
  const src=document('!> image [src="/x.webp" alt="A" loading=soon]')
  expect(compileToIR(src).ir).toBeNull()
  expect(compileToIR(src.replace('loading=soon','fetchPriority^tablet=high')).ir).toBeNull()
})
