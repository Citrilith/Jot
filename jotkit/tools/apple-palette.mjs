// Run node jotkit/tools/apple-palette.mjs --write after changing Citrilith.
// Swift builds use the checked-in result without a generator or CSS parser.
import {readFileSync,writeFileSync} from 'node:fs'
import {strict as assert} from 'node:assert'
const css = readFileSync(new URL('../citrilith/tokens.css',import.meta.url),'utf8')
const path = new URL('../apple/JotView.swift',import.meta.url)
const swift = readFileSync(path,'utf8')
const keys = {
  paper:'paper', ink:'light', muted:'muted', action:'gold',
  input:'control-surface', line:'control-border', brand:'brand-fill', onBrand:'brand-text',
  tone:'tone', pressed:'tone-down', stroke:'stroke', well:'well',
  focus:'focus', accent:'accent-bg', shade:'floating',
}
const captures = [...css.matchAll(/(?:^|\n)([^\n{]*\[data-palette=([a-z]+)\]) \{([^}]+)\}/g)]
const output = ['// BEGIN CITRILITH PALETTES', 'private struct JotColors: Sendable {']
const names = Object.keys(keys)
for (let n=0;n<names.length;n+=4) output.push('    let '+names.slice(n,n+4).map(key=>key+': Int').join(', '))
output.push('','    static func named(_ name: String, dark: Bool) -> Self? {','        switch (name, dark) {')
const found = new Set()
for (const [,selector,name,block] of captures) {
  if (!block.includes('--paper:')) continue
  const dark = selector.includes('[data-theme=dark]')
  assert(!found.has(name+dark))
  found.add(name+dark)
  const values = Object.fromEntries([...block.matchAll(/--([a-z-]+):\s*#([a-f0-9]{6})\s*;/gi)].map(m=>m.slice(1)))
  output.push('        case ("'+name+'", '+dark+'):','            Self(')
  for (let i=0;i<names.length;i+=4) {
    const fields = names.slice(i,i+4).map(k=>{
      const hex=values[keys[k]]
      assert(hex, name+' needs '+keys[k])
      return k+': 0x'+hex
    })
    output.push('                '+fields.join(', ')+(i+4<names.length?',':')'))
  }
}
for(const key of ['ocean','juniper','sunset','iris','graphite']) {
  assert(found.has(key+'true') && found.has(key+'false'),key)
}
output.push('        default: nil','        }','    }','}','// END CITRILITH PALETTES')
const region=/\/\/ BEGIN CITRILITH PALETTES[\s\S]*?\/\/ END CITRILITH PALETTES/
assert.match(swift,region)
const updated=swift.replace(region,output.join('\n'))
if (process.argv.includes('--write')) writeFileSync(path,updated)
else if (updated!==swift) throw Error('Update Apple colors with node jotkit/tools/apple-palette.mjs --write')
