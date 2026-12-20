// The Cargo artifact path is shared by screens with the same stem, even if
// the source directories and final publications have different owners.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {promisify} from 'node:util'
import {execFile} from 'node:child_process'
import {join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {openModel} from '../host/wasm.mjs'

test('concurrent builds of same-named screens cannot mix their native frame, source map or Wasm',async t=>{
  const temp=mkdtempSync(join(tmpdir(),'jot-build-many-'))
  t.after(()=>rmSync(temp,{force:true,recursive:true}))
  const target=process.env.CARGO_TARGET_DIR || fileURLToPath(new URL('../cli/target',import.meta.url))
  const env={...process.env,CARGO_TARGET_DIR:resolve(target)}
  const cli=process.env.JOT_BIN || resolve(target,'release',process.platform==='win32'?'jot.exe':'jot')
  const entries=Array.from({length:4},(_,i)=>{
    const folder=join(temp,'project-'+i)
    mkdirSync(folder)
    const entry=join(folder,'same.jot'),output=join(folder,'page')
    writeFileSync(join(folder,'jotkit.json'),'{"edition":"0.6","profile":"local"}')
    const title='Page '+i
    writeFileSync(entry,'\n'.repeat(i)+'>> script:\n  state count = '+i+'\n<< script\n>> document:\n  > heading.1: Page &count <\n<< document\n')
    return {title,i,entry,output}
  })
  async function build({title,i,entry,output}) {
    await promisify(execFile)(cli,['build',entry,'--target','wasm','--offline','--prerender','--report',...i%2?['--diagnostics']:[],'-o',output],{env})
    const read=file=>readFileSync(join(output,file),'utf8')
    assert.ok(read('initial.html').includes('>'+title+'</h1>'),title+' got '+read('initial.html'))
    if (i%2) assert.equal(JSON.parse(read('hydration.map.json')).nodes['screen/0'].line,5+i)
    const send=await openModel(readFileSync(join(output,'screen.wasm')))
    try {
      const frame=send({op:'view'})
      assert.equal(frame.view.children[0].content.join(''),title)
    } finally {send.close()}
  }
  // The second pass reuses generated sources without updating their mtimes.
  for (const group of [entries,[...entries].reverse()]) {
    const results=await Promise.allSettled(group.map(build))
    for(const result of results) if(result.status==='rejected') throw result.reason
  }
})
