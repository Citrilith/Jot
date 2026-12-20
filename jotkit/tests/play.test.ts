import { playable } from '../site/program'
import { test, expect } from 'bun:test'
import { join, resolve } from 'node:path'
import { openModel } from '../host/wasm.mjs'
import { compileExample } from '../../packages/compiler/src/jotscript'

const kit = resolve(import.meta.dir, '..')
const wasm = Bun.file(join(process.env.CARGO_TARGET_DIR || join(kit, 'play/target'),
  'wasm32-unknown-unknown/release/jot_play.wasm'))

async function open() { return openModel(new Uint8Array(await wasm.arrayBuffer())) }

type Step = number | [number, string | number | boolean] | { op: string, field?: number, source?:number, target?:number, pager?:number, page?:number }
async function compare(source: string, compiled: string, steps: Step[]) {
  const { program, diagnostics } = compileExample(source)
  expect(diagnostics.filter(x => x.severity === 'error')).toEqual([])
  const preview = await open()
  const aot = await openModel(new Uint8Array(await Bun.file(compiled).arrayBuffer()))
  const out = preview({ op: 'load', program })
  expect(out).toEqual(aot({ op: 'view' }))
  let revision = 0
  for (const step of steps) {
    const message = typeof step === 'number' ? { op: 'press', revision, event: step }
      : Array.isArray(step) ? { op: 'edit', revision, field: step[0], value: step[1] }
        : { ...step, revision }
    const expected = aot(message)
    expect(preview(message)).toEqual(expected)
    expect(preview({ op: 'save' }).saved.model).toEqual(aot({ op: 'save' }).saved.model)
    revision = expected.revision
  }
  preview.close()
  aot.close()
}

const traces: Record<string, Step[]> = {
  'ui/drag':[{ op:'drop', source:0, target:1 },{op:'drop',source:1,target:0}],
  'ui/pagination':[0,2,3,24,25,1].map(page=>({op:'page',pager:0,page})),
  'ui/toast':[0,1,0,2],
  'ui/breadcrumbs':[1,0,0,1],
  'ui/drawer':[0,1,2], 'ui/dialog':[0,0], 'ui/popover':[0,1,2], 'ui/tooltip':[0,0],
  'ui/accordion':[], 'ui/tabs':[[1,true],[0,false],[2,true]], 'ui/carousel':[], 'ui/disclosure':[],
  counter: [2, 1, 1, 0, 2],
  players: [2, 0, 1, 0],
  market: [3, 3, 5, 2, 4, 2, 2, 0, 0, 1],
  launch: [{ op:'drop', source:0, target:2 }, 3, 5, 4, 1, 2, [0, 'Maya'], 5, 0, 1, [0, ' Add haptics '], 1,
    [0, 'Publish the build'], [1, 'Kai'], [2, 'Done'], [3, 5], [4, true], 1, 3, 4, 1, 2],
  profile: [[0, '👩‍💻'], 0, [0, '👩‍💻!'], 0],
  registration: [0, [0, 'A@B.C'], 0, [0, 'Ada May'], { op: 'blur', field: 0 }, 0, [0, 'reserved'], [1, 2], [2, true], 0, 1, 0, [0, 'Ada'], 0, 0],
  pairs: [0, 6, 6, 12, 0, 6, 1, 3, 2, 11, 4, 8, 5, 7, 9, 10, 12, 13],
}

// JOT invokes a release-mode Rust build before comparing the same trace.
for (const [id, steps] of Object.entries(traces)) {
  test('edited and compiled ' + id + ' produce identical frames and state', async () => {
    const source = join(kit, 'examples', id + '.jot')
    let folder = join(kit, 'build', id)
    if (process.env.JOT) {
      folder = join(kit, 'build', 'native-preview-' + id)
      const cli = Bun.spawnSync([process.env.JOT, 'build', source, '-o', folder, '--target', 'wasm', '--release'],
        { stdout: 'ignore', stderr: 'inherit' })
      expect(cli.success).toBeTrue()
    }
    await compare(await Bun.file(source).text(), join(folder, 'screen.wasm'), steps)
  }, process.env.JOT ? 60_000 : 5_000)
}

test('reject unbounded work without losing the running example', async () => {
  const app = await open()
  const load = (script: string) => {
    const { program, diagnostics } = compileExample(`>> script [type=jot]:
  ${script}
<< script
>> document:
  > text: &answer <
<< document
`)
    expect(diagnostics).toEqual([])
    return app({ op: 'load', program })
  }
  expect(load('state answer = 42').ok).toBeTrue()
  expect(load('fn forever(n: Int) -> Int { forever(n + 1) }\n  derive answer = forever(0)').error.code).toBe('preview-limit')
  expect(load('let big = "'.concat('x'.repeat(4096), '"\n  derive answer = big.replaceAll("x", big)')).error.code).toBe('preview-limit')
  expect(app({ op: 'view' }).view.children[0].content).toEqual(['42'])
  expect(app({ op: 'restore', saved: {} }).ok).toBeFalse()
  app.close()
})

test('the preview only accepts checked, standalone, offline examples', () => {
  for (const source of [
    '>> document:\n  > button [on.press=@nav.back]: Back <\n<< document',
    'x'.repeat(32769), '>> document:\n  > button [on.press=@missing]: Hi <\n<< document',
    '>> document:\n  > link [url="https://example.org"]: Website <\n<< document',
    '>> script [type=jot]:\n  import { secret } from "./local.jots"\n<< script\n>> document:\n  > text: &secret <\n<< document',
  ]) {
    const { diagnostics, program } = compileExample(source)
    expect(program).toBeNull()
    expect(diagnostics.some(x => x.severity === 'error')).toBeTrue()
  }
})

test('a live style change keeps items and revokes old drag handles without accepting new instructions', async () => {
  const source = await Bun.file(join(kit, 'examples/ui/drag.jot')).text()
  const app = await open()
  try {
    const compiled = (s:string) => {
      const {program,diagnostics} = compileExample(s)
      expect(diagnostics).toEqual([])
      return program!
    }
    const plain = compiled(source)
    const changed = compiled(source.replace('radius=sm', 'radius=lg color=accent color^tablet=success'))
    const move = {op:'drop',source:0,target:1,revision:0}
    expect(app({op:'load',program:plain}).ok).toBeTrue()
    expect(app(move).ok).toBeTrue()
    const before = app({op:'save'})
    const repaint = {op:'restyle',document:changed.document,revision:before.revision}
    const out = app(repaint)
    expect(out.ok).toBeTrue()
    expect(out.revision).toBe(before.revision+1)
    expect(JSON.stringify(out.view)).toContain('"success"')
    expect(app({op:'save'}).saved.model).toEqual(before.saved.model)
    expect(app(repaint).error.code).toBe('stale-event')
    expect(app({...move,source:1,target:0,revision:before.revision}).error.code).toBe('stale-event')
    const wrong = compiled(source.replace('Trip prep <', 'Different heading <'))
    expect(app({...repaint,document:wrong.document,revision:out.revision}).error.code).toBe('different-program')
    const injected = JSON.parse(JSON.stringify(changed.document).replace('"color":"accent"','"color":{"$expr":{"kind":"name","name":"done"}}'))
    expect(app({...repaint,document:injected,revision:out.revision}).error.code).toBe('different-program')
    expect(app({op:'view'})).toEqual(out)
    expect(app({...move,source:1,target:0,revision:out.revision}).ok).toBeTrue()
  } finally { app.close() }
})

test('restyling preserves a page and a live checkbox', async () => {
  for (const [sample,action] of [
    ['pagination',{op:'page',pager:0,page:2}],
    ['tabs',{op:'edit',field:1,value:true}],
  ] as const) {
    const source = await Bun.file(join(kit, 'examples/ui', sample+'.jot')).text()
    const app = await open()
    try {
      const program = playable(compileExample(source).program!)
      expect(app({op:'load',program}).ok).toBeTrue()
      expect(app({...action,revision:0}).ok).toBeTrue()
      const before = app({op:'save'})
      const changed = playable(compileExample('>> meta [theme=juniper]\n'+source.replace('radius=md','bg=brand radius=xl')).program!)
      const result = app({op:'restyle',document:changed.document,revision:before.revision})
      expect(result.ok).toBeTrue()
      expect(app({op:'save'}).saved.model).toEqual(before.saved.model)
      expect(result.view.meta.theme).toBe('juniper')
      expect(JSON.stringify(result.view)).toContain('"bg":"brand"')
      const typed = changed.document as Record<string, unknown>
      for (const meta of [{theme:'unknown'}, {theme:'iris', title:'extra'}, {theme:{$expr:'unchecked'}}]) {
        const bad = app({op:'restyle',document:{...typed, meta},revision:result.revision})
        expect(bad.ok).toBeFalse()
        expect(app({op:'view'})).toEqual(result)
      }
      expect(app({op:'restyle',document:program.document,revision:result.revision}).ok).toBeTrue()
    } finally { app.close() }
  }
})

test('layout changes preserve values and reject incompatible or unchecked options atomically', async () => {
  for (const [sample,change,cases] of [
    ['drawer', {attrs:{edge:'bottom',presentation:'full',keepOpen:true,cancel:'Done'}}, [
      {attrs:{presentation:'modal'}}, {attrs:{edge:'top'}}, {attrs:{keepOpen:'yes'}},
      {attrs:{width:310}}, {attrs:{cancel:{$expr:{kind:'name',name:'untrusted'}}}},
    ]],
    ['tabs', {variant:'underline'}, [{variant:'expanded'},{variant:{kind:'expression'}}]],
    ['carousel', {variant:'gallery',attrs:{viewer:'lightbox'}}, [
      {variant:'pile'},{attrs:{loop:false}},{attrs:{viewer:'unknown'}},{attrs:{viewer:false}},
      {attrs:{viewer:{$expr:{kind:'name',name:'untrusted'}}}},
    ]],
    ['pagination', {variant:'compact'}, [{variant:'all'},{attrs:{window:2}},{attrs:{pages:1}}]],
  ] as const) {
    const app = await open()
    const source = await Bun.file(join(kit,'examples/ui',sample+'.jot')).text()
    const program = playable(compileExample(source).program!)
    const update = (document:unknown,patch:{variant?:unknown,attrs?:object}) =>
      JSON.parse(JSON.stringify(document, (_,v) => v?.tag === sample
        ? { ...v, ...patch, ...(patch.attrs && {attrs:{...v.attrs,...patch.attrs}}) } : v))
    try {
      expect(app({op:'load',program}).ok).toBeTrue()
      const before = app({op:'save'})
      const document = update(program.document,change)
      if (sample === 'pagination') delete document.children.find((n:any)=>n.tag===sample).attrs.window
      const result = app({op:'restyle',document,revision:before.revision})
      expect(result.ok).toBeTrue()
      expect(app({op:'save'}).saved.model).toEqual(before.saved.model)
      for (const patch of cases) {
        const failed = app({op:'restyle',document:update(document,patch),revision:result.revision})
        expect(failed.ok).toBeFalse()
        expect(app({op:'view'})).toEqual(result)
      }
    } finally { app.close() }
  }
})

test('edited code binds the actual typed failure, propagates early returns and wraps Int', async () => {
  const src = await Bun.file(join(kit,'tests/language/core.jot')).text()
  const {program, diagnostics} = compileExample(src)
  expect(diagnostics).toEqual([])
  const app = await open()
  try {
    const first = app({op:'load',program:playable(program!)})
    expect(first.ok).toBe(true)
    expect(first.view.children.slice(4).map((n:any)=>n.content.join('')))
      .toEqual(['1 Last pair TooMany Negative','-2147483648','7'])
    expect([0,1,2].map((event,revision)=>app({op:'press',revision,event}).view.children[0].content[0]))
      .toEqual(['5','4','0'])
  } finally { app.close() }
})

test('editing a launch title validates against the other current titles without publishing them on the field', async () => {
  const source = await Bun.file(join(kit, 'examples/launch.jot')).text()
  const {program, diagnostics} = compileExample(source)
  expect(diagnostics).toEqual([])
  const app = await open()
  try {
    const frame = app({op:'load',program})
    function find(node:any, predicate:(n:any)=>boolean):any {
      if (predicate(node)) return node
      for (const child of node.children ?? []) {
        const match = find(child,predicate)
        if (match) return match
      }
    }
    const add = find(frame.view,(n:any)=>n.on?.press?.action === 'create')
    const form = app({op:'press',revision:frame.revision,event:add.on.press.event})
    const title = find(form.view,(n:any)=>n.field===0)
    expect(title.attrs.validateWith).toBeUndefined()
    expect(JSON.stringify(title)).not.toContain('Test offline saves')
    const duplicate = app({op:'edit',revision:form.revision,field:0,value:'   TEST OFFLINE SAVES  '})
    const rejected = app({op:'submit',revision:duplicate.revision,form:0})
    expect(rejected.error.detail[0].error.detail).toBe('A task with this name already exists.')
    const changed = app({op:'edit',revision:rejected.revision,field:0,value:'New work'})
    expect(app({op:'submit',revision:changed.revision,form:0}).ok).toBe(true)
  } finally { app.close() }
})

test('restore uses the current script and checks every writable preview field before publishing', async () => {
  const source = await Bun.file(join(kit, 'examples/launch.jot')).text()
  const app = await open()
  function load(code: string) {
    const {program,diagnostics} = compileExample(code)
    expect(diagnostics.filter(d => d.severity === 'error')).toEqual([])
    const out = app({op:'load',program})
    expect(out.ok).toBeTrue()
    return out
  }
  try {
    load(source)
    expect(app({op:'drop',source:0,target:2,revision:0}).ok).toBeTrue()
    const {saved} = app({op:'save'})
    expect(saved.model.changes).toHaveLength(1)
    const changed = source.replace('Tide launch','My launch').replace('    task.points\n','    task.points * 2\n')
    load(changed)
    const restored = app({op:'restore',saved})
    expect(restored.ok).toBeTrue()
    expect(JSON.stringify(restored.view)).toContain('My launch')
    expect(JSON.stringify(restored.view)).toContain('24')
    expect(app({op:'save'}).saved).toEqual(saved)
    const before = app({op:'view'})
    for (const corrupt of [
      (s:any) => { delete s.model.tasks[0].id },
      (s:any) => { s.model.tasks.push({...s.model.tasks[0]}) },
      (s:any) => { s.model.tasks[1].urgent = 'yes' },
      (s:any) => { s.model.nextId = 2147483648 },
      (s:any) => { s.model.changes[0].before[0].points = 0.5 },
      (s:any) => { s.model.changes[0].before = Array(1025).fill(s.model.tasks[0]) },
      (s:any) => { s.model.query = 'é'.repeat(32769) },
      (s:any) => { s.model.extra = true },
      (s:any) => { s.layout.cells.tasks = 'String' },
      (s:any) => { s.schema = 'unknown' },
    ]) {
      const copy = structuredClone(saved)
      corrupt(copy)
      expect(app({op:'restore',saved:copy}).ok, String(corrupt)).toBeFalse()
      expect(app({op:'view'})).toEqual(before)
      expect(app({op:'save'}).saved).toEqual(saved)
    }
    const undo = (node:any):any => node.attrs?.part === 'undo' ? node : node.children?.map(undo).find(Boolean)
    const event = undo(before.view)?.on.press.event
    expect(event).toBeNumber()
    expect(app({op:'press',revision:before.revision,event}).ok).toBeTrue()
    const undone = app({op:'save'}).saved
    expect(undone.model.changes).toHaveLength(0)
    load(changed)
    expect(app({op:'restore',saved:undone}).ok).toBeTrue()
    expect(app({op:'save'}).saved.model).toEqual(undone.model)
  } finally { app.close() }
})

test('empty collections retain their declared element type across preview upgrades', async () => {
  const app = await open()
  const load = (type:string) => {
    const {program,diagnostics} = compileExample(`>> script [type=jot]:
  state values: ${type}[] = []
<< script
>> document:
  > text: &values.length <
<< document
`)
    expect(diagnostics.filter(d => d.severity === 'error')).toEqual([])
    expect(app({op:'load',program}).ok).toBeTrue()
  }
  try {
    load('String')
    const {saved} = app({op:'save'})
    load('Int')
    expect(app({op:'restore',saved}).error.code).toBe('incompatible-save')
    expect(app({op:'view'}).revision).toBe(0)
    load('String')
    expect(app({op:'restore',saved}).ok).toBeTrue()
  } finally { app.close() }
})
