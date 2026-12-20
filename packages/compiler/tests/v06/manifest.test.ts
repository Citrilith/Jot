import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterAll, expect, it } from 'vitest'
import { compileProjectFile, resolveProject, scriptSettings } from '../../src/project'
import { parseProjectManifest, starterManifest } from '../../src/manifest'
import { readDataDocument } from '../../src/cli/data'

const root = mkdtempSync(join(tmpdir(), 'jot manifests '))
afterAll(() => rmSync(root, { recursive: true, force: true }))
function put(name: string, source: string) {
  const path = join(root, name)
  mkdirSync(dirname(path), { recursive:true })
  writeFileSync(path, source)
  return path
}
const local = starterManifest('local', { strict:true, appId:'test-counter' })
const page = '>> document:\n  > text: Hello <\n<< document\n'
it('selects the nearest manifest across formats and retains local overrides', () => {
  put('root/jotkit.json', '{"edition":"0.5","profile":"document"}')
  const file = put('root/kit/views/main.jot', page)
  const manifest = put('root/kit/jotkit.jd', local)
  put('root/kit/views/jot.config.json','{"profile":"template"}')
  expect(resolveProject(file)).toMatchObject({ manifest, edition:'0.6', profile:'template', strict:true })
  put('root/kit/jotkit.json', '{"edition":"0.6"}')
  expect(() => resolveProject(file)).toThrow('both jotkit.jd and jotkit.json')
})
it('reads inline and stacked JD fields and preserves service and style settings', () => {
  const manifest = put('app/jotkit.jd',local +
    '  # style\n    # tokens [colors: require]\n  # services\n    "app/api": "./api.json"\n')
  const path = put('app/main.jot','>> style [from="./shared.joss"]\n' + page)
  const config = resolveProject(path)
  expect(config.services?.get('app/api')).toBe('./api.json')
  put('app/shared.joss','.note [color="#175395"]')
  const result = compileProjectFile(path,{ check:true })
  expect(result.diagnostics.some(d => d.code === 'style-token' && d.severity === 'error')).toBe(true)
  expect(compileProjectFile(manifest,{ check:true, source:local }).diagnostics).toEqual([])
  expect(compileProjectFile(manifest,{ check:true, source:local+'  strict: false' }).diagnostics[0])
    .toMatchObject({ line:6, file:manifest, code:'invalid-config' })
})
it('uses a JD boundary for both legacy and new import paths', () => {
  put('outer/jotkit.json','{"edition":"0.6","profile":"local"}')
  const path = put('outer/main.jot',page)
  put('outer/child/jotkit.jd',local)
  put('outer/child/thing.jots','export const x = 42')
  put('outer/child/theme.joss','.active [color=accent]')
  const settings = scriptSettings(path, resolveProject(path))
  expect(settings.readScript?.('./child/thing.jots', path)).toBeUndefined()
  expect(settings.readStyle?.('./child/theme.joss', path)).toBeUndefined()
})
it('rejects malformed nearest settings without falling back', () => {
  put('parent/jotkit.json','{"edition":"0.5"}')
  const path = put('parent/child/main.jot',page)
  for (const body of ['  edition: 0.6','  edition: "0.6"\n  strict: "true"', '  edition: "0.6"\n  # dependencies\n    # score\n    # score']) {
    put('parent/child/jotkit.jd','>> jotkit\n'+body)
    expect(compileProjectFile(path,{ check:true }).diagnostics[0]?.code).toBe('invalid-config')
  }
})
it('checks decoded JSON keys without changing quoted content or nested values', () => {
  const original = { display:'{ "a": false }', example:[{a:'"b":1'},{a:2}] }
  expect(parseProjectManifest(JSON.stringify(original),'jotkit.json')).toEqual(original)
  expect(() => parseProjectManifest('{"a":{"v":1,"\\u0076":2}}','jotkit.json')).toThrow(/Duplicate/)
})
it('resolves JD imports using ordinary local files and rejects a link or child project', () => {
  const source = '>> import [data: "./sub/values.jd"]\n>> entry\n  name: &data.name'
  const path = put('data/main.jd',source)
  put('data/sub/values.jd','>> values [name: Lake]')
  expect(readDataDocument(path).project()).toEqual({name:'Lake'})
  const fromBuffer = compileProjectFile(path,{check:true, source, buffer: file => file.endsWith('values.jd') ? '>> labels [name: 007]' : undefined})
  expect(fromBuffer.diagnostics[0]).toMatchObject({file:join(root,'data/sub/values.jd'), code:'jd-leading-zero'})
  put('data/sub/jotkit.jd',local)
  expect(() => readDataDocument(path)).toThrow(/missing-file/)
  if (process.platform !== 'win32') {
    symlinkSync(join(root,'data/sub'),join(root,'data/link'))
    expect(() => readDataDocument(path,source.replace('sub/','link/'))).toThrow(/missing-file/)
  }
})
