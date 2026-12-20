import { expect, it } from 'vitest'
import type { IRNode } from '../../src/v05/ir'
import { skeleton } from '../../src/jotscript/skeleton'
import { compileLocal } from '../../src/jotscript'

function collect(n: IRNode): IRNode[] {
  return [n, ...(n.children ?? []).flatMap(collect)]
}

it('retains static layout and responsive spacing without shipping controls or content', () => {
  const layout = skeleton([{
    tag:'card', attrs:{part:'external', id:'hidden',key:'hidden', gap:'sm',pad:{ref:'token',sigil:'&'}},
    responsive:{gap:[{min:640,value:'lg'}],label:[{min:900,value:'secret'}]},
    children:[
      {tag:'heading',content:['secret']}, {tag:'text',variant:'caption',content:['secret']},
      {tag:'image',attrs:{src:'private.png',width:600,height:400}},
      {tag:'field',attrs:{value:'draft'}}, {tag:'button',on:{press:{action:'remove'}}},
      {tag:'section',attrs:{part:'external'},data:{skeleton:'square',value:'secret'}},
    ],
  }], () => undefined)
  const nodes = collect(layout)
  expect(nodes.map(n=>n.data?.skeleton).filter(Boolean)).toEqual(['group','title','caption','media','field','control','square'])
  expect(nodes.find(n=>n.tag==='card')).toMatchObject({attrs:{gap:'sm'}, responsive:{gap:[{min:640,value:'lg'}]}})
  expect(nodes.find(n=>n.data?.skeleton==='media')?.data?.ratio).toBe(1.5)
  expect(nodes.filter(n=>n.aria?.live)).toHaveLength(1)
  expect(layout.children![1]?.aria).toEqual({busy:true,hidden:true})
  expect(JSON.stringify(layout)).not.toMatch(/secret|private|external|draft|token|remove|"part"|"id"|"key"|"on"|"pad"/)
})

it('caps repeated estimates, nesting and the total layout size', () => {
  const loop: IRNode = {tag:'$loop'}
  const view = skeleton([loop], n=>n===loop ? {children:[{tag:'button'}],repeat:true}:undefined)
  expect(collect(view).filter(n=>n.data?.skeleton==='control')).toHaveLength(3)
  const nested = skeleton([loop], ()=>({children:[loop],repeat:true}))
  expect(collect(nested).filter(n=>n.data?.skeleton==='line')).toHaveLength(3)
  const many = skeleton(Array(5000).fill({tag:'heading'}),()=>undefined)
  expect(collect(many)).toHaveLength(51)
  expect(collect(skeleton([],()=>undefined)).at(-1)?.data?.skeleton).toBe('line')
})

const example = `>> document:
  ~> boundary:
    ~> boundary:
      > text: Hello <
    <~
  <~
<< document`

it('only generates skeletons on opt-in and preserves a custom ancestor loading arm', () => {
  const original = compileLocal(example)
  expect(original.diagnostics).toEqual([])
  expect(original.rust).not.toContain('"skeleton"')
  const result = compileLocal(example,{skeletons:true})
  expect(result.diagnostics).toEqual([])
  expect(result.rust).toContain('"skeleton"')
  const custom = example.replace('  <~\n<<', '  ~> loading:\n    > text: Please wait <\n  <~\n<<')
  const explicit = compileLocal(custom,{skeletons:true})
  expect(explicit.diagnostics).toEqual([])
  expect(explicit.rust).toContain('Please wait')
  expect(explicit.rust).not.toContain('"skeleton"')
  expect(explicit.rust).toBe(compileLocal(custom).rust)
})

it('still catches errors in the body before producing a fallback',()=>{
  const source = example.replace('Hello', '&missing')
  const result = compileLocal(source, {skeletons:true})
  expect(result.rust).toBeNull()
  expect(result.diagnostics.length).toBeGreaterThan(0)
  expect(result.diagnostics).toEqual(compileLocal(source).diagnostics)
})
