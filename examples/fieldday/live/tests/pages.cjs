// Run with an SSR-enabled Fieldday server. Only the disposable server's
// template and stylesheet change. Neither browser context can run scripts.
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

async function post(page, target) {
  const [response] = await Promise.all([page.waitForNavigation(), target.locator('button').click()])
  return response
}

async function submit(page, target) {
  const response = await post(page, target)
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

async function run() {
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
    const original = artifacts()
    child = spawn(server, ['--site',site,'--views',views,'--data',data,'--port','0'],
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
