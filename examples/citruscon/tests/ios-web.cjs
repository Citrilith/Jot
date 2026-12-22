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
  return execFileSync(cmd, args, {encoding:'utf8',timeout:30000,env:{...process.env,...env}})
}
const sim = (...args) => run('xcrun',['simctl',...args])
const axe = (...args) => run(process.env.AXE || 'axe',[...args,'--udid',udid])
function shot(name) {
  if (process.env.CITRUS_SHOTS) sim('io',udid,'screenshot',path.join(process.env.CITRUS_SHOTS,'ios-'+name+'.png'))
}
async function find(type, label) {
  const deadline = Date.now()+15000
  while (Date.now()<deadline) {
    const [tree] = JSON.parse(axe('describe-ui'))
    function visit(n) {
      if (n.type === type && n.AXLabel === label) return n
      for (const child of n.children || []) {
        const node = visit(child)
        if (node) return node
      }
    }
    const node = tree?.AXLabel === 'Fieldday' && visit(tree)
    if (node) return node
    await sleep(200)
  }
  throw Error('Missing '+type+' '+label)
}
async function tap(type,label) {
  const {frame:{x,y,width,height},enabled} = await find(type,label)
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
    run('xcrun',['simctl','launch','--terminate-running-process',udid,bundle],{SIMCTL_CHILD_FIELDDAY_PORT:url.port,SIMCTL_CHILD_CITRUSCON_PORT:url.port})
    launched = true
    await sleep(1450)
    if (picker) await tap('RadioButton','CitrusCon')
    await tap('Button','Mira, Guest')
    await find('Heading','CitrusCon')
    await find('Link','Expo')
    await find('Link','Sat, Aug 21')
    if (picker) {
      await tap('Button','Play the CitrusCon arcade machine. Score 0')
      await find('Button','Play the CitrusCon arcade machine. Score 100')
      await tap('Button','Pause animation')
      await find('Button','Resume animation')
      shot('schedule')
      await tap('Link','Tickets')
      await tap('Button','Mira’s CitrusCon weekend fan badge. Demo only. Flip badge.')
      await find('Button','Side quest. Find the arcade on Schedule. Can you score 500 points? Flip badge.')
      shot('quest')
      await tap('Link','Expo')
      await find('Button','A01 · Vellum & Vale')
      await find('Button','Zoom in')
      shot('expo')
      await tap('Button','Open full screen map')
      await tap('Button','Zoom in')
      await tap('Button','Fit map')
      await tap('Button','Close map')
      await tap('Button','A02 · Moonlit Margins')
      await find('Heading','Moonlit Margins')
      await tap('Link','Schedule')
      await find('Button','Play the CitrusCon arcade machine. Score 100')
    } else shot('schedule')
    await tap('Link','Inside AetherVale')
    await find('Button','Reserve seat')
    shot('details')
    await tap('Button','Reserve seat')
    await find('StaticText',webTicket)
    await find('StaticText','CC-00002')
    shot('tickets')
    await page.reload()
    assert.deepEqual(await page.locator('.code').allTextContents(),['CC-00002',webTicket])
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
