// Real SwiftUI interaction, using a booted disposable simulator only.
// Never open Simulator.app or direct keyboard events at the user's desktop.
const assert = require('node:assert/strict')
const {execFileSync,spawn} = require('node:child_process')
const {once} = require('node:events')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const id = process.env.IPHONE
const bundle = 'com.citrilith.fieldday'
const live = path.resolve(__dirname,'..')
const run = (command,args,env={}) => execFileSync(command,args,{
  encoding:'utf8',timeout:45000,env:{...process.env,...env}})
const sim = (...args) => run('xcrun',['simctl',...args])
const axe = (...args) => run(process.env.AXE || 'axe',[...args,'--udid',id])
const sleep = ms => new Promise(resolve=>setTimeout(resolve,ms))
function controls() {
  const tree = JSON.parse(axe('describe-ui'))
  if (tree[0]?.AXLabel !== 'Fieldday') return []
  function flatten(n) { return [n,...(n.children||[]).flatMap(flatten)] }
  return flatten(tree[0])
}
async function wait(type,label) {
  const deadline = Date.now() + 15000
  do {
    const n = controls().find(n=> n.type===type && n.AXLabel===label)
    if (n) return n
    await sleep(240)
  } while(Date.now()<deadline)
  throw Error('Missing '+type+' '+label)
}
async function tap(type,label) {
  const {frame,enabled} = await wait(type,label)
  assert.notEqual(enabled,false)
  const {x,y,width,height} = frame
  assert.ok(y > 0 && y + height/2 < 880, 'Expected visible '+label)
  axe('tap','-x',String(Math.round(x+width/2)),'-y',String(Math.round(y+height/2)))
}
async function capture(title,first,name) {
  await wait('Heading', title)
  const nodes = controls()
  const events = nodes.filter(n=>n.type==='Heading' && ['Riverfront photo walk','Sunset acoustic set'].includes(n.AXLabel))
  assert.equal(events[0]?.AXLabel,first)
  assert.ok(nodes.some(n=>n.type==='Link' && n.AXLabel==='Organizer'))
  // A snapped row width used to wrap Sign out into the following section.
  const mid = n=>n.frame.y+n.frame.height/2
  const profile = nodes.find(n=>n.type==='StaticText' && n.AXLabel==='Studio')
  const logout = nodes.find(n=>n.type==='Button' && n.AXLabel==='Sign out')
  assert.ok(Math.abs(mid(profile)-mid(logout)) < 4, 'The profile and Sign out should share a row')
  if(process.env.FIELDDAY_SHOTS) sim('io',id,'screenshot',path.join(process.env.FIELDDAY_SHOTS,'native-'+name+'.png'))
}
async function runTest() {
  const devices = JSON.parse(sim('list','devices','--json')).devices
  assert.ok(Object.values(devices).flat().some(d=>d.udid===id && d.state==='Booted' &&
    d.name.startsWith('Fieldday isolated ')), 'Use a booted, isolated Fieldday test simulator.')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'fieldday-views-'))
  const views = path.join(dir,'views')
  const selector = path.join(views,'edition.txt')
  fs.cpSync(path.join(live,'views'),views,{recursive:true})
  fs.rmSync(selector,{force:true})
  const server = spawn(process.env.FIELDDAY_SERVER || path.join(live,'build/fieldday-server'),[
    '--site', path.join(live,'build/public'),'--port','0','--data',path.join(dir,'event.json'),'--views',views
  ],{stdio:['ignore','pipe','inherit']})
  let launched = false
  try {
    const url = await new Promise((resolve,reject)=>{
      server.once('error',reject)
      server.once('exit',()=>reject(Error('Expected Fieldday server with server-ui feature')))
      server.stdout.once('data',b=>resolve(new URL(String(b).trim())))
    })
    assert.equal(url.hostname,'127.0.0.1')
    sim('install',id,process.env.JOT_APP || path.join(live,'build/ios-sim-app/JotApp.app'))
    run('xcrun',['simctl','launch','--terminate-running-process',id,bundle],{SIMCTL_CHILD_FIELDDAY_PORT:url.port})
    launched = true
    await sleep(1300)
    await tap('Button','Studio, Event desk')
    await capture('Common Ground','Riverfront photo walk','day')
    // A bad operator deployment must leave the last valid UI on screen.
    fs.writeFileSync(selector,'unavailable')
    await sleep(3600)
    assert.ok(!controls().some(n=>['Retry','Update available'].includes(n.AXLabel)))
    assert.ok(controls().some(n=>n.type==='Heading' && n.AXLabel==='Common Ground'))
    fs.writeFileSync(selector,'afterhours')
    await wait('StaticText','Update available')
    await capture('Common Ground','Riverfront photo walk','available')
    await tap('Button','Dismiss update')
    await sleep(3500)
    assert.ok(!controls().some(n=>n.AXLabel==='Update available'), 'Repeated notice after dismissal')
    await capture('Common Ground','Riverfront photo walk','later')
    await tap('PopUpButton','Live view')
    await tap('Button','Update')
    await capture('After Hours','Sunset acoustic set','night')
    await tap('Link','+ New session')
    await wait('Heading','New session')
    await tap('Button','Back')
    await wait('Heading','After Hours')
    fs.unlinkSync(selector)
    await wait('StaticText','Update available')
    await capture('After Hours','Sunset acoustic set','night-available')
    await tap('Button','Update')
    await capture('Common Ground','Riverfront photo walk','restored')
    // The release can change without a new template. Let the toast expire,
    // then accept the same offer from the menu.
    fs.writeFileSync(path.join(views,'release.txt'),'new-release')
    await wait('StaticText','Update available')
    await capture('Common Ground','Riverfront photo walk','release')
    await sleep(11000)
    assert.ok(!controls().some(n=>n.AXLabel==='Update available'))
    await tap('PopUpButton','Live view')
    await tap('Button','Update')
    await wait('Heading','Common Ground')
    await sleep(3500)
    assert.ok(!controls().some(n=>n.AXLabel==='Update available'))
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'event.json'))).cursor,1)
    console.log('PASS SwiftUI preserved the page, dismissed an update, applied it from the menu and restored the program from the toast in one launch.')
  } finally {
    if(launched) sim('terminate',id,bundle)
    if(server.exitCode===null && server.kill()) await once(server,'exit')
    fs.rmSync(dir,{recursive:true,force:true})
  }
}
runTest().catch(error=>{console.error(error);process.exitCode=1})
