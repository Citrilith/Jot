// node tests/motion.cjs http://127.0.0.1:PORT against a fresh demo database.
const assert = require('node:assert/strict')
const { chromium } = require('playwright')
const desk = new URL('/desk', process.argv[2])
assert.equal(desk.hostname, '127.0.0.1', 'Use an isolated loopback server')
const arcade = '.hero.ready canvas.arcade'

// Compare rendered pixels rather than CSS state. A static poster cannot pass as animation.
async function moving(page) {
  return page.locator(arcade).evaluate(async canvas => {
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
    await frame()
    await frame()
    const before = canvas.toDataURL()
    const start = performance.now()
    do { await frame() } while (performance.now() - start < 180)
    return before !== canvas.toDataURL()
  })
}

async function desktop(page) {
  const cabinet = page.locator(arcade)
  await cabinet.waitFor()
  const hero = await page.locator('.hero').elementHandle()
  const original = await cabinet.elementHandle()
  async function preserved() {
    assert.ok(await hero.evaluate(el => el === document.querySelector('.hero')))
    assert.ok(await original.evaluate(el => el === document.querySelector('.arcade')))
    assert.match(await cabinet.getAttribute('aria-label'), /Score 200$/)
  }

  await cabinet.press('Enter')
  await cabinet.press('Space')
  await page.getByRole('button', { name: /Pause arcade/ }).click()
  assert.equal(await moving(page), false, 'paused scene is stationary')
  await page.getByRole('button', { name: /Resume arcade/ }).click()
  assert.equal(await moving(page), true, 'scene resumes')
  for (const [day, title] of [['Sun', 'Suddsworks Scramble'], ['Sat', 'Inside AetherVale']]) {
    await page.locator('.deck a').filter({ hasText: day }).click()
    await page.locator('.sessionTitle').filter({ hasText: title }).waitFor()
    await preserved()
  }

  const card = page.locator('.session').filter({ hasText: 'Songs of AetherVale' })
  await card.scrollIntoViewIfNeeded()
  assert.ok(await page.evaluate(() => scrollY > 300))
  await card.hover({ position: { x: 55, y: 48 } })
  await page.waitForFunction(el => ['--mx', '--my', '--rx', '--ry'].every(
    key => el.style.getPropertyValue(key)), await card.elementHandle())
  const before = (await card.boundingBox()).y
  await card.locator('button.save').click()
  await card.locator('button.saved').waitFor()
  assert.ok(Math.abs((await card.boundingBox()).y - before) < 12, 'save retains position')
  assert.ok(await card.locator('button.saved').evaluate(el => el === document.activeElement))
  await preserved()

  await card.locator('a.sessionTitle').click()
  await page.getByRole('button', { name: 'Reserve seat' }).click()
  assert.match(await page.locator('.pass .code').innerText(), /CC-\d{5}/)
  const badge = page.locator('.souvenir')
  await badge.press('Space')
  assert.match(await badge.getAttribute('aria-label'), /Side quest/)
  await badge.click()
  assert.match(await badge.getAttribute('aria-label'), /Mira/)
}

async function main() {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined })
  const errors = []
  const narrow = { viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true }
  async function open(options) {
    const page = await browser.newPage(options)
    page.on('pageerror', err => errors.push(err.message))
    page.setDefaultTimeout(6000)
    await page.goto(desk.href)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    return page
  }
  try {
    await desktop(await open({ viewport: { width: 1280, height: 800 } }))
    const mobile = await open({ ...narrow, reducedMotion: 'reduce' })
    await mobile.locator(arcade).tap()
    assert.match(await mobile.locator(arcade).getAttribute('aria-label'), /Score 100$/)
    assert.equal(await moving(mobile), false, 'reduced motion stays still after a tap')
    assert.equal(await mobile.locator('.pause').isVisible(), false)
    const fallback = await open({ ...narrow, javaScriptEnabled: false })
    assert.equal(await fallback.locator('.arcade').count(), 0)
    assert.match(await fallback.locator('.hero').evaluate(el => getComputedStyle(el, '::after').backgroundImage), /svg/)
    await fallback.locator('.deck a').filter({ hasText: 'Sun' }).tap()
    await fallback.locator('.sessionTitle').filter({ hasText: 'Suddsworks Scramble' }).waitFor()
    assert.deepEqual(errors, [])
    console.log('CitrusCon motion, continuity, reduced motion and no-script fallback passed.')
  } finally {
    await browser.close()
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
