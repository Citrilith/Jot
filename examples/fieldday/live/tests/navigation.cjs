// Run against an already booted, isolated Fieldday simulator. No Mac UI or keyboard.
// IPHONE=<udid> EVENT_QA=<optional screenshot directory> node tests/navigation.cjs
const {spawn,execFileSync}=require('node:child_process')
const {once}=require('node:events')
const fs=require('node:fs')
const path=require('node:path')
const os=require('node:os')
const assert=require('node:assert/strict')
const id=process.env.IPHONE, bundle='com.citrilith.fieldday'
const build=process.env.FIELDDAY_BUILD || path.resolve(__dirname,'../build')
const run=(cmd,args,env={})=>execFileSync(cmd,args,{encoding:'utf8',timeout:60000,env:{...process.env,...env}})
const sim=(op,...args)=>run('xcrun',['simctl',op,id,...args])
const axe=(...args)=>run(process.env.AXE || 'axe',[...args,'--udid',id])
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))
function shot(name) {
  if (process.env.EVENT_QA) run('xcrun',['simctl','io',id,'screenshot',path.join(process.env.EVENT_QA,'nav-'+name+'.png')])
}

function describe() {
  const tree=JSON.parse(axe('describe-ui'))
  if (tree[0]?.AXLabel!=='Fieldday') return []
  const rows=[]
  function collect(n,bar=false) {
    bar=bar||n.type==='NavigationBar'
    const {x,y,width,height}=n.frame||{}
    rows.push({...n,bar,cx:Math.round(x+width/2),cy:Math.round(y+height/2)})
    for (const c of n.children||[]) collect(c,bar)
  }
  tree.forEach(n=>collect(n))
  return rows
}
const text=label=>n=>n.AXLabel===label
const button=label=>n=>n.type==='Button' && text(label)(n)
const location=n=>n.type==='TextField' && n.AXLabel?.startsWith('Location')
// Some iOS versions flatten the navigation bar in the accessibility tree.
const inBar=n=>n.bar || (n.cy>44 && n.cy<158)
async function wait(match,label) {
  const end=Date.now()+10500
  do {
    const rows=describe()
    const node=rows.find(match)
    if (node) return {node,screen:rows[0].frame}
    await sleep(180)
  } while (Date.now()<end)
  throw Error('Missing iOS control '+label)
}
function swipe(x,y,endX,endY) {
  axe('swipe','--start-x',String(Math.round(x)),'--start-y',String(Math.round(y)),
    '--end-x',String(Math.round(endX)),'--end-y',String(Math.round(endY)),'--duration','0.5')
}
async function tap(match,label,fixed=false) {
  // Only retry scrolling. Never repeat a tap after an ambiguous AXe result.
  for (let i=0;i<6;i++) {
    const {node,screen}=await wait(match,label)
    const {cx,cy}=node
    const {width,height}=screen
    if (fixed || (cy>116 && cy<height-65)) {
      assert.ok(cx>0 && cx<width && cy>0 && cy<height,'Offscreen iOS control '+label)
      assert.notEqual(node.enabled,false,'Disabled iOS control '+label)
      axe('tap','-x',String(cx),'-y',String(cy))
      await sleep(550)
      return node
    }
    const up=cy>=height-65
    swipe(width/2,height*(up?0.83:0.25),width/2,height*(up?0.28:0.8))
    await sleep(600)
  }
  throw Error('Cannot scroll to '+label)
}
const press=label=>tap(button(label),label)
const toolbar=label=>tap(n=>['Button','PopUpButton'].includes(n.type)&&text(label)(n)&&inBar(n),label,true)
// Match only the system's leading control, never a Jot content or discard button.
const back=title=>tap(n=>n.type==='Button' && inBar(n) && n.frame.x<50 &&
  (n.AXLabel===title || /\bback\b/i.test(n.AXLabel) || /backbutton/i.test(n.AXUniqueId)),'Back to '+title,true)

;(async()=>{
  const devices=JSON.parse(run('xcrun',['simctl','list','devices','--json'])).devices
  assert.ok(Object.values(devices).flat().some(d=>d.udid===id && d.state==='Booted' &&
    d.name.startsWith('Fieldday isolated ')), 'Set IPHONE to a booted, isolated Fieldday test simulator')
  if (process.env.EVENT_QA) fs.mkdirSync(process.env.EVENT_QA,{recursive:true})
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fieldday-nav-'))
  const data=path.join(dir,'event.json')
  const state=()=>JSON.parse(fs.readFileSync(data,'utf8'))
  const server=spawn(path.join(build,'fieldday-server'),['--site',path.join(build,'public'),'--port','0','--data',data],
    {stdio:['ignore','pipe','inherit']})
  let launched=false
  try {
    const url=await new Promise((resolve,reject)=>{
      server.stdout.once('data',chunk=>resolve(String(chunk).trim()))
      server.once('error',reject)
      server.once('exit',()=>reject(Error('Server stopped')))
    })
    assert.match(url,/^http:\/\/127\.0\.0\.1:\d+\/$/)
    const port=new URL(url).port
    sim('install',process.env.JOT_APP || path.join(build,'ios-sim-app/JotApp.app'))
    run('xcrun',['simctl','launch','--terminate-running-process',id,bundle],{SIMCTL_CHILD_FIELDDAY_PORT:port})
    launched=true
    await sleep(1300)
    await press('Organizer, Event desk')
    await wait(text('Live'),'Live')
    await wait(text('Riverfront photo walk'),'shared program')
    await wait(button('Work offline'),'Work offline')
    const original=state()
    shot('program')
    await toolbar('Organizer')
    await wait(text('Booked, 2 / 12'),'organizer')
    await press('Edit session')
    await tap(location,'Location')
    const draft='Cedar Grove'
    axe('key-combo','--modifiers','227','--key','4')
    axe('type',draft)
    const saved=n=>location(n)&&n.AXValue===draft
    await wait(saved,'edited location')
    shot('editor')
    await back('Organizer')
    await wait(text('Booked, 2 / 12'),'organizer after Back')
    await wait(button('Resume draft'),'draft after Back')
    shot('back')
    await press('Resume draft')
    const {screen}=await wait(saved,'resumed location')
    swipe(1,screen.height*0.42,screen.width*0.9,screen.height*0.42)
    await sleep(750)
    await wait(text('Booked, 2 / 12'),'organizer after edge swipe')
    await wait(button('Resume draft'),'draft after edge swipe')
    shot('swipe')
    await back('Fieldday')
    await wait(text('Festival program'),'program after Back')
    const menu=await toolbar('Navigation menu')
    await wait(text('Sign out'),'Sign out in navigation menu')
    shot('menu')
    // The toolbar shortcut can still be present behind the expanded menu.
    await tap(n=>text('Organizer')(n) && ['Button','MenuItem'].includes(n.type) &&
      !n.bar && n.cy>menu.cy+20,'Organizer menu item',true)
    await wait(text('Booked, 2 / 12'),'organizer from menu')
    await wait(button('Resume draft'),'draft after menu navigation')
    shot('organizer')
    const file=path.join(sim('get_app_container',bundle,'data').trim(),'Library','Application Support',
      'Fieldday-'+port,'fieldday-desk-'+original.event+'.json')
    const disk=JSON.parse(fs.readFileSync(file,'utf8'))
    assert.equal(disk.drafts.length,1)
    assert.equal(disk.drafts[0].local.place,draft)
    assert.deepEqual(disk.queue,[])
    assert.ok(!disk.manual,'A navigation gesture started a save')
    assert.deepEqual(state(),original,'Navigation changed the shared event')
    console.log('PASS  Native toolbar, Back, edge swipe and menu preserved one local draft without publishing.')

    // Relaunch into a separate guest session. Keep the organizer's draft intact.
    run('xcrun',['simctl','launch','--terminate-running-process',id,bundle],{SIMCTL_CHILD_FIELDDAY_PORT:port})
    await sleep(1300)
    await press('Rowan, Guest')
    await wait(text('Festival program'),'guest program')
    assert.ok(!describe().some(button('Organizer')))
    await toolbar('My tickets')
    await wait(n=>n.type==='Heading' && n.cy>120 && text('My tickets')(n),'tickets')
    shot('tickets')
    await back('Fieldday')
    await wait(text('Festival program'),'guest program after Back')
    const reserve=n=>n.type==='Button' && /^Reserve($| Riverfront photo walk$)/.test(n.AXLabel)
    const name=n=>n.type==='TextField' && n.AXLabel?.startsWith('Full name')
    await tap(reserve,'reserve')
    await tap(name,'Full name')
    axe('type','Rowan')
    await wait(n=>name(n)&&n.AXValue==='Rowan','guest draft')
    await back('Fieldday')
    await wait(text('Festival program'),'program after leaving reservation')
    await tap(reserve,'reserve again')
    await wait(n=>name(n)&&n.AXValue==='Rowan','restored guest draft')
    shot('reservation')
    assert.deepEqual(state(),original,'Guest navigation reserved a seat')
    assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')),disk,'Guest changed the organizer draft')
    console.log('PASS  Guest toolbar, tickets and a reservation draft survived Back without booking a seat.')
  } catch (error) {
    if (launched) {
      shot('error')
      console.error(describe().filter(n=>n.AXLabel).map(n=>[n.type,n.AXLabel,n.AXValue,n.cx,n.cy,n.bar]).slice(0,45))
    }
    throw error
  } finally {
    try {
      if (launched) sim('terminate',bundle)
    } finally {
      if (server.pid && server.exitCode===null && server.kill()) await once(server,'exit')
      fs.rmSync(dir,{recursive:true,force:true})
    }
  }
})().catch(e=>{console.error(e);process.exitCode=1})
