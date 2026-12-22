// Only this fixed bundle is evaluated. There is no module resolver, application
// script, filesystem callback or action dispatcher in this host.
import { compileTemplate, type JotTemplate } from '../../packages/compiler/src/v06'

declare function jotLength(text: string): number
declare function jotBytes(text: string): number

// Use the same Unicode measurements as the Jot CLI.
Object.assign(globalThis, {
  Intl: { Segmenter: class { *segment(text: string) { for (let i = jotLength(text); i > 0; --i) yield i } } },
  TextEncoder: class { encode(text: string) { return { length: jotBytes(text) } } },
})

let last: { source: string, template: JotTemplate } | undefined

function render(source: string, json: string): string {
  if (last?.source !== source) {
    const template = compileTemplate(source, { profile: 'template', targetIR: '0.6' })
    last = { source, template }
  }
  const {ir, diagnostics} = last.template.render(JSON.parse(json))
  const issue = diagnostics.find(d => d.severity === 'error')
  // Even a compiler diagnostic can contain a data value. Only an error
  // code and a source position may cross the boundary on failure.
  if (issue) return JSON.stringify({code:issue.code, line:issue.line, column:issue.column})
  return JSON.stringify(ir)
}

Object.assign(globalThis, { jotRender: render })
