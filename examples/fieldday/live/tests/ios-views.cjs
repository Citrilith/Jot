// Real SwiftUI interaction, using a booted disposable simulator only.
// Never open Simulator.app or direct keyboard events at the user's desktop.
// Pass --gatehouse for the door-list journey. FIELDDAY_USE_INSTALLED=1
// requires the existing app on the simulator to match JOT_APP.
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
  function flatten(n,bar=false) {
    bar = bar || n.type==='NavigationBar'
    return [{...n,bar},...(n.children||[]).flatMap(child=>flatten(child,bar))]
  }
  return flatten(tree[0])
}
const mid = n=>n.frame.y+n.frame.height/2
// AXe sometimes flattens the navigation bar into the app root.
const inBar = n=>n.bar || (mid(n)>44 && mid(n)<158)
const shortcut = label=>n=>['Button','PopUpButton'].includes(n.type) && n.AXLabel===label && inBar(n)
const back = n=>n.type==='Button' && inBar(n) && n.frame.x<50 &&
  (/backbutton/i.test(n.AXUniqueId) || /\bback\b/i.test(n.AXLabel) ||
    ['Fieldday','Program','Event desk','Organizer','After Hours','Common Ground'].includes(n.AXLabel))
async function find(match,label) {
  const deadline = Date.now() + 15000
  do {
    const n = controls().find(match)
    if (n) return n
    await sleep(240)
  } while(Date.now()<deadline)
  throw Error('Missing '+label)
}
const wait = (type,label)=>find(n=>n.type===type && n.AXLabel===label,type+' '+label)
const titleBar = title=>find(n=>inBar(n) && n.AXLabel===title &&
  ['Heading','NavigationBar','StaticText'].includes(n.type),'title '+title)
async function press({frame,enabled},label) {
  assert.notEqual(enabled,false)
  const {x,y,width,height} = frame
  assert.ok(y > 0 && y + height/2 < 880, 'Expected visible '+label)
  axe('tap','-x',String(Math.round(x+width/2)),'-y',String(Math.round(y+height/2)))
  await sleep(550)
}
const tap = async (type,label)=>press(await wait(type,label),label)
const toolbar = async label=>press(await find(shortcut(label),'toolbar '+label),label)
const goBack = async ()=>press(await find(back,'system Back'),'Back')
function shot(name) {
  if(process.env.FIELDDAY_SHOTS) sim('io',id,'screenshot',path.join(process.env.FIELDDAY_SHOTS,'native-'+name+'.png'))
}
async function capture(title,first,name) {
  await wait('Heading', title)
  await find(shortcut('Organizer'),'Organizer shortcut')
  const nodes = controls()
  const events = nodes.filter(n=>n.type==='Heading' && ['Riverfront photo walk','Sunset acoustic set'].includes(n.AXLabel))
  assert.equal(events[0]?.AXLabel,first)
  assert.ok(nodes.some(shortcut('Navigation menu')))
  assert.equal(nodes.some(shortcut('New session')),title==='After Hours')
  assert.ok(!nodes.some(n=>n.type==='Link' && ['Fieldday','Program','Organizer','+ New session'].includes(n.AXLabel)),
    'Native shortcuts must replace inline site navigation')
  assert.ok(!nodes.some(n=>['Sign out','Live view','More options','Back','Reload'].includes(n.AXLabel)),
    'Root should have no duplicate account actions or bottom controls')
  shot(name)
}

async function tapContent(match,label) {
  // Scroll the isolated app until its content is clear of the system bars.
  // Never retry a tap that could have committed a check-in.
  for(let i=0;i<6;i++) {
    const node = await find(match,label)
    const {width,height} = controls()[0].frame
    const y = mid(node)
    const lower = y>=Math.min(height-65,880)
    if(y>120 && !lower) return press(node,label)
    const x = String(Math.round(width/2))
    axe('swipe','--start-x',x,'--start-y',String(Math.round(height*(lower ? 0.75 : 0.3))),
      '--end-x',x,'--end-y',String(Math.round(height*(lower ? 0.36 : 0.69))),'--duration','0.5')
    await sleep(600)
  }
  throw Error('Cannot scroll to '+label)
}

async function gatehouse(selector,data) {
  const state = ()=>JSON.parse(fs.readFileSync(data,'utf8'))
  const before = state()
  const guest = before.tickets.find(t=>t.session===1 && !t.inside)
  assert.ok(guest)
  const tally = count=>find(n=>n.AXLabel===count+' of 2 checked in','attendance '+count)
  const guestAction = label=>tapContent((n,index,nodes)=>{
    if(n.type!=='Button' || n.AXLabel!==label) return false
    // Both tickets may have an Undo button. Target the guest just admitted.
    const name = nodes.slice(0,index).reverse().find(row=>before.tickets.some(t=>t.name===row.AXLabel))
    return name?.AXLabel===guest.name
  },label+' for '+guest.name)
  fs.writeFileSync(selector,'gatehouse')
  await wait('StaticText','Update available')
  await wait('Heading','Common Ground')
  assert.ok(!controls().some(n=>n.AXLabel==='Gatehouse'))
  await tap('Button','Update')
  await wait('Heading','Gatehouse')
  await wait('Heading','Riverfront photo walk')
  await tally(1)
  await find(shortcut('Navigation menu'),'native navigation menu')
  shot('gatehouse')
  await tapContent(n=>n.type==='Link' && n.AXLabel==='Guest list','first guest list')
  await titleBar('Event desk')
  await find(back,'system Back on the guest list')
  await wait('Heading','Expected')
  await wait('Heading','Checked in')
  await tally(1)
  shot('door')
  assert.deepEqual(state(),before,'Opening the new UI must not mutate the event')
  await guestAction('Check in')
  await tally(2)
  assert.equal(state().tickets.find(t=>t.id===guest.id).inside,true)
  await guestAction('Undo check-in')
  await tally(1)
  await goBack()
  await wait('Heading','Gatehouse')
  await tally(1)
  const after = state()
  assert.equal(after.cursor,before.cursor+2)
  assert.deepEqual(after.tickets,before.tickets)
  console.log('PASS Gatehouse offered, accepted and used for check-in, undo and native Back in one launch.')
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
    const app = process.env.JOT_APP || path.join(live,'build/ios-sim-app/JotApp.app')
    if(process.env.FIELDDAY_USE_INSTALLED==='1') {
      const installed = sim('get_app_container',id,bundle,'app').trim()
      for(const file of ['JotApp','JotWire.json','JotNavigation.json']) {
        assert.ok(fs.readFileSync(path.join(app,file)).equals(fs.readFileSync(path.join(installed,file))),
          'Installed app differs from JOT_APP in '+file)
      }
      console.log('Verified installed simulator build. Skipped installation.')
    } else sim('install',id,app)
    run('xcrun',['simctl','launch','--terminate-running-process',id,bundle],{SIMCTL_CHILD_FIELDDAY_PORT:url.port})
    launched = true
    await sleep(1300)
    await tap('Button','Studio, Event desk')
    await capture('Common Ground','Riverfront photo walk','day')
    if(process.argv.includes('--gatehouse')) {
      await gatehouse(selector,path.join(dir,'event.json'))
      return
    }
    await tap('RadioButton','Music')
    await wait('Heading','Sunset acoustic set')
    await sleep(300)
    assert.ok(!controls().some(back),'A filter selection should stay at the same navigation depth')
    assert.ok(!controls().some(n=>n.AXLabel==='Riverfront photo walk'))
    await tap('RadioButton','All')
    await wait('Heading','Riverfront photo walk')
    await toolbar('Organizer')
    await titleBar('Event desk')
    await tap('Link','+ New session')
    await titleBar('New session')
    await find(back,'system Back in the nested editor')
    assert.ok(!controls().some(n=>n.type==='Link' && /Back to organizer/.test(n.AXLabel)))
    shot('editor')
    await goBack()
    await titleBar('Event desk')
    await find(back,'system Back on the organizer screen')
    shot('organizer')
    const {width,height} = controls()[0].frame
    const y = String(Math.round(height*0.42))
    axe('swipe','--start-x','1','--start-y',y,'--end-x',String(Math.round(width*0.9)),'--end-y',y,'--duration','0.5')
    await sleep(750)
    await wait('Heading','Common Ground')
    await toolbar('Navigation menu')
    await wait('Button','Work offline')
    assert.ok(!controls().some(n=>n.AXLabel==='Use built-in app'))
    await tap('Button','Work offline')
    await wait('StaticText','Offline editor')
    assert.equal((await wait('Button','Done')).enabled,false)
    await tap('Button','Reconnect')
    await wait('StaticText','Live')
    await tap('Button','Done')
    await wait('Heading','Common Ground')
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
    await toolbar('Navigation menu')
    await tap('Button','Update')
    await capture('After Hours','Sunset acoustic set','night')
    await toolbar('New session')
    await titleBar('New session')
    await goBack()
    await wait('Heading','After Hours')
    fs.unlinkSync(selector)
    await wait('StaticText','Update available')
    await capture('After Hours','Sunset acoustic set','night-available')
    await tap('Button','Update')
    await capture('Common Ground','Riverfront photo walk','restored')
    // Release changes should preserve the current route and its native Back target.
    await toolbar('Organizer')
    await titleBar('Event desk')
    fs.writeFileSync(path.join(views,'release.txt'),'new-release')
    await wait('StaticText','Update available')
    await titleBar('Event desk')
    shot('release')
    await sleep(11000)
    assert.ok(!controls().some(n=>n.AXLabel==='Update available'))
    await toolbar('Navigation menu')
    await tap('Button','Update')
    await titleBar('Event desk')
    await sleep(3500)
    assert.ok(!controls().some(n=>n.AXLabel==='Update available'))
    await goBack()
    await wait('Heading','Common Ground')
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'event.json'))).cursor,1)
    console.log('PASS Native toolbar, nested Back, edge swipe, offline sheet and in-place releases via menu and toast in one launch.')
  } catch(error) {
    if (launched) shot('error')
    throw error
  } finally {
    if(launched) sim('terminate',id,bundle)
    if(server.exitCode===null && server.kill()) await once(server,'exit')
    fs.rmSync(dir,{recursive:true,force:true})
  }
}
runTest().catch(error=>{console.error(error);process.exitCode=1})
