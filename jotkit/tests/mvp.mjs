// Release check for a freshly extracted Mac kit. Nothing runs inside the supplied folder.
// Playwright is a maintainer tool. The child CLI has no package manager or toolchain on PATH.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

const { chromium } = createRequire(import.meta.url)('playwright')
const kit = process.argv[2]
if (!kit) throw new Error('Usage: node jotkit/tests/mvp.mjs <extracted-kit-folder>')
const read = file => readFileSync(file, 'utf8')
const button = (page, name) => page.getByRole('button', { name, exact:true })
const visible = (page, text) => page.getByText(text, { exact:true }).first().waitFor()
const title = page => page.getByLabel('Task', { exact:true })
const storage = page => page.evaluate(() => Object.fromEntries(Object.entries(localStorage)))

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'Jot MVP '))
  t.after(() => rmSync(root, { recursive:true, force:true }))
  const exe = join(root, 'jot')
  const src = join(root, 'board/main.jot')
  mkdirSync(join(root, 'board'))
  for (const path of ['jot', 'board/main.jot', 'board/jotkit.jd']) {
    copyFileSync(resolve(kit, path), join(root, path))
  }
  const options = { cwd:root, env:{ PATH:join(root, 'no tools'), HOME:root, TMPDIR:root } }
  const run = (...args) => execFileSync(exe, args, { ...options, timeout:15_000, encoding:'utf8' })
  const build = (dir, ...args) => {
    run('build', dir, ...args)
    return join(root, dir, 'build/preview/index.html')
  }
  run('check', 'board')
  const file = build('board', '--persist')
  assert.equal(read(file), read(resolve(kit, 'Launch Board.html')))
  run('init', 'My counter', '--example', 'counter')
  run('check', 'My counter')
  build('My counter')
  run('init', 'Second', '--example', 'launch')
  assert.equal(read(src), read(join(root, 'Second/main.jot')))
  assert.match(read(src), /~> for /)
  assert.doesNotMatch(read(src), /^\s*~(?:<|\s)/m)
  const appId = dir => read(join(root, dir, 'jotkit.jd')).match(/^  appId: "([^"]+)"$/m)?.[1]
  assert.ok(appId('Second'))
  assert.notEqual(appId('board'), appId('Second'))

  let child
  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode !== null) return
    const exit = once(child, 'exit')
    child.kill('SIGINT')
    await exit
  }
  async function serve(dir, port = 0) {
    await stop()
    child = spawn(exe, ['dev', dir, '--port', String(port), '--persist'], options)
    const lines = createInterface({ input:child.stdout })
    let errors = ''
    child.stderr.on('data', bytes => { errors += String(bytes) })
    const { value } = await lines[Symbol.asyncIterator]().next()
    const url = value?.match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0]
    assert.ok(url, errors || 'Missing local preview URL')
    return url
  }
  return { src, file, serve, stop }
}

async function open(browser, t, options = {}) {
  const context = await browser.newContext(options)
  t.after(() => context.close())
  const issues = []
  t.after(() => assert.deepEqual(issues, []))
  context.setDefaultTimeout(6000)
  context.on('page', page => page.on('pageerror', error => issues.push(String(error))))
  context.on('request', request => {
    const url = new URL(request.url())
    if (['file:', 'blob:', 'data:'].includes(url.protocol)) return
    if (!options.offline && url.protocol === 'http:' && url.hostname === '127.0.0.1') return
    issues.push(url.href)
  })
  return context.newPage()
}

async function offline(page, url, width) {
  const press = name => button(page, name).click()
  const has = text => visible(page, text)
  const fits = async () => assert.ok(await page.evaluate(w =>
    document.documentElement.scrollWidth <= w && window.innerWidth === w, width
  ), 'App should fit the viewport at ' + width + 'px')
  await page.goto(url)
  await has('9 / 20 pts')
  await fits()
  await press('Complete Polish the board')
  await has('12 / 20 pts')
  await press('Team')
  await has('8 of 9 points complete')
  await page.reload()
  await has('8 of 9 points complete')
  await press('Undo')
  await has('5 of 9 points complete')
  await press('Add task')
  await title(page).fill('Offline draft')
  await page.reload()
  assert.equal(await title(page).inputValue(), 'Offline draft')
  await fits()
  await press('Save task')
  await has('Offline draft')
  await page.reload()
  await has('Offline draft')
  await press('Undo')
  await has('9 / 20 pts')
  await page.reload()
  await has('9 / 20 pts')
  assert.equal(await page.getByText('Offline draft', { exact:true }).count(), 0)
  assert.equal(await page.locator('#storage-notice').innerText(), '')
}

async function touch(page, url) {
  const input = await page.context().newCDPSession(page)
  const send = (type, x, y) => input.send('Input.dispatchTouchEvent', {
    type, touchPoints:x == null ? [] : [{ x, y, id:1 }],
  })
  const task = button(page, 'Edit Polish the board')
  async function gesture(toY, hold) {
    const box = await task.boundingBox()
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
    const distance = toY - y
    await send('touchStart', x, y)
    if (hold) await page.locator('[data-lifted]').waitFor()
    for (let i = 1; i <= 12; i++) await send('touchMove', x, y + distance * i / 12)
    await send('touchEnd')
  }

  await page.goto(url)
  await task.waitFor()
  await gesture(160, false)
  await page.waitForFunction(() => window.scrollY > 0)
  await visible(page, '9 / 20 pts')
  await page.reload()
  await task.waitFor()
  await page.evaluate(() => scrollTo(0, 0))
  const done = await page.locator('[data-part=lane]').nth(2).boundingBox()
  await gesture(done.y + 24, true)
  await visible(page, '12 / 20 pts')
  await page.reload()
  await visible(page, '12 / 20 pts')
  await button(page, 'Undo').tap()
  await visible(page, '9 / 20 pts')
}

async function live(page, { src, serve }) {
  const original = read(src)
  const press = name => button(page, name).click()
  const has = text => visible(page, text)
  const url = await serve('board')
  const { port } = new URL(url)
  await page.goto(url)
  await has('9 / 20 pts')
  await press('Add task')
  await title(page).fill('  add HAPTICS  ')
  await press('Save task')
  await has('A task with this name already exists.')
  await title(page).fill('Send β 🧭')
  await press('Save task')
  await has('9 / 22 pts')
  const [key] = Object.keys(await storage(page))
  assert.match(key, /^jotkit:preview:/)
  const from = await button(page, 'Edit Send β 🧭').boundingBox()
  const to = await page.locator('[data-part=lane]').nth(2).boundingBox()
  await page.mouse.move(from.x + 20, from.y + 20)
  await page.mouse.down()
  await page.mouse.move(to.x + to.width / 2, to.y + 25, { steps:24 })
  await page.mouse.up()
  await has('11 / 22 pts')
  await press('Activity')
  await has('Moved Send β 🧭 to Done')
  await press('Team')
  await has('7 of 11 points complete')
  await press('Board')

  const edited = original.replace('Tide launch', 'Friday launch').replace('    task.points\n', '    task.points * 2\n')
  writeFileSync(src, edited)
  await has('Friday launch')
  await has('22 / 44 pts')
  const before = await storage(page)
  writeFileSync(src, edited.replace('    task.points * 2\n', '    task.missing * 2\n'))
  const diagnostic = page.locator('pre[role=alert]')
  await diagnostic.waitFor()
  assert.match(await diagnostic.textContent(), /main\.jot:\d+:\d+[\s\S]*missing/)
  await has('Friday launch')
  assert.deepEqual(await storage(page), before)
  await press('Undo')
  await has('18 / 44 pts')
  writeFileSync(src, original)
  await has('Tide launch')
  await has('9 / 22 pts')
  await has('Send β 🧭')
  const saved = await storage(page)
  assert.deepEqual(Object.keys(saved), [key])

  // Same origin, different project. Both saves survive a restart.
  await page.goto('about:blank')
  await serve('Second', port)
  await page.goto(url)
  await has('9 / 20 pts')
  await press('Complete Polish the board')
  await has('12 / 20 pts')
  const other = await storage(page)
  assert.equal(Object.keys(other).length, 2)
  assert.equal(other[key], saved[key])
  await page.goto('about:blank')
  await serve('board', port)
  await page.goto(url)
  await has('9 / 22 pts')
  await has('Send β 🧭')

  // Broken data and stale tabs must not overwrite the copy on disk.
  await page.evaluate(k => localStorage.setItem(k, '{bad'), key)
  await page.reload()
  await has('9 / 20 pts')
  await page.locator('#storage-notice').filter({ hasText:/previous save could not be read/ }).waitFor()
  await press('Complete Polish the board')
  await has('12 / 20 pts')
  assert.equal((await storage(page))[key], '{bad')
  const incompatible = JSON.stringify({ ...JSON.parse(saved[key]), layout:{} })
  await page.evaluate(([k, v]) => localStorage.setItem(k, v), [key, incompatible])
  await page.reload()
  await page.locator('#storage-notice').filter({ hasText:/another version/ }).waitFor()
  await press('Complete Polish the board')
  assert.equal((await storage(page))[key], incompatible)
  await page.evaluate(([k, v]) => localStorage.setItem(k, v), [key, saved[key]])
  await page.reload()
  await has('9 / 22 pts')
  const concurrent = await page.context().newPage()
  await concurrent.goto(url)
  await visible(concurrent, '9 / 22 pts')
  await press('Undo')
  await has('9 / 20 pts')
  const latest = await storage(page)
  await button(concurrent, 'Complete Polish the board').click()
  await concurrent.locator('#storage-notice').filter({ hasText:/Another tab changed/ }).waitFor()
  assert.deepEqual(await storage(page), latest)
  await visible(concurrent, '12 / 22 pts')
  writeFileSync(src, original.replace('Tide launch', 'Live build'))
  await has('Live build')
  await has('9 / 20 pts')
  // A tab holding unsaved edits must never follow the successful tab's reload.
  await concurrent.waitForFunction(() => document.body.innerText.includes('Live build') || /new build/i.test(document.body.innerText))
  assert.match(await concurrent.locator('#app').innerText(), /Tide launch/)
  await concurrent.locator('pre[role=alert]').filter({ hasText:/new build/i }).waitFor()
  await visible(concurrent, 'Tide launch')
  await visible(concurrent, '12 / 22 pts')
  assert.deepEqual(await storage(page), latest)
  await concurrent.close()
  await page.reload()
  await has('9 / 20 pts')
}

test('the extracted Jot kit works with an empty command path', { timeout:90_000 }, async t => {
  const app = fixture(t)
  const file = pathToFileURL(app.file).href
  const browser = await chromium.launch({ executablePath:process.env.PLAYWRIGHT_EXECUTABLE_PATH || undefined })
  try {
    for (const [width, height, colorScheme] of [[1366, 885, 'light'], [390, 844, 'dark'], [320, 720, 'light']]) {
      await t.test('offline edits, recovery and Undo at ' + width + 'px', async t => {
        const page = await open(browser, t, { viewport:{ width, height }, colorScheme, offline:true })
        await offline(page, file, width)
      })
    }
    await t.test('touch scroll and hold-to-drag on the same card', async t => {
      const page = await open(browser, t, { viewport:{ width:390, height:844 }, hasTouch:true, isMobile:true, offline:true })
      await touch(page, file)
    })
    await t.test('blocked and full browser storage keep the board usable', async t => {
      const page = await open(browser, t, { offline:true, viewport:{ width:320, height:720 } })
      await page.addInitScript(() => {
        Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('Blocked', 'SecurityError') } })
      })
      await page.goto(file)
      await page.locator('#storage-notice').filter({ hasText:/storage is unavailable/ }).waitFor()
      await button(page, 'Complete Polish the board').click()
      await visible(page, '12 / 20 pts')
      const full = await page.context().newPage()
      await full.goto(file)
      await button(full, 'Complete Polish the board').click()
      await visible(full, '12 / 20 pts')
      const backup = await storage(full)
      assert.equal(Object.keys(backup).length, 1)
      await full.evaluate(() => {
        Storage.prototype.setItem = () => { throw new DOMException('Full', 'QuotaExceededError') }
      })
      await button(full, 'Undo').click()
      await visible(full, '9 / 20 pts')
      await full.locator('#storage-notice').filter({ hasText:/storage is full/ }).waitFor()
      assert.deepEqual(await storage(full), backup)
    })
    await t.test('live edits, diagnostics, drag, validation, shared views and protected saves', async t => {
      const page = await open(browser, t, { viewport:{ width:1344, height:900 } })
      await live(page, app)
    })
  } finally {
    await app.stop()
    await browser.close()
  }
})
