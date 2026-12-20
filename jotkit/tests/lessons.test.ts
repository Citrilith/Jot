import { expect, test } from 'bun:test'
import { join, resolve } from 'node:path'
import { compileExample } from '../../packages/compiler/src/jotscript'
import { assess, anchors } from '../site/lessons.mjs'
import { openModel } from '../host/wasm.mjs'

const kit = resolve(import.meta.dir, '..')
const wasm = Bun.file(process.env.JOT_PLAY_WASM || join(process.env.CARGO_TARGET_DIR || join(kit, 'play/target'),
  'wasm32-unknown-unknown/release/jot_play.wasm'))
const engine = await WebAssembly.compile(await wasm.arrayBuffer())
const lessons = {
  water: ['let goal = 8', 'let goal = 10'],
  market: ['let freeAt = 2000', 'let freeAt = 1000'],
  registration: ['if value.contains(" ")', 'if value.contains("/") { return Err("Remove the slash.") }\n    if value.contains(" ")'],
  pairs: ['on.press=@restart', 'on.press=@restart disabled={&moves.length == 0}'],
  launch: ['    task.points\n', '    if task.urgent { task.points * 2 } else { task.points }\n'],
}
for (const [id, [before, after]] of Object.entries(lessons)) {
  test(id + ' has working links, a failing first run and a passing behavior change', async () => {
    const file = Bun.file(join(kit, id === 'water' ? 'site' : 'examples', id + '.jot'))
    const input = await file.text()
    for (const anchor of anchors[id]) expect(input).toMatch(anchor)
    const starter = compileExample(input)
    expect(starter.diagnostics).toEqual([])
    await expect(assess(engine, starter.program, id)).rejects.toThrow()
    const changed = input.replace(before, after)
    const {program, diagnostics} = compileExample(changed)
    expect(diagnostics).toEqual([])
    const active = await openModel(engine)
    try {
      const start = active({ op:'load', program })
      expect(start.ok).toBe(true)
      const snapshot = active({ op:'save' })
      expect(await assess(engine, program, id)).toBeTruthy()
      expect(active({ op:'view' })).toEqual(start)
      expect(active({ op:'save' })).toEqual(snapshot)
    } finally { active.close() }
  })
}

test('the exercises accept equivalent code but reject a static imitation', async () => {
  const text = await Bun.file(join(kit, 'site/water.jot')).text()
  const program = (source: string) => compileExample(source).program
  expect(await assess(engine, program(text.replace('goal = 8','goal = 5 + 5')), 'water')).toBeTruthy()
  const fake = text.replace('&glasses / &goal','5 / 10')
  await expect(assess(engine, program(fake), 'water')).rejects.toThrow('Each tap')
})
