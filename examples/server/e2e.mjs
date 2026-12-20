// End-to-end check of the server-driven storefront: the example server plus
// the Flutter web build of the example app, driven by Playwright through the
// app's accessibility tree.
//
//   npm run build                                            # repository root
//   (cd flutter/jotl_flutter/example && flutter build web --dart-define=JOTL_SERVER=/jotl --no-web-resources-cdn)
//   node examples/server/e2e.mjs                             # needs the `playwright` package
//
// SHOTS_DIR sets where screenshots go (default: a temporary directory).
// The server runs on a copy of ./screens, so the edit step leaves the repository alone.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

// `require` also finds a Playwright installed globally (NODE_PATH); `import` does not.
const { chromium } = createRequire(import.meta.url)('playwright')

const here = dirname(fileURLToPath(import.meta.url))
const port = Number(process.env.E2E_PORT ?? 8790)
const origin = `http://127.0.0.1:${port}`
const work = mkdtempSync(join(tmpdir(), 'jotl-e2e-'))
const screensDir = join(work, 'screens')
const shots = process.env.SHOTS_DIR ?? join(work, 'shots')
cpSync(join(here, 'screens'), screensDir, { recursive: true })
mkdirSync(shots, { recursive: true })

let server
let browser

function startServer() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(here, 'server.mjs')], {
      env: { ...process.env, PORT: String(port), SCREENS_DIR: screensDir },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let output = ''
    const onData = (chunk) => {
      output += chunk
      if (output.includes('JOTL example server on')) resolve(child)
    }
    child.stdout.on('data', onData)
    child.stderr.on('data', (chunk) => process.stderr.write(`[server] ${chunk}`))
    child.on('exit', (code) => reject(new Error(`server exited (${code}): ${output}`)))
  })
}

function stopServer() {
  return new Promise((resolve) => {
    // A process stopped by a signal has signalCode set and exitCode null.
    if (!server || server.exitCode !== null || server.signalCode !== null) return resolve()
    server.removeAllListeners('exit')
    server.on('exit', () => resolve())
    server.kill('SIGTERM')
  })
}

async function openApp(width, height) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 2 })
  page.on('pageerror', (e) => console.log('  page error:', e.message))
  // Everything the app needs comes from the example server; nothing else is fetched.
  await page.route('**/*', (r) => (r.request().url().startsWith(origin) ? r.continue() : r.abort()))
  await page.goto(`${origin}/`)
  await page.waitForSelector('flutter-view')
  await page.waitForTimeout(1500)
  await page.evaluate(() => document.querySelector('flt-semantics-placeholder')?.click())
  return page
}

const tree = (page) => page.locator('flt-semantics-host').ariaSnapshot({ timeout: 5000 }).catch(() => '')

async function waitFor(page, text, timeout = 15000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    const snapshot = await tree(page)
    if (snapshot.includes(text)) return snapshot
    await page.waitForTimeout(200)
  }
  throw new Error(`"${text}" did not appear. The app shows:\n${await tree(page)}`)
}

async function click(page, role, name) {
  const target = page.getByRole(role, { name, exact: typeof name === 'string' }).first()
  const box = await target.boundingBox({ timeout: 10000 })
  assert.ok(box, `no ${role} named ${name}`)
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await page.waitForTimeout(300)
}

async function type(page, label, text) {
  await click(page, 'textbox', label)
  await page.keyboard.type(text)
  await page.waitForTimeout(200)
}

const shot = async (page, name) => {
  await page.waitForTimeout(600)
  await page.screenshot({ path: join(shots, `${name}.png`) })
}

let step = 0
const check = (title) => console.log(`${String(++step).padStart(2)}. ${title}`)

try {
  server = await startServer()
  browser = await chromium.launch()
  const page = await openApp(1280, 2000)

  check('the storefront renders data from the server')
  let snapshot = await waitFor(page, 'Cart (0)') // the bundled screen says "Cart (2)"
  assert.ok(snapshot.includes('Add Canvas tote to cart'))
  assert.ok(snapshot.includes('Knitwear'))
  await shot(page, 'remote-home-1280')

  check('@post adds to the cart and the screen reloads with the new count')
  await click(page, 'button', 'Add Canvas tote to cart')
  await waitFor(page, 'Cart (1)')
  await click(page, 'button', 'Add Wool throw to cart')
  await waitFor(page, 'Cart (2)')

  check('a form posts its fields: the newsletter sign-up')
  await type(page, /^Email/, 'ada@example.com')
  await click(page, 'button', 'Subscribe')
  await waitFor(page, 'You’re on the list')
  await waitFor(page, 'ada@example.com')

  check('@navigate opens a product page; @back returns')
  await click(page, 'button', 'Shop the edit') // @navigate(&hero.path)
  await waitFor(page, '18 styles')
  await click(page, 'button', 'Back') // the app bar's back button
  await waitFor(page, 'Cart (2)')
  await click(page, 'heading', 'Canvas tote') // the product card's on.press
  snapshot = await waitFor(page, 'Waxed cotton canvas')
  assert.ok(snapshot.includes('View cart (2)'))
  await shot(page, 'remote-product-1280')
  await click(page, 'button', 'Back to the shop')
  await waitFor(page, 'Add Canvas tote to cart')

  check('the cart lists the items; checkout posts the form and navigates to the order')
  await click(page, 'button', /Cart \(2\)/)
  snapshot = await waitFor(page, 'Your cart')
  assert.ok(snapshot.includes('$168'), 'total of a tote and a throw')
  await type(page, /^Name/, 'Ada')
  await click(page, 'checkbox', 'This is a gift')
  await shot(page, 'remote-cart-1280')
  await click(page, 'button', 'Pay $168')
  snapshot = await waitFor(page, 'Thank you, Ada!')
  assert.ok(snapshot.includes('Order #1001 is confirmed.'))
  assert.ok(snapshot.includes('ada@example.com'), 'the email field kept the value the server filled in')
  assert.ok(snapshot.includes('wrap it as a gift'))
  await shot(page, 'remote-order-1280')
  await click(page, 'button', 'Back to the shop')
  await waitFor(page, 'Cart (0)')

  check('editing a .jot on the server updates the running app by itself: no rebuild, no refresh')
  const index = join(screensDir, 'index.jot')
  const before = readFileSync(index, 'utf8')
  const edited = before
    .replace('> heading.3: Shop by collection <', '> heading.3: Browse the collections <')
    .replace(
      '  > stack [pad=md data.testid="hero"]:',
      '  > card.flat [pad=md]:\n    > text.lead: Free shipping on every order this week. <\n  <\n\n  > stack [pad=md data.testid="hero"]:',
    )
  assert.notEqual(edited, before)
  writeFileSync(index, edited)
  await waitFor(page, 'Free shipping on every order this week.', 5000) // live reload (D42)
  await waitFor(page, 'Browse the collections')
  await shot(page, 'remote-edited-1280')

  check('a mistake in a .jot shows its file, line and message in the app; fixing it brings the screen back')
  const lines = edited.split('\n')
  const broken = lines.findIndex((l) => l.includes('> heading.3: Browse the collections <'))
  lines[broken] = lines[broken].replace('> heading.3:', '> heding.3:')
  writeFileSync(index, lines.join('\n'))
  await waitFor(page, 'This screen has a problem', 5000)
  await waitFor(page, `index.jot:${broken + 1}:`)
  await waitFor(page, 'heding')
  await shot(page, 'remote-error-1280')
  writeFileSync(index, edited)
  await waitFor(page, 'Browse the collections', 5000)

  check('phone layout from the same server')
  const phone = await openApp(390, 2400)
  await waitFor(phone, 'Free shipping on every order this week.')
  await shot(phone, 'remote-home-390')
  await phone.close()

  check('with the server stopped, screens come from the cache; an unseen screen shows the error view')
  await stopServer()
  await click(page, 'button', /Cart \(0\)/)
  await waitFor(page, 'Your cart is empty.') // the copy saved on the last visit
  await click(page, 'button', 'Continue shopping')
  await waitFor(page, 'Browse the collections')
  await click(page, 'heading', 'Candles') // a collection never loaded
  await waitFor(page, 'This screen could not be loaded.')
  await shot(page, 'remote-offline-1280')

  console.log(`\nAll ${step} checks passed. Screenshots: ${shots}`)
} catch (error) {
  console.error(`\nFailed at check ${step}: ${error.message}`)
  process.exitCode = 1
} finally {
  await browser?.close()
  await stopServer()
  if (!process.env.SHOTS_DIR && process.exitCode !== 1) rmSync(work, { recursive: true, force: true })
}
