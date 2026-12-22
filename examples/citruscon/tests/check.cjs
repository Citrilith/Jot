// Run every journey with its own server, seat inventory and sessions.
const assert = require('node:assert/strict')
const {spawn,execFileSync} = require('node:child_process')
const {once} = require('node:events')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {randomBytes} = require('node:crypto')
const binary = path.resolve(process.env.CARGO_TARGET_DIR || path.join(__dirname,'../target'),'debug/citruscon')
const post = (body,headers={}) => ({method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify(body)})

async function protocol(origin) {
  const get = (route,opts) => fetch(origin+route,opts)
  const html = await get('/desk?q='+encodeURIComponent('"><b>'))
  const source = await html.text()
  assert.ok(source.includes('&quot;&gt;&lt;b&gt;') && !source.includes('<b>'))
  const cookie = html.headers.get('set-cookie').split(';')[0]
  const form = new URLSearchParams({csrf:'bad',from:'/desk',id:3,version:0,request:'0'.repeat(48)})
  assert.equal((await get('/desk/book',{method:'POST',body:form,headers:{cookie}})).status,403)
  assert.equal((await get('/view')).status,401)
  assert.equal((await get('/login',post({account:'desk'}))).status,401)
  const {token} = await (await get('/login',post({account:'mira'}))).json()
  const headers = {Authorization:'Bearer '+token,'JOTL-Accept':'0.6'}
  const response = await get('/view',{headers})
  assert.equal(response.headers.get('JOTL-Version'),'0.6')
  assert.equal(response.headers.get('Cache-Control'),'no-store')
  const {revision,document} = await response.json()
  assert.match(revision,/^[0-9a-f]{64}$/)
  assert.equal(document.jotl,'0.6')
  const intent = (action,id,version=0,fields={}) => ({
    path:'/desk/'+action,id,version,request:randomBytes(24).toString('hex'),fields
  })
  async function send(body) {
    const res = await get('/view',post(body,headers))
    assert.equal(res.status,200)
    return JSON.stringify((await res.json()).document)
  }
  const lost = intent('book',3)
  assert.equal((await get('/view',post(lost,{...headers,'JotWire-Layout':'f'.repeat(64)}))).status,409)
  assert.equal((await (await get('/snapshot',{headers})).json()).cursor,1)
  assert.match(await send(lost),/CC-00001/)
  assert.match(await send(lost),/CC-00001/)
  assert.match(await send(intent('cancel',3,1)),/No reservations yet/)
  assert.match(await send(intent('book',3)),/CC-00003/)
  const stale = await send(intent('cancel',3,1))
  assert.match(stale,/This ticket has changed/)
  assert.match(stale,/CC-00003/)
  const filtered = await send(intent('find',7,0,{search:'Convergence Prize'}))
  assert.match(filtered,/Convergence Prize Final/)
  assert.doesNotMatch(filtered,/Convergence Open|q=Convergence/)
  assert.equal((await get('/logout',post({},headers))).status,204)
  assert.equal((await get('/view',{headers})).status,401)
  console.log('PASS Escaping, form protection, profile scope, revision pin, retry, stale cancellation, native search and logout.')
}

async function isolated(suite) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'citruscon-'))
  const child = spawn(binary,['--port','0','--data',path.join(dir,'demo.json')],{stdio:['ignore','pipe','inherit']})
  try {
    const [line] = await once(child.stdout,'data',{signal:AbortSignal.timeout(10000)})
    const address = new URL(line.toString().trim())
    assert.equal(address.hostname,'127.0.0.1')
    if (suite === 'protocol') await protocol(address.origin)
    else execFileSync(process.execPath,[path.join(__dirname,suite+'.cjs'),address.origin],{stdio:'inherit',timeout:120000})
  } finally {
    if (child.exitCode == null && child.signalCode == null) {
      const done = once(child,'exit')
      child.kill()
      await done
    }
    fs.rmSync(dir,{recursive:true,force:true})
  }
}
async function main() {
  assert.ok(fs.existsSync(binary),'Run cargo build in examples/citruscon first')
  for (const name of ['protocol','web','motion']) await isolated(name)
  if (process.argv.includes('--ios')) await isolated('ios-web')
}
main().catch(error=>{console.error(error); process.exitCode=1})
