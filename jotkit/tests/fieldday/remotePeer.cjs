// Headless browser half of remoteJourney.swift. Requires a disposable event.
const {chromium} = require('playwright')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const {
  FIELDDAY_TEST_ID:id, FIELDDAY_TEST_EVENT:event, FIELDDAY_TEST_ORIGIN:origin,
  FIELDDAY_PASSWORD:password, FIELDDAY_SPKI:spki, FIELDDAY_READY:ready
} = process.env

;(async () => {
  assert.match(id, /^[0-9a-f-]{36}$/i)
  assert.ok(password && event && origin.startsWith('https://') && new URL(origin).origin === origin)
  if (spki) assert.match(spki, /^[A-Za-z0-9+/]{43}=$/)
  const tag = id.slice(0,8).toUpperCase()
  const place = 'Grove ' + tag, title = 'River walk ' + tag
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('FIELDDAY_')))
  const browser = await chromium.launch({headless:true, executablePath:env.CHROMIUM_PATH || undefined,
    env, args:spki ? ['--ignore-certificate-errors-spki-list=' + spki] : []})
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(15000)
    const part = name => page.locator('[data-part="' + name + '"]')
    const field = name => page.getByLabel(name,{exact:true})
    let commits = 0
    page.on('request', r => { if (r.url() === origin + '/commit') commits++ })
    await page.goto(origin + '/')
    await page.locator('#account').fill('desk')
    await page.locator('#password').fill(password)
    const login = page.waitForResponse(origin + '/login')
    await page.locator('#sign-in').click()
    const profile = await (await login).json()
    assert.ok(profile.event === event && profile.id === 'desk' && profile.organizer, 'Wrong test event')
    await page.waitForSelector('#status[data-state=live]')
    assert.equal(await part('session').filter({hasText:place}).count(), 0)
    console.log('Ready for native change')
    if (ready) fs.writeFileSync(ready,'ready',{flag:'wx'})
    await part('session').filter({hasText:place}).first().waitFor({timeout:90000})
    await part('organize').click()
    await part('editSession').click()
    assert.equal(await field('Location').inputValue(), place)
    await field('Session title').fill(title)
    await part('publish').click()
    await part('message').filter({hasText:'updated'}).waitFor()
    assert.equal(commits,1)
    await page.locator('#logout').click()
    console.log('PASS Web received native edit and published one reply')
  } finally { await browser.close() }
})().catch(error => {
  // Playwright's action log can include the value passed to fill().
  console.error(error.stack?.match(/remotePeer\.cjs:\d+/)?.[0], String(error.message).split('\n')[0]
    .replaceAll(password || '\0', '[password]').replace(/[a-f0-9]{48}/gi, '[token]'))
  process.exitCode=1
})
