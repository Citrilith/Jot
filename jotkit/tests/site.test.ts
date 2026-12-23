import { expect, test } from 'bun:test'
import { join, resolve } from 'node:path'
import { openModel } from '../host/wasm.mjs'
import { exampleSource, selection } from '../site/layouts.mjs'
import { boardSchema, readBoard } from '../site/project-save.mjs'
import { appearance } from '../site/customize.mjs'
import { compileExample } from '../../packages/compiler/src/jotscript'

const root = resolve(import.meta.dir, '..')
const file = (path: string) => Bun.file(join(root, path))
const html = await file('build/site/index.html').text()
const embedded = (name: string, htmlText = html) => {
  const marker = '<script type="application/json" id="' + name + '">'
  const start = htmlText.indexOf(marker)
  if (start < 0) throw new Error('Missing ' + name + ' in site')
  return JSON.parse(htmlText.slice(start + marker.length, htmlText.indexOf('</script>', start)))
}
const data = embedded('payload')
const binary = (base64: string) => new Uint8Array(Buffer.from(base64, 'base64'))

test('the offline site contains its source, compiled model and Citrilith artwork', async () => {
  expect(Buffer.from(data.source,'base64').toString()).toBe(await file('site/index.jot').text())
  expect(binary(data.site)).toEqual(new Uint8Array(await file('build/landing/screen.wasm').arrayBuffer()))
  expect(html).not.toContain('%%JOT_WASM%%')
  expect(html).not.toContain('%%JOT_SOURCE%%')
  expect(html).not.toMatch(/(?:src|href)="https?:/i)
  expect(embedded('notices')).toContain('SIL OPEN FONT LICENSE')
  for (const path of ['inter.woff2','light/Jot.svg','dark/Jot.svg','light/Jot-16.svg','dark/Jot-16.svg',
    'light/Jot-20.svg','dark/Jot-20.svg','light/JotScript.svg','light/JotStyle.svg']) {
    const encoded = Buffer.from(await file('citrilith/' + path).arrayBuffer()).toString('base64')
    expect(html.includes(encoded)).toBe(true)
  }
  const palette = await file('citrilith/tokens.css').text()
  expect(html.includes(palette)).toBe(true)
  expect(data.page.includes(palette)).toBe(true)
  expect(data.demo.includes(palette)).toBe(false)
  expect(data.demo).not.toMatch(/color-scheme:\s*light\b/)
  for (const path of ['host/theme.css','site/demo.css','site/apps.css']) {
    const css = await file(path).text()
    expect(data.demo.includes(css)).toBe(true)
    expect(data.page.includes(css)).toBe(true)
  }
  if (process.env.JOT_DOWNLOAD) {
    const bytes = await Bun.file(process.env.JOT_DOWNLOAD).arrayBuffer()
    expect(Buffer.from(data.kit,'base64').equals(Buffer.from(bytes))).toBe(true)
  }
})

test('the full planner contains the editable source and a compiled model with working snapshots', async () => {
  const output = await file('build/launch-app/index.html').text()
  const app = embedded('payload', output)
  expect(Buffer.from(app.source,'base64').toString()).toBe(data.samples.launch)
  expect(binary(app.wasm)).toEqual(new Uint8Array(await file('build/launch-app/screen.wasm').arrayBuffer()))
  expect(Object.keys(app).sort()).toEqual(['source','wasm'])
  expect(output).not.toMatch(/(?:src|href)="https?:/i)
  const first = await openModel(binary(app.wasm))
  const second = await openModel(binary(app.wasm))
  const amount = (frame: any) => frame.view.children[1].children[1].attrs.value
  try {
    const before = first({ op:'view' })
    expect(amount(before)).toBe(9)
    const board = before.view.children.find((node: any) => node.attrs?.part === 'board')
    const source = board.children[0].children[1].drag.id
    const target = board.children[2].drop.id
    const after = first({ op:'drop', source, target, revision:before.revision })
    expect(first({ op:'save' }).saved.schema).toBe(boardSchema)
    expect(first({ op:'drop', source, target, revision:before.revision }).error.code).toBe('stale-event')
    expect(amount(after)).toBe(12)
    const loaded = second({ op:'restore', saved:first({ op:'save' }).saved })
    expect(amount(loaded)).toBe(12)
    expect(amount(second({ op:'press', event:1, revision:loaded.revision }))).toBe(9)
    expect(amount(first({ op:'view' }))).toBe(12)
  } finally {
    first.close()
    second.close()
  }
})

test('the board accepts only known predecessors and validates the complete model before replacing it', async () => {
  const app = embedded('payload', await file('build/launch-app/index.html').text())
  const send = await openModel(binary(app.wasm))
  const withDialog = 'jot_launch-89add4a6bd10e65e7de7b078'
  const previous = 'jot_launch-bdb669f4973e8174871704a6'
  const unchanged = [previous, 'jot_launch-b463ee4f11d5879b42b07848', 'jot_launch-039c22023449b3c301df9426']
  const restore = (saved: unknown) => send({ op:'restore', saved:JSON.parse(readBoard(JSON.stringify(saved))) })
  try {
    const initial = send({ op:'save' }).saved
    const model = { ...initial.model, title:'A draft' }
    const original = JSON.stringify({ schema:previous, model })
    expect(readBoard(null)).toBeNull()
    expect(readBoard(JSON.stringify(initial))).toBe(JSON.stringify(initial))
    expect(restore({ schema:withDialog, model:{ ...model, confirm:true } }).ok).toBe(true)
    expect(send({ op:'save' }).saved).toEqual({ schema:boardSchema, model })
    for (const schema of unchanged) {
      expect(restore({ schema, model:initial.model }).ok).toBe(true)
      expect(send({ op:'save' }).saved).toEqual(initial)
      expect(restore({ schema, model:{ ...model, tasks:'lost' } }).ok).toBe(false)
      expect(send({ op:'save' }).saved).toEqual(initial)
    }
    for (const bad of [
      { schema:withDialog, model },
      { schema:withDialog, model:{ ...model, confirm:'true' } },
      { schema:'future-board', model },
    ]) {
      expect(restore(bad).ok).toBe(false)
      expect(send({ op:'save' }).saved).toEqual(initial)
    }
    expect(() => readBoard(original.slice(0,-2))).toThrow()
  } finally { send.close() }
})

test('compiled page drives sample, viewport, theme and key actions', async () => {
  const send = await openModel(binary(data.site))
  try {
    let current = send({ op:'view' })
    function find(n: any, key: string): any {
      if (n.attrs?.part === key) return n
      for (const child of n.children || n.content || []) {
        if (typeof child !== 'object' || !child) continue
        const found = find(child, key)
        if (found) return found
      }
    }
    function press(part: string) {
      const event = find(current.view, part).on.press.event
      current = send({ op:'press', event, revision:current.revision })
      expect(current.ok).toBe(true)
      return send({ op:'save' }).saved.model
    }
    expect(press('jot-key').intent).toBe('document')
    expect(press('script-key').intent).toBe('script')
    expect(press('style-key').intent).toBe('style')
    expect(press('trace').step).toBe(1)
    expect(press('advance').step).toBe(2)
    expect(press('solution').hintOpen).toBe(true)
    expect(press('verify').intent).toBe('verify')
    expect(press('graduate').example).toBe('market')
    expect(press('lesson-toggle').lessonOpen).toBe(false)
    expect(press('project-link')).toMatchObject({ example:'launch', step:0, lessonOpen:true, hintOpen:false })
    expect(press('challenge').step).toBe(2)
    expect(press('graduate').intent).toBe('web')
    expect(press('pairs-tab').example).toBe('pairs')
    expect(press('tablet').device).toBe('tablet')
    expect(press('theme').dark).toBe(true)
    expect(press('mode-code').tab).toBe('code')
    expect(press('expand').expanded).toBe(true)
  } finally { send.close() }
})

test('all five demos load in the actual embedded interpreter', async () => {
  const module = await WebAssembly.compile(binary(data.engine))
  expect(Object.keys(data.samples)).toEqual(['water','market','registration','pairs','launch'])
  for (const [key, text] of Object.entries(data.samples) as [string,string][]) {
    const path = key === 'water' ? 'site/water.jot' : 'examples/' + key + '.jot'
    expect(text).toBe(await file(path).text())
    const { program } = compileExample(text)
    expect(program).toBeDefined()
    const run = await openModel(module)
    try {
      const start = run({ op:'load', program })
      expect(start.ok).toBe(true)
      if (key === 'water') {
        const out = run({ op:'press', event:0, revision:start.revision })
        expect(out.ok).toBe(true)
        expect(run({ op:'save' }).saved.model.glasses).toBe(6)
      }
    } finally { run.close() }
  }
})

test('the embedded gallery loads every example and applies the edit from its own Jot model', async () => {
  const page = await file('build/components/index.html').text()
  expect(Buffer.from(data.library,'base64').toString()).toBe(page)
  const gallery = embedded('payload',page)
  expect(Buffer.from(gallery.source,'base64').toString()).toBe(await file('site/components.jot').text())
  const tokens = await file('citrilith/tokens.css').text()
  expect(page.includes(tokens)).toBe(true)
  expect(gallery.page.includes(tokens)).toBe(true)
  expect(gallery.demo.includes(tokens)).toBe(false)
  expect(gallery.demo).not.toMatch(/color-scheme:\s*light\b/)
  expect(gallery.engine).toBe(data.engine)
  expect(gallery.worker).toBe(data.worker)
  expect(page).not.toMatch(/(?:src|href)="https?:/i)
  const send = await openModel(binary(gallery.site))
  const engine = await WebAssembly.compile(binary(gallery.engine))
  let current = send({op:'view'})
  function find(node:any, part:string):any {
    if (node.attrs?.part===part) return node
    for (const child of node.children ?? []) {
      const found = find(child,part)
      if (found) return found
    }
  }
  const press = (part:string) => {
    const event = find(current.view,part).on.press.event
    current = send({op:'press',revision:current.revision,event})
    expect(current.ok).toBe(true)
    return send({op:'save'}).saved.model
  }
  try {
    const picker = find(current.view,'picker')
    expect(picker.attrs.options.map((o:any) => o.value)).toEqual(Object.keys(gallery.samples))
    expect(press('phone').phone).toBe(true)
    expect(press('wide').phone).toBe(false)
    for (const [id,source] of Object.entries(gallery.samples) as [string,string][]) {
      expect(source).toBe(await file('examples/ui/'+id+'.jot').text())
      current = send({op:'edit',field:find(current.view,'picker').field,revision:current.revision,value:id})
      expect(current.ok).toBe(true)
      const edit=press('edit')
      expect(edit.selected).toBe(id)
      expect(edit.intent).toBe('edit')
      expect(source.split(edit.before)).toHaveLength(2)
      const changed=source.replace(edit.before,()=>edit.after)
      expect(changed).not.toBe(source)
      const demo=await openModel(engine)
      try {
        const presets = ['ocean','juniper','sunset','iris','graphite'].map(name => {
          const edit = appearance(source,changed,name)
          expect(edit.key).toBe('luma')
          expect(edit.text).not.toBe(changed)
          expect(edit.text?.startsWith('>> meta [theme='+name+']')).toBe(true)
          expect(appearance(source,edit.text,'luma').text).toBe(changed)
          return edit.text
        })
        const custom = presets[0].replace('.accent [','.accent [pad=sm ')
        expect(appearance(source,custom,'ocean').text).toBeUndefined()
        expect(appearance(source,source+source,'ocean').text).toBeUndefined()
        for (const text of [source,changed,...presets]) {
          const {program,diagnostics}=compileExample(text)
          expect(diagnostics.filter(d=>d.severity==='error')).toEqual([])
          expect(program).toBeDefined()
          const frame=demo({op:'load',program})
          expect(frame.ok).toBe(true)
          expect(frame.view.children.length).toBeGreaterThan(0)
        }
      } finally { demo.close() }
    }
    const saved = send({op:'save'}).saved.model
    expect(saved.layouts).toHaveLength(19)
    for (const row of saved.layouts) {
      current = send({op:'edit',field:find(current.view,'picker').field,revision:current.revision,value:row.owner})
      const button = find(current.view,'versions').children.find((b:any)=>b.content[0]===row.label)
      current = send({op:'press',event:button.on.press.event,revision:current.revision})
      expect(current.ok).toBeTrue()
      const after = press('edit')
      expect(selection(after).key).toBe(row.id)
      const starter = exampleSource(gallery.samples[row.owner],after.layouts,row.owner,row.id)
      expect(starter.split(after.before)).toHaveLength(2)
      const changed=starter.replace(after.before,()=>after.after)
      const instance = await openModel(engine)
      try {
        for (const text of [starter,changed]) {
          const {program,diagnostics}=compileExample(text)
          expect(diagnostics.filter(d=>d.severity==='error')).toEqual([])
          expect(instance({op:'load',program}).ok).toBeTrue()
        }
        const {program} = compileExample(starter)
        expect(instance({op:'load',program}).ok).toBeTrue()
        for (const name of ['ocean','juniper','sunset','iris','graphite']) {
          const {text} = appearance(starter,starter,name)
          const themed=compileExample(text!).program!
          const out = instance({op:'load',program:themed})
          expect(out.ok).toBeTrue()
          expect(out.view.meta.theme).toBe(name)
        }
      } finally { instance.close() }
    }
    current=send({op:'edit',field:find(current.view,'search').field,revision:current.revision,value:'dRaG'})
    expect(current.ok).toBe(true)
    expect(find(current.view,'menu').children.filter((n:any)=>n.tag==='section')).toHaveLength(1)
  } finally { send.close() }
})
