// Run after ./build.sh web. Only local files and loopback test fixtures are used.
import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createInterface } from 'node:readline'

const { chromium } = createRequire(import.meta.url)('playwright')
const build = resolve(process.argv[2] || 'build')
const local = pathToFileURL(join(build, 'Jot Voice.html')).href
const browser = await chromium.launch({headless:true, executablePath:process.env.PLAYWRIGHT_EXECUTABLE_PATH || undefined})
const issues = []
const snapshots = process.env.VOICE_ROOT
const button = (p, name) => p.getByRole('button', {name, exact:true})
const exact = (p, text) => p.getByText(text, {exact:true}).first().waitFor()
const prompt = async (p,text) => {
  await p.getByLabel('Request',{exact:true}).fill(text)
  await button(p, 'Send').click()
}
async function page(url, width = 390, dark = false) {
  const ctx = await browser.newContext({
    colorScheme: dark ? 'dark' : 'light', viewport:{ width, height:844 }, offline:url===local,
  })
  const p = await ctx.newPage()
  p.setDefaultTimeout(5000)
  p.on('pageerror', err => issues.push(err.message))
  p.on('request', r => {
    if (r.url() !== url && !r.url().startsWith('data:')) issues.push('Unexpected page request')
  })
  p.on('websocket', socket => {
    if (url === local || !socket.url().startsWith('ws://127.0.0.1:')) issues.push('Unexpected socket')
  })
  await p.goto(url)
  await exact(p,'Sunday hike')
  await exact(p,url===local?'Offline demo':'Connected')
  return p
}
async function exercise(p, second = p) {
  await button(p,'Trail map').click()
  await exact(second,'Checked Trail map.')
  await button(p,'Clear screen').click()
  await exact(second,'New screen')
  assert.equal(await second.locator('[data-part=panel]').count(),0)
  assert.equal(await button(second,'Clear screen').count(),0)
  await button(second,'Undo').click()
  await exact(p,'Sunday hike')
  assert.equal(await button(p,'Trail map').getAttribute('aria-pressed'),'true')
  await button(second,'Shopping list').click()
  await exact(p,'Groceries')
  await button(p,'Oats').click()
  await exact(second,'Checked Oats.')
  await button(second,'Add counter').click()
  await button(p,'Increase Guests').click()
  await exact(second,'Guests is now 1.')
  await button(second,'Undo').click()
  await exact(p,'Undid the last change.')
  assert.equal(await button(p,'Oats').getAttribute('aria-pressed'), 'true')
  assert(await button(p,'Decrease Guests').isDisabled())
  await prompt(p,'Listen for changes')
  await exact(p,'Try “Make a checklist: milk, bread, apples” or “Add a counter for guests”.')
  await exact(p,'Groceries')
  await prompt(p,'Add a choice Meet up: Morning, Afternoon')
  await button(second,'Afternoon').click()
  await exact(p,'Selected Afternoon.')
  await prompt(p,'Add a note Packing: Bring two coolers')
  await exact(second,'Bring two coolers')
  await prompt(p,'Rename this to Picnic')
  await exact(second,'Picnic')
  await prompt(p,'Add item ice')
  await button(second,'Ice').waitFor()
  await prompt(p,'Add a note Markup: <em>keep this text</em>')
  await exact(second,'<em>keep this text</em>')
  assert.equal(await second.locator('#surface em').count(),0)
  await prompt(p,'Add item ice')
  await exact(p,'Give each item a distinct label.')
  await prompt(p,'clear ui')
  await exact(second,'New screen')
  await button(second,'Undo').click()
  await exact(p,'Picnic')
  assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
}

let host
try {
  for (const width of [320,390,1280]) {
    const p = await page(local, width, width===390)
    if (snapshots) await p.screenshot({path:join(snapshots,'local-'+width+'.png')})
    await exercise(p)
    await p.reload()
    await exact(p,'Sunday hike')
    assert(await button(p,'Undo').isDisabled())
    await p.context().close()
    console.log('Offline room passed at',width)
  }
  host = spawn(join(build,'jot-voice'), ['--listen','127.0.0.1:0'], {
    env:{PATH:'/usr/bin:/bin'},stdio:['ignore','pipe','inherit'],
  })
  const lines=createInterface({input:host.stdout})
  const first=await Promise.race([
    once(lines,'line').then(([line])=>line),
    once(host,'exit').then(()=>{throw Error('Server exited early')}),
  ])
  const url=first.match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0]
  assert(url)
  const a=await page(url)
  const b=await page(url,1024,true)
  await exercise(a,b)
  await b.reload()
  await exact(b,'Picnic')
  await button(b,'Ice').click()
  await exact(a,'Checked Ice.')
  lines.close()
  console.log('Two-client Rust server and rejoin passed')
  assert.deepEqual(issues,[])
} finally {
  await browser.close()
  if (host?.exitCode === null) {
    const exit = once(host,'exit')
    host.kill('SIGINT')
    await exit
  }
}
