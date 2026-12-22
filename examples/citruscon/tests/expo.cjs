// Real booth coordinates and URLs, using the same loopback server as web.cjs.
const assert = require('node:assert/strict')
const {chromium} = require('playwright')
const booths = require('../views/expo.json')
const origin = new URL(process.argv[2]).origin
assert.equal(new URL(origin).hostname, '127.0.0.1')
const atlas = origin + '/desk?page=expo'
const url = booth => atlas + '&booth=' + booth.id
const first = booths[0]
const last = booths.at(-1)

async function selected(page, booth) {
  await page.waitForURL(url(booth))
  await page.locator('.vendor h2').filter({hasText:booth.name}).waitFor()
  assert.equal(await page.locator('.directory a.listed').count(), 1)
  assert.equal(await page.locator('.directory a.listing').count(), booths.length - 1)
  for (const selector of ['.directory a.listed', '.chart .pin']) {
    const link = page.locator(selector + '[aria-current=page]')
    assert.equal(await link.evaluate(node => node.href), url(booth))
  }
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), page.viewportSize().width)
}

async function footprints(page) {
  const actual = await page.locator('.chart').evaluate(chart => {
    const {x,y,width,height} = chart.querySelector('img').getBoundingClientRect()
    return [...chart.querySelectorAll('.pin')].map(pin => {
      const box = pin.getBoundingClientRect()
      return [pin.href, Math.round((box.x-x)*1200/width), Math.round((box.y-y)*1440/height),
        Math.round(box.width*1200/width), Math.round(box.height*1440/height)]
    })
  })
  assert.deepEqual(actual, booths.map(b => [url(b), b.x, b.y, b.w, b.h]))
}

async function main() {
  const browser = await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH || undefined})
  const errors = []
  try {
    const phone = await browser.newPage({
      viewport:{width:320,height:680}, hasTouch:true, isMobile:true, reducedMotion:'reduce'
    })
    phone.setDefaultTimeout(8000)
    phone.on('pageerror', e => errors.push(e.message))
    await phone.goto(origin + '/desk?page=map')
    const venue = await phone.locator('.floorplan').elementHandle()
    const historyLength = await phone.evaluate(() => history.length)
    await phone.locator('.zones a').filter({hasText:'Tabletop Hall'}).tap()
    await phone.locator('.roomName').filter({hasText:'Tabletop Hall'}).waitFor()
    await phone.locator('.schedule a').filter({hasText:'Level 2'}).tap()
    await phone.locator('.roomName').filter({hasText:'The Forge'}).waitFor()
    assert.ok(await venue.evaluate(node => node === document.querySelector('.floorplan')))
    assert.equal(await phone.evaluate(() => history.length), historyLength)
    assert.match(phone.url(),/room=forge/)
    await phone.locator('.expoEntry').tap()
    await phone.locator('.expoQuery').waitFor()
    // Catch artwork/catalog drift even if the overlay and directory agree.
    const art = await phone.locator('.chart img').evaluate(async image => {
      const svg = await (await fetch(image.src)).text()
      const doc = new DOMParser().parseFromString(svg,'image/svg+xml')
      return Object.fromEntries([...doc.querySelectorAll('[data-footprint]')].map(g =>
        [g.id.replace(/^booth-/,''),g.getAttribute('data-footprint')]))
    })
    assert.deepEqual(art, Object.fromEntries(booths.map(b => [b.id,[b.x,b.y,b.w,b.h].join(' ')])))
    await footprints(phone)
    await phone.getByRole('button',{name:'Zoom in'}).tap()
    await footprints(phone)
    await phone.getByRole('button',{name:'Fit map'}).tap()
    await phone.locator('.pin').first().tap()
    await selected(phone, first)

    await phone.locator('.expoZone').selectOption(last.zone)
    await phone.locator('.expoCategory').selectOption(last.category)
    const expected = booths.filter(b => b.zone === last.zone && b.category === last.category)
    assert.equal(await phone.locator('.directory a:visible').count(), expected.length)
    await phone.locator('.expoQuery').fill('absent exhibitor')
    assert.equal(await phone.locator('.directory a:visible').count(), 0)
    await phone.locator('.expoQuery').fill(last.name)
    await phone.locator('.directory a').filter({hasText:last.name}).tap()
    await selected(phone, last)
    const pin = await phone.locator('.pin[aria-current=page]').boundingBox()
    assert.ok(pin.x>=0 && pin.y>=0 && pin.x+pin.width<=320 && pin.y+pin.height<=680,
      'Choosing a vendor scrolls the selected booth into view')
    await phone.goBack()
    await selected(phone, first)
    await phone.reload()
    await selected(phone, first)
    assert.deepEqual(errors, [])

    const desktop = await browser.newPage({viewport:{width:1280,height:920}, javaScriptEnabled:false})
    desktop.setDefaultTimeout(8000)
    await desktop.goto(atlas)
    await footprints(desktop)
    await desktop.locator('.pin').last().click()
    await selected(desktop,last)
    await desktop.locator('.directory a').first().click()
    await selected(desktop,first)
    console.log('PASS Floor plan, '+booths.length+' booth rectangles, zoom, filters, mobile selection, history and script-free links.')
  } finally { await browser.close() }
}
main().catch(error=>{ console.error(error); process.exitCode=1 })
