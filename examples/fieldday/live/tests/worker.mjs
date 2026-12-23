// Exercise the actual generated worker with a temporary static site. No browser
// or running server is required for the cache isolation checks.
import {strict as assert} from 'node:assert'
import {execFileSync} from 'node:child_process'
import {test} from 'node:test'
import vm from 'node:vm'

function generate(version) {
  return execFileSync('python3',['-B','-c',`
from pathlib import Path
import sys, tempfile
import build

with tempfile.TemporaryDirectory() as tmp:
    public = Path(tmp)
    (public/'host').mkdir()
    for file in ['index.html', 'index.css', 'client.mjs', 'focus.js', 'draft.mjs',
                 'fieldday.wasm', 'host/dom.mjs', 'host/obsolete.mjs', 'session.json']:
        (public/file).write_text(sys.argv[1] if file == 'host/dom.mjs' else file)
    build.write_worker(public, {'dom.mjs'}, ['client.mjs', 'draft.mjs'])
    print((public/'offline-worker.js').read_text())
`,version],{cwd:new URL('../',import.meta.url),encoding:'utf8'})
}

const origin = 'http://127.0.0.1:4386'
function harness(script, existing=[]) {
  const handlers = {}, files = new Map(), names = new Set(existing)
  let claimed = false
  const self = {
    addEventListener(event,fn) { handlers[event] = fn },
    location:new URL(origin+'/offline-worker.js'),
    clients:{async claim(){claimed=true}},
  }
  const cache = {
    async addAll(requests) {
      for (const req of requests) {
        assert.equal(req.credentials,'omit')
        assert.equal(req.redirect,'error')
        assert.match(req.integrity,/^sha256-/)
        files.set(req.url,req)
      }
    },
    async match(req) {return files.get(req.url)},
  }
  const caches = {
    async open(name) {names.add(name);return cache},
    async keys() {return [...names]},
    async delete(name) {return names.delete(name)},
  }
  vm.runInNewContext(script,{self,caches,URL,Request,fetch:()=>{throw Error('offline')}})
  return {
    files,names,
    async install() {
      let done
      handlers.install({waitUntil(p){done=p}})
      await done
      handlers.activate({waitUntil(p){done=p}})
      await done
      assert.equal(claimed,true)
    },
    lookup(path,options) {
      let result
      const request=new Request(new URL(path,origin),options)
      handlers.fetch({request,respondWith(p){result=p}})
      return result
    },
  }
}

test('offline reload serves only built public assets and never intercepts account traffic',async()=>{
  const worker=harness(generate('first'))
  await worker.install()
  const files=['/','/client.mjs','/draft.mjs','/fieldday.wasm','/focus.js','/host/dom.mjs','/index.css']
  assert.deepEqual([...worker.files.keys()].sort(),files.map(p=>origin+p).sort())
  for (const file of files) assert.equal((await worker.lookup(file)).url,origin+file)
  for (const path of ['/snapshot','/snapshot?after=1','/commit','/receipt','/logout','/login',
    '/session.json','/host/obsolete.mjs','/client.mjs?token=private','https://other.test/']) {
    assert.equal(worker.lookup(path),undefined,path)
  }
  for (const options of [{method:'POST'},{headers:{authorization:'Bearer test'}},{headers:{range:'bytes=1-'}}]) {
    assert.equal(worker.lookup('/client.mjs',options),undefined)
  }
})

test('changing a module rotates the shell without deleting unrelated caches',async()=>{
  const first=harness(generate('first'))
  await first.install()
  const [old]=first.names
  const current=harness(generate('second'),[old,'other-site','fieldday-drafts'])
  await current.install()
  assert.equal(current.names.size,3)
  assert.ok(!current.names.has(old))
  assert.ok(current.names.has('other-site'))
  assert.ok(current.names.has('fieldday-drafts'))
})
