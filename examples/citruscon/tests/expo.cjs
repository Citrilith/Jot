// Real booth coordinates and URLs, using the same loopback server as web.cjs.
const assert = require('node:assert/strict')
const {chromium} = require('playwright')
const booths = require('../views/expo.json')
const origin = new URL(process.argv[2]).origin
assert.equal(new URL(origin).hostname, '127.0.0.1')
const atlas = origin + '/desk?page=expo'
const url = booth => atlas + '&booth=' + booth.id
const alley = atlas + '&hall=alley'
const expoBooths = booths.filter(b => b.zone === 'Expo Hall')
const artists = booths.filter(b => b.zone === 'Artist Alley')
assert.equal(expoBooths.length,216)
assert.equal(artists.length,240)
const currentHall = booth => booth.zone === 'Artist Alley' ? artists : expoBooths

async function selected(page, booth) {
  await page.waitForURL(url(booth))
  await page.locator('.vendor h2').filter({hasText:booth.name}).waitFor()
  assert.equal(await page.locator('.directory a.listed').count(), 1)
  assert.equal(await page.locator('.directory a.listing').count(), currentHall(booth).length - 1)
  for (const selector of ['.directory a.listed', '.chart .pin']) {
    const link = page.locator(selector + '[aria-current=page]')
    assert.equal(await link.evaluate(node => node.href), url(booth))
  }
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), page.viewportSize().width)
}

async function footprints(page, group) {
  const actual = await page.locator('.chart').evaluate(chart => {
    const {x,y,width,height} = chart.querySelector('img').getBoundingClientRect()
    return [...chart.querySelectorAll('.pin')].map(pin => {
      const box = pin.getBoundingClientRect()
      return [pin.href, Math.round((box.x-x)*1200/width), Math.round((box.y-y)*1440/height),
        Math.round(box.width*1200/width), Math.round(box.height*1440/height)]
    })
  })
  assert.deepEqual(actual, group.map(b => [url(b), b.x, b.y, b.w, b.h]))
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
    for (const [level, title, target] of [[4,'Artist Alley',alley],[3,'Expo Hall',atlas]]) {
      await phone.locator('.schedule a').filter({hasText:'Level '+level}).tap()
      await phone.locator('.roomName').filter({hasText:title}).waitFor()
      assert.equal(await phone.locator('.expoEntry').evaluate(a=>a.href),target)
      assert.ok(await venue.evaluate(node => node === document.querySelector('.floorplan')))
      assert.equal(await phone.evaluate(()=>document.documentElement.scrollWidth),320)
    }
    await phone.locator('.expoEntry').tap()
    await phone.locator('.expoQuery').waitFor()
    const board = await phone.locator('.atlasBoard').elementHandle()
    const initialHistory = await phone.evaluate(() => history.length)
    const hall = (page,name) => page.locator('.halls a').filter({hasText:name})
    // A slow booth response from the prior hall must never paint over the
    // selected floor. Hold exactly one request while the visitor goes upstairs.
    const slowBooth = url(expoBooths[0])
    let release
    const gate = new Promise(resolve => { release = resolve })
    await phone.route(slowBooth, async route => {
      await gate
      await route.continue()
    }, {times:1})
    const started = phone.waitForRequest(slowBooth)
    const finished = phone.waitForResponse(slowBooth)
    await phone.locator('.pin').first().tap()
    await started
    await hall(phone,'Artist Alley').tap()
    await phone.waitForURL(alley)
    release()
    await (await finished).finished()
    await phone.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    assert.equal(phone.url(),alley)
    assert.equal(await phone.locator('.pin').count(),artists.length)
    assert.equal(await phone.locator('.directory .listed').count(),0)
    assert.equal(await phone.locator('.vendor h2').innerText(),'Find your next stop')
    await hall(phone,'Expo Hall').tap()
    await phone.waitForURL(atlas)
    assert.ok(await board.evaluate(node=>node===document.querySelector('.atlasBoard')))
    assert.equal(await phone.evaluate(() => history.length),initialHistory)
    for (const group of [expoBooths, artists]) {
      const first = group[0]
      const last = group.at(-1)
      if (group === artists) {
        await hall(phone,'Artist Alley').tap()
        await phone.waitForURL(alley)
        assert.equal(await phone.locator('.expoScale').innerText(),'100%')
      }
      assert.equal(await phone.locator('.halls a[aria-current=page]').innerText(),first.zone)
      assert.match(await phone.locator('.intro .kicker').innerText(),group === artists ? /LEVEL 4/ : /LEVEL 3/)
      // Catch artwork/catalog drift even if the overlay and directory agree.
      const art = await phone.locator('.chart img').evaluate(async image => {
        const svg = await (await fetch(image.src)).text()
        const doc = new DOMParser().parseFromString(svg,'image/svg+xml')
        return Object.fromEntries([...doc.querySelectorAll('[data-footprint]')].map(g =>
          [g.id.replace(/^booth-/,''),g.getAttribute('data-footprint')]))
      })
      assert.deepEqual(art, Object.fromEntries(group.map(b => [b.id,[b.x,b.y,b.w,b.h].join(' ')])))
      await footprints(phone,group)
      await phone.getByRole('button',{name:'Search directory'}).tap()
      assert.ok(await phone.locator('.expoQuery').evaluate(n => n === document.activeElement))
      assert.ok(await phone.locator('.expoRows').evaluate(list=>list.clientHeight < innerHeight && list.scrollHeight > list.clientHeight))
      const exact = group === artists ? 'a01' : '101'
      await phone.locator('.expoQuery').fill(exact)
      assert.equal(await phone.locator('.directory a:visible').count(),1)
      assert.equal(await phone.locator('.pin.match').count(),1)
      assert.match(await phone.locator('.directory a:visible').innerText(),new RegExp('^'+exact.toUpperCase()+' '))
      await phone.locator('.expoQuery').fill('')
      await phone.getByRole('button',{name:'Zoom in'}).tap()
      await footprints(phone,group)
      await phone.getByRole('button',{name:'Fit map'}).tap()
      await phone.locator('.pin').first().tap()
      await selected(phone, first)
      await phone.locator('.expoZone').selectOption(last.district)
      await phone.locator('.expoCategory').selectOption(last.category)
      const expected = group.filter(b => b.district === last.district && b.category === last.category)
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
    }
    // The far end of either directory must stay readable and reachable.
    for (const [group,id] of [[expoBooths,'1812'],[artists,'L20']]) {
      const stand = group.find(b=>b.id===id)
      assert.ok(stand)
      await phone.goto(url(stand))
      await selected(phone,stand)
      const zoomIn = phone.getByRole('button',{name:'Zoom in'})
      for (let i=0; i<8 && await zoomIn.isEnabled(); i++) await zoomIn.tap()
      assert.equal(await phone.locator('.expoScale').innerText(),'1200%')
      assert.ok(await zoomIn.isDisabled())
      await footprints(phone,group)
      assert.ok(await phone.locator('.expoRows').evaluate(list=>{
        const item = list.querySelector('.listed').getBoundingClientRect()
        const area = list.getBoundingClientRect()
        return item.top>=area.top-1 && item.bottom<=area.bottom+1
      }), 'Reveal the linked booth in the directory')
      const largePin = await phone.locator('.pin[aria-current=page]').boundingBox()
      assert.ok(Math.min(largePin.width,largePin.height)>=44)
    assert.equal(await phone.locator('.pin[aria-current=page]').evaluate(pin => getComputedStyle(pin,'::after').content),'none')
      const view = await phone.locator('.atlasViewport').boundingBox()
      for (const [axis,len] of [['x','width'],['y','height']]) {
        const center = largePin[axis] + largePin[len]/2
        assert.ok(center >= view[axis] && center <= view[axis] + view[len], 'Keep booth '+id+' in view at maximum zoom')
      }
      await phone.getByRole('button',{name:'Fit map'}).tap()
      assert.equal(await phone.locator('.expoScale').innerText(),'100%')
      await selected(phone,stand)
    }
    assert.deepEqual(errors, [])

    const desktop = await browser.newPage({viewport:{width:1280,height:920}, javaScriptEnabled:false})
    desktop.setDefaultTimeout(8000)
    await desktop.goto(atlas)
    await desktop.locator('.expoSkip').focus()
    await desktop.keyboard.press('Enter')
    assert.equal(await desktop.evaluate(() => document.activeElement.id),'exhibitors')
    for (const group of [expoBooths, artists]) {
      if (group === artists) await hall(desktop,'Artist Alley').click()
      await footprints(desktop,group)
      await desktop.locator('.pin').last().click()
      await selected(desktop,group.at(-1))
      await desktop.locator('.directory a').first().click()
      await selected(desktop,group[0])
    }
    console.log('PASS Five floors, two hall maps, '+booths.length+' booth rectangles, zoom, filters, mobile selection, history and script-free links.')
  } finally { await browser.close() }
}
main().catch(error=>{ console.error(error); process.exitCode=1 })
