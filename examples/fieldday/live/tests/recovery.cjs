// Headless macOS test. Set FIELDDAY_NATIVE_RECOVERY to the compiled nativeRecovery.swift
// peer, FIELDDAY_SERVER to a server-ui build, and JOT_WIRE_CONFIG to a generated JotWire.json.
// Each case runs a temporary event. The native client and the web reader use separate sessions.
const assert = require('node:assert/strict')
const {spawn} = require('node:child_process')
const {once} = require('node:events')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const {buffer} = require('node:stream/consumers')
const {createInterface} = require('node:readline')

const live = path.resolve(__dirname, '..')
const server = process.env.FIELDDAY_SERVER || path.join(live, 'build/fieldday-server')
const native = process.env.FIELDDAY_NATIVE_RECOVERY
const config = process.env.JOT_WIRE_CONFIG || path.join(live, 'build/ios-sim-app/JotApp.app/JotWire.json')
const email = 'reader@example.test'

function launch(exe, args, env = {}) {
  const child = spawn(exe, args, {stdio:['pipe','pipe','inherit'], env, timeout:30000, killSignal:'SIGKILL'})
  const lines = createInterface({input:child.stdout})[Symbol.asyncIterator]()
  const done = once(child, 'exit')
  return {child, done, line:async () => (await lines.next()).value}
}

function testConfig(root, port) {
  const settings = JSON.parse(fs.readFileSync(config,'utf8'))
  assert.equal(settings.storage, 'fieldday')
  // Never use a paired phone's address, certificate or sign-in configuration.
  for (const key of ['origin','caCertificate','appLogin','appGuest','signInPartner']) delete settings[key]
  Object.assign(settings, {transport:'loopback-demo-v1', port, portVariable:'FIELDDAY_PORT'})
  assert.equal(settings.serverViews?.updates, 'notify', 'Rebuild the current Fieldday app with ios/build.sh')
  const copy = path.join(root,'JotWire.json')
  fs.writeFileSync(copy, JSON.stringify(settings))
  return copy
}

function checkMarker(folder, request) {
  const files = fs.readdirSync(folder)
  assert.equal(files.length, 1)
  assert.match(files[0], /^view-[0-9a-f]{64}$/)
  assert.match(request, /^[0-9a-f]{48}$/)
  assert.equal(fs.readFileSync(path.join(folder,files[0]),'utf8'), request)
}

// A second client renders each new release. Writing release.txt alone doesn't retire a pin.
async function expire(url, views, pin) {
  const login = await fetch(url+'login', {method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({account:'desk'})})
  assert.equal(login.status, 200)
  const headers = {Authorization:'Bearer '+(await login.json()).token}
  const releases = new Set([pin])
  for (let i=1; i<=8; ++i) {
    fs.writeFileSync(path.join(views,'release.txt'), 'release-'+i)
    const response = await fetch(url+'view', {headers})
    assert.equal(response.status, 200)
    releases.add((await response.json()).revision)
  }
  assert.equal(releases.size, 9)
  const old = await fetch(url+'view', {headers:{...headers,'JotWire-Layout':pin}})
  assert.equal(old.status, 409)
  assert.equal((await old.json()).code, 'layout-expired')
}

async function webTickets(url) {
  const login = await fetch(url+'desk/login', {
    method:'POST', headers:{Origin:new URL(url).origin}, redirect:'manual',
    body:new URLSearchParams({account:'mira'})
  })
  assert.equal(login.status, 303)
  const cookie = login.headers.get('set-cookie').split(';')[0]
  const page = await fetch(url+'desk?page=tickets', {headers:{cookie}})
  assert.equal(page.status, 200)
  const html = await page.text()
  assert.match(html, /My tickets/)
  assert.match(html, /Riverfront photo walk/)
  assert.equal(html.split(email).length-1, 1)
}

async function journey(cold) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jot-recovery-'))
  const views = path.join(root,'views'), data = path.join(root,'event.json')
  const site = path.join(root,'site'), directory = path.join(root,'client')
  const posts = [], lookups = []
  let service, peer, relay, relayError
  try {
    fs.cpSync(path.join(live,'views'), views, {recursive:true})
    fs.rmSync(path.join(views,'edition.txt'), {force:true})
    fs.mkdirSync(site)
    fs.writeFileSync(path.join(site,'index.html'), '<!doctype html>')
    service = launch(server,['--site',site,'--views',views,'--data',data,'--port','0','--confirm-layouts'])
    const url = await service.line()
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/$/)

    // Forward only to this disposable authority. Drop the complete response after the
    // upstream read succeeds, so the client can't tell whether the reservation committed.
    relay = http.createServer(async (req, res) => {
      try {
        const headers = {}
        for (const key of ['authorization','content-type','jotl-accept','jotwire-layout','jotwire-poll',
          'jotkit-visuals','jotkit-presentations']) {
          if (req.headers[key]) headers[key] = req.headers[key]
        }
        const body = req.method === 'POST' ? await buffer(req) : undefined
        const form = req.url === '/view' && body ? JSON.parse(body) : null
        // The ID must already be on disk before the server can commit.
        if (form) checkMarker(folder, form.request)
        const answer = await fetch(url+req.url.slice(1), {method:req.method, headers, body, redirect:'manual'})
        const bytes = Buffer.from(await answer.arrayBuffer())
        if (form) {
          posts.push({pin:headers['jotwire-layout'], form, status:answer.status})
          if (posts.length === 1 && answer.status === 200) return res.destroy()
        }
        if (req.url === '/view/receipt') lookups.push({match:JSON.parse(body), result:JSON.parse(bytes)})
        for (const key of ['content-type','jotl-version']) {
          if (answer.headers.has(key)) res.setHeader(key,answer.headers.get(key))
        }
        res.writeHead(answer.status)
        res.end(bytes)
      } catch (error) { relayError = error; res.destroy() }
    })
    relay.listen(0,'127.0.0.1')
    await once(relay,'listening')
    const port = relay.address().port
    const folder = path.join(directory,'Fieldday-'+port)
    const env = {JOT_WIRE_CONFIG:testConfig(root,port), FIELDDAY_TEST_ROOT:directory, FIELDDAY_PORT:String(port)}
    peer = launch(native,[],env)
    const first = await peer.line()
    if (relayError) throw relayError
    assert.equal(first, 'DROPPED')
    assert.equal(posts.length, 1)
    const {pin,form,status} = posts[0]
    assert.equal(status, 200)
    assert.equal(form.path, '/desk/book')
    assert.match(pin, /^[0-9a-f]{64}$/)
    checkMarker(folder,form.request)
    const committed = fs.readFileSync(data,'utf8')
    const state = JSON.parse(committed)
    assert.equal(state.tickets.filter(t => t.session === 1 && t.email === email).length, 1)
    assert.equal(Object.keys(state.receipts).length, 1)
    if (cold) {
      peer.child.kill('SIGKILL')
      assert.deepEqual(await peer.done,[null,'SIGKILL'])
    }
    await expire(url,views,pin)
    if (cold) peer = launch(native,['--reopen'],env)
    else peer.child.stdin.end('retry\n')
    assert.equal(await peer.line(), 'CONFIRMED')
    assert.deepEqual(await peer.done,[0,null])
    if (relayError) throw relayError
    assert.deepEqual(posts, cold ? [posts[0]] : [posts[0],{pin,form,status:409}])
    const match = {event:state.event, request:form.request}
    assert.deepEqual(lookups,[{match, result:{...match,applied:true}}])
    assert.deepEqual(fs.readdirSync(folder), [])
    await webTickets(url)
    assert.equal(fs.readFileSync(data,'utf8'), committed)
    console.log('PASS', cold ? 'Relaunch' : 'Retry', 'confirmed one booking on native and web after eight updates.')
  } finally {
    for (const item of [peer,service]) {
      if (!item) continue
      if (item.child.exitCode === null && item.child.signalCode === null) item.child.kill()
      await item.done
    }
    if (relay) { relay.close(); relay.closeAllConnections() }
    fs.rmSync(root,{recursive:true,force:true})
  }
}

async function run() {
  assert.ok(native, 'Set FIELDDAY_NATIVE_RECOVERY to the compiled nativeRecovery.swift peer.')
  for (const file of [native,server,config]) fs.accessSync(file)
  await journey(false)
  await journey(true)
}

run().catch(error => { console.error(error); process.exitCode = 1 })
