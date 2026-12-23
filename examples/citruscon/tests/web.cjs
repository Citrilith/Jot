// Run against a fresh, isolated demo database. Both profiles make real demo reservations.
// NODE_PATH=... CHROMIUM_PATH=... node tests/web.cjs http://127.0.0.1:PORT
const assert = require('node:assert/strict')
const { chromium } = require('playwright')

const origin = new URL(process.argv[2])
assert.equal(origin.hostname, '127.0.0.1', 'Use an isolated loopback server')
const desk = new URL('/desk', origin).href
const detail = id => desk + '?page=details&id=' + id
const session = (page, title) => page.locator('.session').filter({
  has: page.locator('a.sessionTitle').filter({ hasText: title })
})
const reserve = page => page.getByRole('button', { name: 'Reserve seat', exact: true })
const show = locator => locator.waitFor({ state: 'visible' })

async function fits(page) {
  assert.equal(await page.evaluate(() => innerWidth), page.viewportSize().width, 'viewport width')
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
  assert.ok(overflow <= 0, page.url() + ' overflows by ' + overflow + 'px')
}

async function book(page) {
  await reserve(page).click()
  const pass = page.locator('.pass .code')
  const code = (await pass.innerText()).trim()
  assert.match(code, /CC-\d{5}/)
  await fits(page)
  await page.reload()
  assert.equal((await pass.innerText()).trim(), code, 'ticket survived reload')
  return code
}

async function cancel(page) {
  await page.goto(desk + '?page=tickets')
  await page.locator('.pass a.danger').click()
  await page.locator('button.danger').click()
  await show(page.locator('.empty'))
  assert.equal(await page.locator('.pass').count(), 0)
}

async function browse(page) {
  await page.goto(desk)
  const titles = page.locator('a.sessionTitle')
  await show(titles.first())
  assert.equal(await titles.count(), 11)
  await fits(page)
  await session(page, 'Inside AetherVale').locator('a.location').click()
  await show(page.locator('.roomName').filter({ hasText: 'Summit Stage' }))
  await page.locator('.floorplan a').filter({ hasText: 'Sky Terrace' }).click()
  await show(page.locator('.roomName').filter({ hasText: 'Sky Terrace' }))
  await show(page.locator('.floorplan a.roomSelected').filter({ hasText: 'Sky Terrace' }))
  await fits(page)
  await page.getByRole('link', { name: /Guild Cosplay Parade/ }).click()
  await show(reserve(page))
  assert.equal(page.url(), detail(18))

  await page.goto(desk)
  await page.locator('nav.deck').getByRole('link', { name: /Sun/ }).click()
  await show(session(page, 'Suddsworks Scramble'))
  assert.equal(await titles.count(), 11)
  await page.locator('nav.categories').getByRole('link', { name: 'Play', exact: true }).click()
  await show(page.locator('nav.categories .active').filter({ hasText: 'Play' }))
  assert.equal(await titles.count(), 3)
  const search = page.locator('form.search input:not([type=hidden])')
  await search.fill('convergence')
  await search.press('Enter')
  await show(page.getByRole('link', { name: 'Clear search' }))
  await show(page.locator('nav.deck .active').filter({ hasText: 'Sun' }))
  await show(page.locator('nav.categories .active').filter({ hasText: 'Play' }))
  assert.deepEqual((await titles.allTextContents()).map(t => t.trim()), ['Convergence Lab', 'Convergence Prize Final'])
  await fits(page)
}

async function reservations(mira, rowan) {
  // Keep a bookmark for the same time slot. A bookmark alone must never block a seat.
  await mira.goto(desk)
  const sketch = session(mira, 'Sketch a Spell')
  await sketch.locator('button.save').click()
  await show(sketch.locator('button.saved'))
  await session(mira, 'Crosswind One-on-One').locator('a.sessionTitle').click()
  const code = await book(mira)
  await mira.goto(desk + '?page=plan')
  await show(sketch.locator('button.saved'))
  assert.equal(await mira.locator('a.sessionTitle').count(), 2)
  await sketch.locator('a.sessionTitle').click()
  await show(mira.getByText(/You have a ticket for Crosswind One-on-One/))
  assert.equal(await reserve(mira).count(), 0)

  await rowan.goto(detail(3))
  const profile = rowan.locator('.profile button')
  await profile.filter({ hasText: 'Mira' }).click()
  await show(profile.filter({ hasText: 'Rowan' }))
  await show(rowan.getByText('All seats taken', { exact: false }))
  assert.equal(await reserve(rowan).count(), 0)
  await rowan.goto(desk + '?page=plan')
  await show(rowan.locator('.empty'))
  assert.equal(await rowan.locator('a.sessionTitle').count(), 0)

  await cancel(mira)
  await mira.goto(desk + '?page=plan')
  await show(sketch.locator('button.saved'))
  assert.equal(await mira.locator('a.sessionTitle').count(), 1)
  await sketch.locator('button.saved').click()
  await show(mira.locator('.empty'))
  await rowan.goto(detail(3))
  assert.notEqual(await book(rowan), code, 'released seat gets a new pass')
  await cancel(rowan)
}

async function main() {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined })
  try {
    const errors = []
    const mobile = await browser.newPage({
      viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce'
    })
    const desktop = await browser.newPage({ viewport: { width: 1280, height: 900 }, javaScriptEnabled: false })
    for (const page of [mobile, desktop]) {
      page.setDefaultTimeout(6000)
      page.on('pageerror', e => errors.push(e.message))
      await browse(page)
    }
    await reservations(mobile, desktop)
    assert.deepEqual(errors, [])
    console.log('CitrusCon passed at 390px (reduced motion) and 1280px (no JS), including the last-seat handoff.')
  } finally {
    await browser.close()
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
