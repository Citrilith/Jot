// Browser half of liveViewsJourney.swift. Use a private copy of both views
// under a temporary test directory, never a live event or published site.
const {chromium} = require('playwright')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const {FIELDDAY_TEST_ORIGIN:origin, FIELDDAY_TEST_GUEST:guest, FIELDDAY_SPKI:pin,
  FIELDDAY_TEST_ROOT:root, ...env} = process.env
const wait = ms => new Promise(resolve => setTimeout(resolve,ms))
const data = () => JSON.parse(fs.readFileSync(path.join(root,'event.json'),'utf8')).board
const agent = path.join(root,'views','edition.txt')
async function observe(cursor) {
  for(let i=0;i<450;i++){
    if(data().cursor===cursor) return
    await wait(100)
  }
  throw Error('Missing check-in transition')
}

async function run() {
  assert.equal(new URL(origin).protocol,'https:')
  assert.equal(data().cursor,1)
  assert.ok(!fs.existsSync(agent))
  const browser = await chromium.launch({headless:true, executablePath:env.CHROMIUM_PATH || undefined,env,
    args:pin ? ['--ignore-certificate-errors-spki-list='+pin] : []})
  try {
    const page = await browser.newPage({javaScriptEnabled:false,serviceWorkers:'block',viewport:{width:1280,height:950}})
    page.setDefaultTimeout(8000)
    const submit = op => page.locator('form[action="/desk/'+op+'"] button').click()
    const screen = async (title,first,file) => {
      await page.goto(origin+'/desk')
      assert.equal(await page.locator('h1').first().textContent(),title)
      assert.equal(await page.locator('article h3').first().textContent(),first)
      assert.equal(await page.locator('script').count(),0)
      await page.screenshot({path:path.join(root,file+'.png'),fullPage:true})
    }
    await page.goto(origin+'/desk')
    await page.selectOption('[name=account]','mira')
    await page.fill('input[name=password]',guest)
    await submit('login')
    await screen('Common Ground','Riverfront photo walk','day')
    await page.goto(origin+'/desk?page=reserve&id=1')
    await page.fill('input[name=name]','Riley Park')
    await page.fill('input[name=email]','riley@example.test')
    await submit('book')
    assert.equal(data().cursor,2)
    assert.ok((await page.innerText('body')).includes('Riley Park'))
    console.log('READY Guest booked on the web')
    await observe(3)
    await page.reload()
    assert.ok((await page.innerText('body')).includes('Checked in'))
    assert.ok(data().tickets.find(t=>t.name==='Riley Park').inside)
    fs.writeFileSync(agent+'.next','afterhours\n',{flag:'wx'})
    fs.renameSync(agent+'.next',agent)
    await screen('After Hours','Sunset acoustic set','night')
    console.log('Web confirmed check-in and switched to After Hours')
    await observe(4)
    assert.equal(data().tickets.find(t=>t.name==='Riley Park').inside,false)
    await page.goto(origin+'/desk?page=tickets')
    assert.ok((await page.innerText('body')).includes('Riley Park'))
    assert.ok(!(await page.innerText('body')).includes('Checked in'))
    fs.unlinkSync(agent)
    await screen('Common Ground','Riverfront photo walk','restored')
    assert.equal(data().cursor,4)
    console.log('PASS Guest ticket updated twice and original layout restored in the same browser session')
  } finally { await browser.close() }
}
run().catch(err=>{
  console.error(err.stack?.match(/liveViewsPeer\.cjs:\d+/)?.[0],String(err.message).split('\n')[0].replaceAll(guest||'\0','[private]'))
  process.exitCode=1
})
