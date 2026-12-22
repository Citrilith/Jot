// Run every journey with its own server, seat inventory and sessions.
const assert = require('node:assert/strict')
const {spawn,execFileSync} = require('node:child_process')
const {once} = require('node:events')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {randomBytes,createHash} = require('node:crypto')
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
  const base = await response.json()
  const {revision,document} = base
  assert.equal(base.scenes,undefined)
  assert.equal(base.styles.hero?.material,undefined)
  const visual = {...headers,'JotKit-Visuals':'1'}
  const modern = {...visual,'JotKit-Presentations':'1'}
  const directory = require('../views/expo.json')
  const rects = zone => directory.filter(b=>b.zone===zone).map(({x,y,w,h})=>[x,y,w,h])
  let largest = 0
  const scene = async (query='',capabilities=visual) => {
    const res = await get('/view'+query,{headers:capabilities})
    assert.equal(res.status,200)
    const raw = Buffer.from(await res.arrayBuffer())
    assert.ok(raw.length <= 512*1024, query+' exceeds the 512 KiB native document limit')
    largest = Math.max(largest, raw.length)
    const body = JSON.parse(raw.toString('utf8'))
    assert.equal(body.revision,revision)
    return body
  }
  const schedule = await scene()
  assert.equal(schedule.styles.hero.material,'regular')
  assert.equal(schedule.styles.hero.scene,'arcade')
  assert.ok(schedule.scenes.arcade)
  const venue = '?page=map&room=alley'
  for (const capabilities of [headers,visual,{...headers,'JotKit-Presentations':'1'}]) {
    const legacy = await scene(venue,capabilities)
    assert.equal(legacy.exhibits,undefined)
    assert.ok(Object.values(legacy.styles).every(style => !('presentation' in style)))
    assert.match(JSON.stringify(legacy.document),/page=expo&hall=alley/)
  }
  const map = await scene(venue,modern)
  assert.equal(map.styles.schedule.presentation,'building')
  assert.deepEqual(map.exhibits,{'3':rects('Expo Hall'),'4':rects('Artist Alley')})
  assert.equal(map.exhibits['3'].length,216)
  assert.equal(map.exhibits['4'].length,240)
  const faire = await scene('?page=expo&hall=alley',modern)
  assert.equal(faire.styles.halls.presentation,'segments')
  assert.equal(faire.styles.directory.presentation,'directory')
  assert.equal(faire.atlas.label,'Artist Alley · Level 4')
  const ticket = await scene('?page=tickets')
  assert.equal(ticket.styles.intro.scene,'badge')
  assert.match(ticket.scenes.badge.label,/Mira/)
  const booth = '?page=expo&booth=A02'
  const plain = await (await get('/view'+booth,{headers})).json()
  assert.equal(plain.atlas,undefined)
  assert.match(JSON.stringify(plain.document),/Moonlit Margins/)
  function directoryLinks(node) {
    if (node.attrs?.part === 'directory') {
      return node.children.filter(n => n.tag==='link').map(n=>n.attrs.url)
    }
    return (node.children || []).flatMap(directoryLinks)
  }
  const rectangle = ({id,x,y,w,h})=>[id,x,y,w,h]
  const assets = new Set()
  for (const [query,id,zone,level] of [
    ['?page=expo','1812','Expo Hall',3],
    ['?page=expo&hall=alley','L20','Artist Alley',4]
  ]) {
    const rows = directory.filter(b=>b.zone===zone)
    const expected = rows.map(b=>'/desk?page=expo&booth='+b.id)
    const detail = '?page=expo&booth='+id
    for (const capabilities of [headers,visual,{...headers,'JotKit-Presentations':'1'}]) {
      const legacy = await scene(detail,capabilities)
      assert.equal(legacy.atlas,undefined)
      assert.equal(legacy.styles.atlasBoard,undefined)
      assert.doesNotMatch(JSON.stringify(legacy.document),/atlasBoard|Pinch to zoom|Tap the selected name/)
      assert.deepEqual(directoryLinks(legacy.document),expected)
    }
    const initial = (await scene(query,modern)).atlas
    const {atlas,document:doc} = await scene(detail,modern)
    assert.deepEqual(directoryLinks(doc),expected)
    assert.match(JSON.stringify(doc),/atlasBoard/)
    assert.equal(initial.asset,atlas.asset)
    assert.ok(!initial.points.some(p=>p.selected))
    assert.equal(atlas.label,zone+' · Level '+level)
    assert.deepEqual(atlas.points.filter(p=>p.selected).map(p=>p.id),[id])
    assert.deepEqual(atlas.points.map(rectangle),rows.map(rectangle))
    assets.add(atlas.asset)
    const image = '/artwork/'+atlas.asset
    assert.equal((await get(image)).status,401)
    const res = await get(image,{headers})
    assert.equal(res.headers.get('content-type'),'image/png')
    const png = Buffer.from(await res.arrayBuffer())
    assert.ok(png.length <= 4*1024*1024)
    assert.equal(createHash('sha256').update(png).digest('hex'),atlas.asset)
    assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[atlas.width*2,atlas.height*2])
  }
  assert.equal(assets.size,2)
  assert.equal((await get('/artwork/'+'0'.repeat(64),{headers})).status,404)
  assert.equal((await get('/view?page=expo&hall=alley&booth=101',{headers:visual})).status,400)
  console.log('PASS Legacy directories, 216 + 240 footprints, both protected maps. Largest native view '+largest+' / 524288 bytes.')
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
  assert.equal((await get('/snapshot?after=1',{headers})).status,204)
  assert.equal((await get('/snapshot?after=bad',{headers})).status,400)
  assert.equal((await get('/snapshot?after=1')).status,401)
  assert.match(await send(lost),/CC-00001/)
  assert.equal((await (await get('/snapshot?after=1',{headers})).json()).cursor,2)
  assert.equal((await get('/snapshot?after=2',{headers})).status,204)
  assert.match(await send(lost),/CC-00001/)
  assert.match(await send(intent('cancel',3,1)),/No reservations yet/)
  assert.match(await send(intent('book',3)),/CC-00003/)
  const stale = await send(intent('cancel',3,1))
  assert.match(stale,/This ticket has changed/)
  assert.match(stale,/CC-00003/)
  const filtered = await send(intent('find',7,0,{search:'Convergence Prize'}))
  assert.match(filtered,/Convergence Prize Final/)
  assert.doesNotMatch(filtered,/Convergence Open|q=Convergence/)
  const filteredRoute = '?day=1&track=Panels'
  const mark = await get('/view'+filteredRoute,post(intent('book',1001),modern))
  const saved = await mark.json()
  assert.equal(saved.path,'/desk'+filteredRoute)
  assert.equal(saved.submitHere,true)
  assert.match(JSON.stringify(saved.document),/Saved ✓/)
  const unmark = await get('/view?page=plan',post(intent('cancel',1001),modern))
  assert.equal((await unmark.json()).path,'/desk?page=plan')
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
    else execFileSync(process.execPath,[path.join(__dirname,suite+'.cjs'),address.origin],{stdio:'inherit',timeout:suite === 'ios-web' ? 300000 : 120000})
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
  for (const name of ['protocol','web','motion','expo','fonts']) await isolated(name)
  if (process.argv.includes('--ios')) await isolated('ios-web')
}
main().catch(error=>{console.error(error); process.exitCode=1})
