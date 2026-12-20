import { expect, it } from 'vitest'
import { compileLocal } from '../../src/jotscript'

function check(attrs: string, tag = 'section') {
  return compileLocal(`>> script:
  state enabled = true
  let ranks = [2, 3]
<< script
>> document:
  > ${tag} [${attrs}]: <
<< document`)
}

it('allows primitive expressions on named layout parts without widening data on other controls', () => {
  for (const tag of ['section','flex']) {
    const compiled = check('part="map" data.mode="walk" data.zoom=2 data.shaded=&enabled data.title={if &enabled { "Day" } else { "Night" }}',tag)
    expect(compiled.diagnostics).toEqual([])
    expect(compiled.rust).toContain('"shaded", json!(self.v_enabled)')
  }
  expect(check('data.shaded=&enabled').diagnostics.map(d=>d.code)).toContain('local-data')
  expect(check('part="map" data.zoom=&ranks').diagnostics.map(d=>d.code)).toContain('local-data')
  expect(check('part="map" data.shaded=&enabled','card').diagnostics.map(d=>d.code)).toContain('local-data')
})
