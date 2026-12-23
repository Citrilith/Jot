// Only for an already booted, disposable Fieldday simulator. Never opens Simulator.app.
// Use a fresh loopback CitrusCon instance. The web and native users are both Mira.
const assert = require('node:assert/strict')
const {execFileSync} = require('node:child_process')
const {chromium} = require('playwright')
const fs = require('node:fs')
const path = require('node:path')
const {setTimeout: sleep} = require('node:timers/promises')
const udid = process.env.IPHONE
const url = new URL(process.argv[2])
assert.equal(url.hostname,'127.0.0.1')
assert.ok(url.port && url.protocol === 'http:')
const bundle = 'com.citrilith.fieldday'
function run(cmd, args, env = {}) {
  return execFileSync(cmd, args, {encoding:'utf8',timeout:30000,maxBuffer:8*1024*1024,env:{...process.env,...env}})
}
const sim = (...args) => run('xcrun',['simctl',...args])
const axe = (...args) => run(process.env.AXE || 'axe',[...args,'--udid',udid])
function shot(name) {
  if (process.env.CITRUS_SHOTS) sim('io',udid,'screenshot',path.join(process.env.CITRUS_SHOTS,'ios-'+name+'.png'))
}
function controls() {
  const [tree] = JSON.parse(axe('describe-ui'))
  const flatten = n => [n,...(n.children || []).flatMap(flatten)]
  return tree?.AXLabel === 'Fieldday' ? flatten(tree) : []
}
async function find(type, label, condition = () => true) {
  const deadline = Date.now()+16000
  while (Date.now()<deadline) {
    // AXe lists the underlying tab before the presented full-screen map.
    // Both have zoom controls and the same booth IDs. Target the frontmost one.
    const node = controls().findLast(n => n.type === type && n.AXLabel === label && condition(n))
    if (node) return node
    await sleep(250)
  }
  throw Error('Missing '+type+' '+label)
}
async function currentTab(label) {
  await find('RadioButton', label, n => Number(n.AXValue) === 1)
  const nodes = controls()
  const bar = nodes.find(n => n.AXLabel === 'Tab Bar')
  assert.ok(bar && bar.frame.y > 500,'Expected the native bottom tab bar')
  const tabs = nodes.filter(n => n.type === 'RadioButton' && n.frame.y >= bar.frame.y)
  assert.deepEqual(tabs.map(n => n.AXLabel), ['Schedule','My plan','Tickets','Map','Expo'])
  assert.ok(tabs.every(n => n.AXUniqueId),'Each tab needs a symbol')
  assert.ok(!nodes.some(n => n.type === 'Link' && n.AXLabel === 'Expo'),'No duplicate inline navigation')
  assert.ok(!nodes.some(n => n.type === 'Button' && n.frame.y < 108 && n.frame.x < 30),
    'Switching tabs and map selections must not push a new level')
}
async function tap(type,label,condition) {
  const {frame:{x,y,width,height},enabled} = await find(type,label,condition)
  assert.notEqual(enabled,false)
  assert.ok(y>44 && y+height/2<870)
  axe('tap','-x',String(Math.round(x+width/2)),'-y',String(Math.round(y+height/2)))
  await sleep(675)
}
async function main() {
  const devices = Object.values(JSON.parse(sim('list','devices','booted','-j')).devices).flat()
  assert.ok(devices.some(d => d.udid === udid && /^Fieldday isolated/.test(d.name)),
    'Requires a booted Fieldday isolated test simulator')
  const app = sim('get_app_container',udid,bundle,'app').trim()
  const cfg = JSON.parse(fs.readFileSync(path.join(app,'JotWire.json')))
  assert.equal(cfg.transport,'loopback-demo-v1')
  assert.equal(cfg.portVariable,'FIELDDAY_PORT')
  const picker = fs.existsSync(path.join(app,'JotEvents.json'))
  const browser = await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH || undefined})
  let launched = false
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(7000)
    await page.goto(url.origin+'/desk?page=details&id=3')
    await page.getByRole('button',{name:'Reserve seat'}).click()
    const webTicket = (await page.locator('.pass .code').innerText()).trim()
    assert.equal(webTicket,'CC-00001','Use a fresh test server')
    async function launch() {
      run('xcrun',['simctl','launch','--terminate-running-process',udid,bundle],{
        SIMCTL_CHILD_FIELDDAY_PORT:url.port,SIMCTL_CHILD_CITRUSCON_PORT:url.port})
      launched = true
      await sleep(1450)
    }
    await launch()
    if (picker) {
      await find('Heading','Choose event')
      await tap('Button','Fieldday')
      await find('StaticText','Common Ground')
      await tap('Button','CitrusCon')
      await find('StaticText','SEATTLE   /   AUG 21–22, 2027')
      await launch()
      await find('StaticText','SEATTLE   /   AUG 21–22, 2027')
      assert.ok(!controls().some(n => n.AXLabel === 'Common Ground'))
      shot('events')
      console.log('PASS Switching events and restoring CitrusCon at sign-in after cold launch.')
    }
    await tap('Button','Mira, Guest')
    await find('Heading','CitrusCon')
    if (picker) {
      await currentTab('Schedule')
      await tap('Button','Play the CitrusCon arcade machine. Score 0')
      await find('Button','Play the CitrusCon arcade machine. Score 100')
      await tap('Button','Pause animation')
      await find('Button','Resume animation')
      shot('schedule')
      // Multiple rows share this label, including rows outside the visible scroll area.
      const inSchedule = n => n.frame.y > 120 && n.frame.y + n.frame.height/2 < 780
      await tap('Button','+ Save',inSchedule)
      await find('Button','Saved ✓')
      await currentTab('Schedule')
      await tap('Button','Saved ✓',inSchedule)
      await find('Button','+ Save',inSchedule)
      await currentTab('Schedule')
      await tap('RadioButton','Sun, Aug 22')
      await find('RadioButton','Sun, Aug 22', n => Number(n.AXValue) === 1)
      await tap('Link','Panels')
      await currentTab('Schedule')
      await tap('Link','All')
      await tap('RadioButton','Sat, Aug 21')
      await find('Link','Inside AetherVale')
      await currentTab('Schedule')
      console.log('PASS Native bookmark toggle, day and track filters preserve the schedule tab.')
      await tap('Button','Guide')
      await find('Heading','Weekend guide')
      await tap('RadioButton','My plan')
      await currentTab('My plan')
      shot('plan')
      await tap('RadioButton','Tickets')
      await currentTab('Tickets')
      await tap('Button','Mira’s CitrusCon weekend fan badge. Demo only. Flip badge.')
      await find('Button','Side quest. Find the arcade on Schedule. Can you score 500 points? Flip badge.')
      shot('quest')
      await tap('RadioButton','Map')
      await currentTab('Map')
      await tap('Link','Tabletop Hall')
      await find('Heading','Tabletop Hall')
      await tap('Button','Show level 2')
      await find('Heading','The Forge')
      await currentTab('Map')
      shot('venue')
      for (const [level,label] of [[5,'Summit Stage'],[3,'Expo Hall'],[4,'Artist Alley']]) {
        await tap('Button','Show level '+level)
        await find('Heading',label)
        await currentTab('Map')
        shot('level-'+level)
      }
      console.log('PASS Native tabs, Guide and all five floors without pushing another page.')
      await tap('Link','Explore Artist Alley')
      await currentTab('Expo')
      await find('Button','A01 · Vellum & Vale')
      shot('alley')
      await tap('RadioButton','Expo Hall')
      await find('Button','101 · Orchard Arcade')
      await currentTab('Expo')
      shot('expo')
      await tap('Button','Open full screen map')
      await find('Button','Close map')
      const label = '101 · Orchard Arcade'
      const initial = await find('Button',label)
      await tap('Button','Zoom in')
      const zoomed = await find('Button',label, n => n.frame.width > initial.frame.width*1.8)
      await tap('Button',label, n=>n.AXUniqueId === 'atlas.101')
      await find('Button',label, n => n.AXUniqueId === 'atlas.selection')
      const after = await find('Button',label, n => n.AXUniqueId === 'atlas.101')
      for (const k of ['x','y','width','height']) {
        assert.ok(Math.abs(zoomed.frame[k]-after.frame[k]) < 2, 'Preserve viewport '+k)
      }
      shot('booth')
      await tap('Button',label, n => n.AXUniqueId === 'atlas.selection')
      await find('Button','Done')
      shot('place')
      await tap('Button','Done')
      await find('Button','Fit map')
      await tap('Button','Fit map')
      await tap('Button','Close map')
      await tap('RadioButton','Artist Alley')
      await tap('Button','A02 · Moonlit Margins')
      await find('Heading','Moonlit Margins')
      await currentTab('Expo')
      shot('selection')
      // Distinguish a directory result from the same button on the drawing behind it.
      await tap('Button','Map locations')
      await find('Button','Done')
      await tap('TextField',null, n => n.AXValue === 'Search by name or number')
      axe('type','L20')
      const result = n => n.AXUniqueId !== 'atlas.L20'
      await find('Button','L20 · Sam Noor',result)
      shot('directory')
      await tap('Button','L20 · Sam Noor',result)
      await find('Heading','Sam Noor')
      await currentTab('Expo')
      shot('sam')
      console.log('PASS Native directory search opens the last artist table on the correct floor.')
      console.log('PASS In-place inline and full-screen booth selection, preserving zoom and pan.')
      await tap('RadioButton','Schedule')
      await find('Button','Play the CitrusCon arcade machine. Score 100')
    } else shot('schedule')
    await tap('Link','Inside AetherVale')
    await find('Button','Reserve seat')
    shot('details')
    await tap('Button','Reserve seat')
    await find('StaticText',webTicket)
    if (picker) await currentTab('Tickets')
    // Tickets use the shared event cursor. Saving and removing the bookmark
    // consume changes two and three before the second reservation.
    const nativeTicket = picker ? 'CC-00004' : 'CC-00002'
    await find('StaticText',nativeTicket)
    shot('tickets')
    await page.reload()
    assert.deepEqual(await page.locator('.code').allTextContents(),[nativeTicket,webTicket])
    await page.locator('.pass a.danger').first().click()
    await page.locator('button.danger').click()
    assert.deepEqual(await page.locator('.code').allTextContents(),[webTicket])
    console.log('PASS Native navigation, ticket issued in Chromium seen on iOS, native booking visible after browser refresh, cancellation.')
  } finally {
    if (launched) sim('terminate',udid,bundle)
    await browser.close()
  }
}
main().catch(error=>{ console.error(error); process.exitCode=1 })
