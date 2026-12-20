import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, linkSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const target = process.env.CARGO_TARGET_DIR || fileURLToPath(new URL('../cli/target', import.meta.url))
const cli = process.env.JOT_BIN || resolve(target,'release',process.platform === 'win32' ? 'jot.exe' : 'jot')
const fixture = name => fileURLToPath(new URL('./hydration/'+name+'.jot',import.meta.url))
const read = file => readFileSync(file,'utf8')
function workspace(t) {
  const temp = mkdtempSync(join(tmpdir(),'jot-bundle-'))
  t.after(()=>rmSync(temp,{recursive:true,force:true}))
  return {temp, build(entry,mode,flags=[],out='build') {
    const folder = join(temp,out)
    const result = spawnSync(cli,['build',entry,'--target',mode,'--report','--offline','-o',folder,...flags],{encoding:'utf8'})
    assert.equal(result.status,0,result.stderr)
    const report = JSON.parse(read(join(folder,'bundle.json')))
    assert.equal(report.version,1)
    assert.equal(report.target,mode)
    assert.ok(!JSON.stringify(report).includes(temp))
    const sums = {screen:0,page:0,shared:0,style:0,embedded:0,alternative:0}
    for(const file of report.files) {
      assert.ok(!file.path.includes('.jot-model'))
      const actual = readFileSync(join(folder,file.path))
      assert.equal(file.bytes,actual.length)
      assert.equal(file.sha256,createHash('sha256').update(actual).digest('hex'))
      sums[file.role] += file.bytes
    }
    assert.equal(report.pageBytes,sums.page+sums.screen)
    assert.equal(report.sharedScriptBytes,sums.shared)
    assert.equal(report.optionalStyleBytes,sums.style)
    return report
  }}
}

test('unchanged native inputs and pages keep mtimes, a same-length edit still rebuilds',t=>{
  const {temp,build} = workspace(t)
  const source = join(temp,'reader.jot')
  const content = name=>'>> document:\n  > text: '+name+' <\n<< document\n'
  writeFileSync(source,content('Oak'))
  const initial = build(source,'html',['--release'])
  assert.deepEqual(initial.files.map(f=>f.role),['page','embedded'])
  const folder = join(temp,'build')
  const paths = ['bundle.json','initial.html','index.html','.jot-model/screen.rs','.jot-model/Cargo.toml','.jot-model/runtime/Cargo.toml']
    .map(file=>join(folder,file))
  const saved = new Date(1580000000000)
  for (const file of paths) utimesSync(file,saved,saved)
  writeFileSync(join(folder,'screen.wasm'),'leftover')
  writeFileSync(join(folder,'unrelated.txt'),'private')
  assert.deepEqual(build(source,'html',['--release']),initial)
  for (const file of paths) assert.equal(statSync(file).mtimeMs,saved.getTime(),file)
  const original = join(temp,'prior.html')
  linkSync(join(folder,'index.html'),original)
  writeFileSync(source,content('Ash'))
  const changed = build(source,'html',['--release'])
  assert.notDeepEqual(changed,initial)
  assert.match(read(original),/>Oak</)
  assert.match(read(join(folder,'index.html')),/>Ash</)
  assert.equal(read(join(folder,'unrelated.txt')),'private')
})

test('an independent host can be cached for multiple screen modules by URL',t=>{
  const {temp,build} = workspace(t)
  const flags = ['--prerender','--shared-host']
  const one = build(fixture('home'),'wasm',flags,'catalog')
  const two = build(fixture('note'),'wasm',flags,'notes')
  const common = row=>row.path.startsWith('host/')
  assert.deepEqual(one.files.filter(common),two.files.filter(common))
  assert.equal(one.files.filter(common).length,5)
  assert.deepEqual(one.files.filter(f=>f.role==='screen').map(f=>f.path),['initial.html','screen.wasm'])
  assert.ok(one.sharedScriptBytes>0 && one.optionalStyleBytes>0)
  const page = build(fixture('home'),'web',['--prerender'],'standalone')
  assert.equal(page.sharedScriptBytes,0)
  assert.deepEqual(page.files.map(f=>f.role),['page','embedded','embedded'])
  assert.ok(page.files[0].bytes > one.pageBytes)
  assert.ok(!existsSync(join(temp,'standalone','host')))
})

test('browser output flags cannot produce a misleading server manifest',t=>{
  const {temp} = workspace(t)
  for (const args of [['--target','html','--shared-host'],['--target','native','--report']]) {
    const result = spawnSync(cli,['build',fixture('gallery'),...args,'-o',join(temp,'bad')],{encoding:'utf8'})
    assert.notEqual(result.status,0)
    assert.match(result.stderr,/--shared-host|--report/)
  }
  assert.ok(!existsSync(join(temp,'bad')))
})
