import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { readFileSync } from 'node:fs'
import { once } from 'node:events'
import { openModel } from '../../host/wasm.mjs'

/** Run both instances live. Pass a single service reply to both only after
 * verifying that they asked for exactly the same work and produced equal views. */
export async function openGroup({native,wasm}) {
  const run=await openModel(readFileSync(wasm))
  const child=spawn(native,[],{stdio:['pipe','pipe','inherit']})
  const done=once(child,'exit')
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]()
  let frame, count=0
  async function step(message, fault) {
    const out=run(message)
    child.stdin.write(JSON.stringify(message)+'\n')
    const result=await lines.next()
    assert.ok(!result.done,'The native account app stopped.')
    assert.deepEqual(JSON.parse(result.value),out)
    assert.equal(out.error?.code,fault,JSON.stringify([message,out.error]))
    frame=out
    count++
    return out
  }
  function screen(screen,op,values={},fault){
    return step({op:'screen',screen,message:{op,revision:frame.screens[screen].revision,...values}},fault)
  }
  function login(active=true) {
    return step({op:'session',revision:frame.revision,active})
  }
  function check(name) {
    for(const [id,title] of Object.entries({home:'Welcome, ',profile:'Hello, ',settings:'Settings for '})){
      const page=frame.screens[id]
      assert.equal(page.view.children[0].content.join(''),title+name)
      assert.equal(page.reads,undefined)
      assert.equal(page.writes,undefined)
    }
  }
  async function close(){
    run.close()
    child.stdin.end()
    const [code]=await done
    assert.equal(code,0)
  }
  return {step,screen,login,check,close,get frame(){return frame},get count(){return count}}
}
