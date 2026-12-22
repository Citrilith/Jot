// Run with an SSR-enabled Fieldday server. Pass --confirm-layouts for the
// update toast journey or --gatehouse for a staff and guest feature rollout.
// Only disposable views and data change, with no scripts.
const assert = require('node:assert/strict')
const {spawn} = require('node:child_process')
const {createHash} = require('node:crypto')
const {once} = require('node:events')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {chromium} = require('playwright')

const live = path.resolve(__dirname, '..')
const server = process.env.FIELDDAY_SERVER || path.join(live, 'build/fieldday-server')
const site = process.env.FIELDDAY_SITE || path.join(live, 'build/public')
const form = (page, operation) => page.locator('form[action="/desk/' + operation + '"]')
const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex')

function start(child) {
  return new Promise((resolve,reject) => {
    child.stdout.once('data', bytes => resolve(String(bytes).trim()))
    child.once('error', reject)
    child.once('exit', () => reject(Error('Build Fieldday with the server-ui feature before running this test.')))
  })
}

async function html(response, status=200) {
  assert.equal(response.status(), status, response.url())
  assert.match(response.headers()['content-type'], /^text\/html\b/)
  assert.match(response.headers()['cache-control'], /no-store/)
  assert.match(response.headers()['content-security-policy'], /script-src 'none'/)
  assert.match(response.headers()['content-security-policy'], /form-action 'self'/)
  const text = await response.text()
  assert.doesNotMatch(text, /<script\b|\bfieldday\.wasm\b/i)
  // Inspect layout through the test driver. The document runs no script.
  const frame = response.frame()
  const page = frame.page()
  const viewport = page.viewportSize()
  for (const width of [viewport.width === 390 ? 1280 : 390, viewport.width]) {
    await page.setViewportSize({...viewport, width})
    const overflow = await frame.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    assert.ok(overflow <= 1, `Horizontal overflow of ${overflow}px at ${width}px on ${response.url()}`)
  }
  return text
}

async function post(page, target, name) {
  const button = name ? target.getByRole('button',{name,exact:true}) : target.locator('button')
  const [response] = await Promise.all([page.waitForNavigation(), button.click()])
  return response
}

async function submit(page, target, name) {
  const response = await post(page, target, name)
  const request = response.request()
  assert.equal(request.method(), 'GET', 'Successful forms must redirect to a safe reload')
  const previous = request.redirectedFrom()
  assert.equal(previous.method(), 'POST')
  const redirect = await previous.response()
  assert.equal(redirect.status(), 303)
  assert.match(redirect.headers().location, /^\/desk(?:\?|$)/)
  const to = new URL(response.url())
  assert.equal(to.origin, new URL(previous.url()).origin)
  assert.ok([...to.searchParams.keys()].every(k => ['page','id','filter','message'].includes(k)))
  return html(response)
}

const prompt = page => page.getByRole('status').filter({hasText:'Update available'})
const choose = (page, name) => submit(page, form(page, 'layout'), name)
const capture = async (page, name) => {
  if (process.env.FIELDDAY_SHOTS) await page.screenshot({path:path.join(process.env.FIELDDAY_SHOTS,name+'.png')})
}

async function confirmUpdates({views, guest, staff, go, data}) {
  // The earlier reservation and check-in changed data only.
  await go(guest, 'program&filter=Outdoors')
  assert.equal(await form(guest, 'layout').count(), 0)
  await go(staff, 'edit&id=1')
  const editor = form(staff, 'edit')
  await editor.locator('input[name=place]').fill('North Pier')
  fs.writeFileSync(path.join(views,'edition.txt'), 'afterhours\n')
  await submit(staff, editor)
  await go(staff, 'edit&id=1')
  assert.equal(await editor.locator('input[name=place]').inputValue(), 'North Pier')
  assert.equal(await form(staff, 'layout').count(), 0, 'Keep update actions out of the editor')

  const before = digest(data)
  await html(await guest.reload())
  assert.equal(await guest.locator('h1').textContent(), 'Common Ground')
  assert.match(await guest.locator('main').innerText(), /North Pier/)
  assert.equal(await prompt(guest).isVisible(), true)
  await capture(guest, 'update-phone')
  await choose(guest, 'Dismiss')
  await html(await guest.reload())
  assert.equal(await prompt(guest).count(), 0)
  assert.equal(await form(guest, 'layout').getByRole('button',{name:'Update',exact:true}).isVisible(), true)
  assert.equal(await guest.locator('h1').textContent(), 'Common Ground')
  await form(guest, 'layout').scrollIntoViewIfNeeded()
  await capture(guest, 'dismissed-phone')
  await go(staff, 'program')
  assert.equal(await prompt(staff).isVisible(), true, 'Dismissal belongs to one session')
  await capture(staff, 'update-desktop')
  await choose(guest, 'Update')
  assert.equal(new URL(guest.url()).searchParams.get('filter'), 'Outdoors')
  assert.equal(await guest.locator('h1').textContent(), 'After Hours')
  assert.equal(await form(guest, 'layout').count(), 0)
  await capture(guest, 'updated-phone')
  await html(await staff.reload())
  assert.equal(await staff.locator('h1').textContent(), 'Common Ground')

  // A new release can have the same presentation. Dismiss only that revision.
  const release = path.join(views,'afterhours','release.txt')
  fs.writeFileSync(release, 'new-release')
  await go(guest, 'tickets')
  assert.equal(await prompt(guest).isVisible(), true)
  await capture(guest, 'update-tickets')
  await choose(guest, 'Dismiss')
  fs.writeFileSync(release, 'next-release')
  await html(await guest.reload())
  assert.equal(await prompt(guest).isVisible(), true)
  await choose(guest, 'Update')
  assert.equal(await guest.locator('h1').textContent(), 'My tickets')
  assert.equal(await form(guest, 'layout').count(), 0)
  await choose(staff, 'Update')
  assert.equal(await staff.locator('h1').textContent(), 'Common Ground', 'A stale button cannot accept a later release')
  assert.equal(await prompt(staff).isVisible(), true)
  assert.equal(digest(data), before)
  console.log('Update toast passed with live event edits, dismissal, independent sessions and release changes.')
}

async function gatehouse({views, guest, staff, go, data, state, record, forTicket}) {
  const selector = path.join(views, 'edition.txt')
  const walk = page => page.locator('main article').filter({hasText:'Riverfront photo walk'})
  const roster = walk(staff).getByRole('link', {name:'Guest list', exact:true})
  const checkCount = async count => {
    await go(staff, 'program')
    const booked = state().tickets.filter(t => t.session === record.session)
    assert.equal(booked.filter(t => t.inside).length, count)
    assert.ok((await walk(staff).innerText()).includes(`${count} of ${booked.length} checked in`))
    assert.equal(await prompt(staff).count(), 0)
  }
  const openRoster = async () => {
    const [response] = await Promise.all([staff.waitForNavigation(), roster.click()])
    await html(response)
    assert.equal(new URL(staff.url()).searchParams.get('id'), String(record.session))
  }
  const checkRow = async inside => {
    const heading = staff.getByRole('heading', {name:inside ? 'Checked in' : 'Expected', exact:true})
    const action = forTicket(inside ? 'undo' : 'checkin')
    const group = staff.locator('article > section').filter({has:heading})
    const row = group.locator('.guest').filter({has:action})
    assert.ok(await row.getByText(record.name, {exact:true}).isVisible())
    assert.equal(await staff.getByText(record.name, {exact:true}).count(), 1)
    assert.equal(await forTicket(inside ? 'checkin' : 'undo').count(), 0)
    assert.equal(state().tickets.find(t => t.id === record.id).inside, inside)
  }

  const before = digest(data)
  fs.writeFileSync(selector, 'gatehouse\n')
  for (const page of [staff,guest]) {
    await go(page, 'program')
    assert.equal(await page.locator('h1').textContent(), 'Common Ground')
    assert.ok(await prompt(page).isVisible())
    await choose(page, 'Update')
    assert.equal(await page.locator('h1').textContent(), 'Gatehouse')
  }
  assert.equal(await staff.locator('main article').count(), state().events.length)
  await checkCount(2)
  await capture(staff, 'gatehouse-program')
  await capture(guest, 'gatehouse-guest')
  const guestProgram = await guest.locator('main').innerText()
  assert.doesNotMatch(guestProgram, /Guest list|\d+ of \d+ checked in|Cam Rose|Marin Chen/i)
  assert.equal(await guest.locator('a[href*="page=organizer"],a[href*="page=edit"],a[href*="page=create"]').count(), 0)
  assert.equal(await walk(guest).locator('a[href="/desk?page=reserve&id=1"]').count(), 1)
  const link = await roster.getAttribute('href')
  const denied = await guest.request.get(new URL(link, guest.url()).href)
  assert.equal(denied.status(), 404)
  assert.doesNotMatch(await denied.text(), /cam@example\.test|marin@example\.test/)
  assert.equal(digest(data), before)

  await openRoster()
  await checkRow(true)
  await submit(staff, forTicket('undo'), 'Undo check-in')
  await checkRow(false)
  await capture(staff, 'gatehouse-expected')
  const lookup = form(staff, 'find')
  for (const term of [record.email, 'missing@example.test']) {
    await lookup.locator('[name=search]').fill(term)
    await html(await post(staff, lookup))
    const match = term === record.email
    assert.deepEqual(await staff.locator('.roster h3').allTextContents(), match ? ['Search results'] : [])
    assert.deepEqual(await staff.locator('.guest .person').allTextContents(), match ? [record.name] : [])
    if (!match) assert.ok(await staff.getByText('No guests match that search.', {exact:true}).isVisible())
  }
  await checkCount(1)
  await openRoster()
  await submit(staff, forTicket('checkin'), 'Check in')
  await checkRow(true)
  await checkCount(2)

  const updated = digest(data)
  fs.unlinkSync(selector)
  for (const page of [staff,guest]) {
    await html(await page.reload())
    assert.ok(await prompt(page).isVisible())
    await choose(page, 'Update')
    assert.equal(await page.locator('h1').textContent(), 'Common Ground')
    assert.equal(await prompt(page).count(), 0)
  }
  assert.equal(digest(data), updated)
  console.log('Gatehouse passed role checks, queue movement, live counts and rollback in both signed-in sessions.')
}

async function run() {
  const rollout = process.argv.includes('--gatehouse')
  const confirm = rollout || process.argv.includes('--confirm-layouts')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fieldday-ssr-'))
  const views = path.join(root, 'views')
  const template = path.join(views, 'page.jot')
  const stylesheet = path.join(views, 'page.css')
  const data = path.join(root, 'event.json')
  const state = () => JSON.parse(fs.readFileSync(data, 'utf8'))
  const artifacts = () => [server, ...['index.html','index.css','client.mjs','fieldday.wasm']
    .map(file => path.join(site, file))].map(digest)
  const forbidden = []
  let child, browser
  try {
    fs.cpSync(path.join(live, 'views'), views, {recursive:true})
    fs.rmSync(path.join(views, 'edition.txt'), {force:true})
    const original = artifacts()
    const args = ['--site',site,'--views',views,'--data',data,'--port','0']
    if (confirm) args.push('--confirm-layouts')
    child = spawn(server, args,
      {stdio:['ignore','pipe','inherit']})
    const url = await start(child)
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/$/)
    browser = await chromium.launch({headless:true, executablePath:process.env.CHROMIUM_PATH || undefined})
    async function open(account, width) {
      const context = await browser.newContext({javaScriptEnabled:false, serviceWorkers:'block',
        viewport:{width,height:900}})
      await context.route('**/*', route => {
        const r = route.request()
        if (!r.url().startsWith(url) || r.resourceType()==='script' || /\.(?:m?js|wasm)\b/i.test(r.url())) {
          forbidden.push(r.url())
          return route.abort()
        }
        return route.continue()
      })
      const page = await context.newPage()
      page.setDefaultTimeout(10000)
      const login = await html(await page.goto(url + 'desk'))
      assert.doesNotMatch(login, /marin@example\.test/)
      const signIn = form(page, 'login')
      await signIn.locator('select[name=account]').selectOption(account)
      const program = await submit(page, signIn)
      assert.match(program, /Riverfront photo walk/)
      assert.match(program, /Common Ground/)
      return page
    }
    const guest = await open('mira', 390)
    const staff = await open('desk', 1280)
    const go = async (page, query) => html(await page.goto(url + 'desk?page=' + query))
    async function follow(page, label) {
      const [response] = await Promise.all([page.waitForNavigation(), page.getByRole('link',{name:label}).click()])
      return html(response)
    }

    const denied = await guest.request.get(url + 'desk?page=organizer&id=1')
    assert.equal(denied.status(), 404)
    assert.doesNotMatch(await denied.text(), /marin@example\.test/)
    const reserve = await go(guest, 'reserve&id=1')
    assert.doesNotMatch(reserve, /marin@example\.test/)
    const booking = form(guest, 'book')
    const email = 'cam@example.test'
    await booking.locator('input[name=name]').fill('Cam Rose')
    await booking.locator('input[name=email]').fill(email)
    const ticket = await submit(guest, booking)
    assert.match(ticket, /Riverfront photo walk/)
    assert.doesNotMatch(ticket, /marin@example\.test/)
    const record = state().tickets.find(t => t.email === email)
    assert.ok(record && !record.inside)
    const roster = await go(staff, 'organizer&id=1')
    assert.match(roster, /Cam Rose/)
    const lookup = form(staff, 'find')
    await lookup.locator('[name=search]').fill(email)
    const results = await html(await post(staff, lookup))
    assert.match(results, /Cam Rose/)
    assert.doesNotMatch(results, /marin@example\.test/)
    assert.equal(new URL(staff.url()).search, '')
    assert.equal(Object.keys(state().receipts).length, 1)
    const forTicket = action => form(staff, action).filter({
      has:staff.locator('input[name=id][value="' + record.id + '"]')
    })
    await submit(staff, forTicket('checkin'))
    const checked = await html(await guest.reload())
    assert.match(checked, /checked in/i)
    assert.doesNotMatch(checked, /marin@example\.test/)
    assert.equal(state().tickets.find(t => t.id === record.id).inside, true)
    console.log('Server HTML handled sign-in, booking and check-in with scripts disabled in both browsers.')

    if (confirm) {
      if (rollout) await gatehouse({views,guest,staff,go,data,state,record,forTicket})
      else await confirmUpdates({views,guest,staff,go,data})
      assert.deepEqual(forbidden, [])
      assert.deepEqual(artifacts(), original)
      return
    }

    const title = 'River <script> & "Sound"'
    await go(staff, 'edit&id=1')
    const editor = form(staff, 'edit')
    await editor.locator('input[name=title]').fill(title)
    await editor.locator('input[name=place]').fill('North Pier')
    await submit(staff, editor)
    const program = await go(guest, 'program')
    assert.match(program, /River &lt;script&gt; &amp;/)
    assert.equal(await guest.locator('script').count(), 0)
    assert.ok((await guest.locator('body').innerText()).includes(title))
    await go(staff, 'edit&id=1')
    assert.equal(await editor.locator('input[name=title]').inputValue(), title)

    // A bearer-only client on the original API sees the same event. This
    // doesn't assume that the installed native client can display HTML.
    async function bearer(account) {
      const login = await fetch(url + 'login', {method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify({account})})
      assert.equal(login.status, 200)
      const {token} = await login.json()
      return {authorization:'Bearer ' + token, 'content-type':'application/json'}
    }
    const response = await fetch(url + 'snapshot', {headers:await bearer('mira')})
    assert.equal(response.status, 200)
    const board = await response.json()
    const session = board.value.events.find(s => s.id === 1)
    assert.equal(session.title, title)
    assert.equal(session.place, 'North Pier')
    assert.deepEqual(board.value.tickets.map(t => [t.id,t.inside]), [[record.id,true]])
    assert.equal(board.cursor, 4)
    assert.equal(Object.keys(state().receipts).length, 3)
    console.log('SSR escaped text and attribute values. The bearer snapshot confirmed all three changes.')

    // Run the reverse direction while a different organizer has an unsaved edit.
    await editor.locator('input[name=place]').fill('Unsaved location')
    const command = {kind:'edit', id:session.id, version:session.version, title, place:'Rose Garden',
      category:session.kind, time:session.time, seats:session.seats, detail:session.detail, name:'', email:''}
    const changed = await fetch(url + 'commit', {method:'POST', headers:await bearer('studio'),
      body:JSON.stringify({request:'remote-location',command})})
    assert.equal(changed.status, 200)
    assert.match(await html(await guest.reload()), /Rose Garden/)
    const stale = await post(staff, editor)
    assert.match(await html(stale, 409), /Another organizer changed/)
    assert.equal(await staff.locator('input[name=place]').inputValue(), 'Unsaved location')
    assert.equal(state().events.find(e => e.id === 1).place, 'Rose Garden')
    assert.equal(Object.keys(state().receipts).length, 4)
    console.log('A concurrent bearer edit reached HTML. The stale form retained its input without overwriting it.')

    await go(staff, 'organizer&id=1')
    await submit(staff, forTicket('undo'))
    await go(guest, 'tickets')
    await follow(guest, 'Cancel ticket')
    assert.equal(state().tickets.some(t => t.id === record.id), true, 'Opening the confirmation must be read-only')
    await submit(guest, form(guest, 'cancel'))
    assert.equal(state().tickets.some(t => t.id === record.id), false)
    await submit(staff, form(staff, 'pause'))
    await go(guest, 'reserve&id=1')
    assert.equal(await form(guest, 'book').count(), 0)
    await submit(staff, form(staff, 'open'))
    await html(await guest.reload())
    assert.equal(await form(guest, 'book').count(), 1)
    await follow(staff, /New session/)
    const create = form(staff, 'create')
    await create.locator('input[name=title]').fill('Illustrated postcards')
    await create.locator('input[name=place]').fill('Library')
    await create.locator('select[name=time]').selectOption('3:00 PM')
    await create.locator('select[name=category]').selectOption('Workshop')
    await create.locator('select[name=seats]').selectOption('6')
    await create.locator('textarea[name=detail]').fill('Make a postcard.')
    await submit(staff, create)
    assert.equal(await staff.locator('.roster h2').textContent(),'Illustrated postcards')
    await go(guest, 'program')
    const filtered = await follow(guest, 'Workshop')
    assert.match(filtered, /Illustrated postcards/)
    assert.doesNotMatch(filtered, /Rose Garden/)
    await follow(guest, 'All')
    assert.equal(Object.keys(state().receipts).length, 9)
    console.log('Undo, two-step cancellation, pausing, reopening, creation and filters worked through native HTML.')

    const oldPage = fs.readFileSync(template, 'utf8')
    const oldStyle = fs.readFileSync(stylesheet, 'utf8')
    const before = digest(data)
    fs.writeFileSync(template, `>> document:
  > main:
    > heading.1: Pocket timetable <
    > text: &name <
    ~> for (&events as $e):
      > article [key=$e.id]:
        > heading.2: $e.title <
      < article
    <~
  < main
<< document
`)
    fs.writeFileSync(stylesheet, 'main{display:grid;row-gap:23px}')
    const swapped = await html(await guest.reload())
    assert.match(swapped, /Pocket timetable/)
    assert.match(swapped, /Mira/)
    assert.equal(await guest.locator('main article h2').first().textContent(), title)
    assert.equal(await guest.locator('main').evaluate(el => getComputedStyle(el).rowGap), '23px')
    for (const unsupported of [
      '>> document:\n  > heading.1: Unfinished template',
      '>> document:\n  > link [url="javascript:void(0)"]: Unsafe link <\n<< document\n',
      `>> document:
  > form [on.submit=@post("https://example.invalid/desk/book", 1)]:
    > button [on.press=@form.submit]: Unsafe target <
  < form
<< document
`
    ]) {
      fs.writeFileSync(template, unsupported)
      const broken = await guest.reload()
      assert.equal(broken.status(), 503)
      assert.doesNotMatch(await broken.text(), /Unfinished template|Unsafe|example\.invalid|Mira|River|@example\.test/)
    }
    fs.writeFileSync(template, oldPage)
    fs.writeFileSync(stylesheet, oldStyle)
    const restored = await html(await guest.reload())
    assert.doesNotMatch(restored, /Pocket timetable/)
    assert.match(restored, /Common Ground/)
    assert.ok((await guest.locator('body').innerText()).includes(title))
    await submit(guest, form(guest, 'logout'))
    assert.equal(await form(guest, 'login').count(), 1)
    await html(await staff.reload())
    assert.equal(await form(staff, 'logout').count(), 1)
    assert.deepEqual(forbidden, [])
    assert.equal(digest(data), before)
    assert.deepEqual(artifacts(), original)
    console.log('Swapped and restored the server layout in one session. Invalid Jot returned 503. No JS or Wasm requested.')
  } finally {
    await browser?.close()
    if (child && child.exitCode === null && child.kill()) await once(child, 'exit')
    fs.rmSync(root, {recursive:true,force:true})
  }
}
run().catch(error => {console.error(error);process.exitCode=1})
