// IPHONE=<isolated UDID> AXE=<axe> node tests/auth.cjs
// No simulator boot or Mac input. The default suite uses loopback only.
// For HTTPS use a disposable simulator account and the exact FIELDDAY_URL.
const assert = require('node:assert/strict')
const {spawn, execFileSync} = require('node:child_process')
const {createHash} = require('node:crypto')
const {once} = require('node:events')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const {setTimeout: sleep} = require('node:timers/promises')
const {IPHONE: id, EVENT_QA: output} = process.env
const persistent = process.argv.includes('--sessions')
const citrus = persistent && process.argv.includes('--citruscon')
const appLogin = process.argv.includes('--app-login')
const shared = appLogin || process.argv.includes('--shared')
const switching = shared || process.argv.includes('--switch')
if (switching) assert.ok(persistent, 'Run --switch, --shared or --app-login with sessionSimulator.py')
const bundle = appLogin ? 'dev.jotkit.fieldday.login' : switching ? 'dev.jotkit.fieldday.events' :
  citrus ? 'dev.jotkit.citruscon.sessions' : persistent ? 'dev.jotkit.fieldday.sessions' : 'com.citrilith.fieldday'
const build = process.env.FIELDDAY_BUILD || path.resolve(__dirname, '../build')
const app = process.env.JOT_APP || path.join(build,'ios-sim-app/JotApp.app')
const run = (cmd, args, env = {}) => execFileSync(cmd, args, {
  encoding:'utf8', timeout:60000, env:{...process.env, ...env}
})
const sim = (cmd, ...args) => run('xcrun', ['simctl', cmd, id, ...args])
const axe = (...args) => run(process.env.AXE || 'axe', [...args, '--udid', id])

function controls() {
  const tree = JSON.parse(axe('describe-ui'))
  if (tree[0]?.AXLabel !== 'Fieldday') return []
  const rows = []
  function visit(node) {
    rows.push(node)
    for (const child of node.children || []) visit(child)
  }
  tree.forEach(visit)
  return rows
}

async function until(check, label) {
  const end = Date.now() + 12000
  do {
    const result = check()
    if (result) return result
    await sleep(200)
  } while (Date.now() < end)
  throw Error('Timed out waiting for ' + label)
}

const see = label => until(() => controls().some(n => n.AXLabel === label), label)
async function tap(label, expectedID) {
  const {x,y} = await until(() => {
    const rows = controls()
    const target = rows.find(n => n.AXLabel === label && n.enabled !== false &&
      (['Button', 'PopUpButton', 'MenuItem', 'Link'].includes(n.type) || ['Username','Password'].includes(label)))
    if (!target) return
    if (expectedID && target.AXUniqueId) assert.equal(target.AXUniqueId, expectedID)
    const f = target.frame
    const x = Math.round(f.x + f.width/2), y = Math.round(f.y + f.height/2)
    assert.ok(x > 0 && x < rows[0].frame.width && y > 0 && y < rows[0].frame.height,
      'Offscreen control ' + label)
    return {x,y}
  }, label)
  axe('tap', '-x', String(x), '-y', String(y))
  await sleep(550)
}

// Book through the real authority from two other sessions. The iOS client
// must fetch only the current owner's ticket, even with an identical cursor.
async function book(url, account) {
  async function post(route, body, token) {
    const response = await fetch(url + route, {
      method:'POST', redirect:'error', signal:AbortSignal.timeout(5000),
      headers:{'content-type':'application/json', ...(token ? {authorization:'Bearer ' + token} : {})},
      body:JSON.stringify(body)
    })
    assert.equal(response.status, route === 'logout' ? 204 : 200, route)
    if (response.status === 200) return response.json()
  }
  const {token} = await post('login', {account})
  const command = {kind:'book', id:1, version:0, name:account + ' Test', email:account + '@example.test',
    title:'', place:'', time:'', category:'', seats:0, detail:''}
  const result = await post('commit', {request:'reserve', command}, token)
  await post('logout', {}, token)
  assert.equal(result.value.tickets.length, 1)
  return result.value.tickets[0]
}

async function tickets(name, owner, other) {
  await tap(name + ', Guest')
  await see('Live')
  await tap('My tickets')
  await see('FD-' + owner.id)
  await see(owner.email)
  const labels = controls().map(n => n.AXLabel)
  assert.ok(!labels.includes(other.email) && !labels.includes('FD-' + other.id), 'Another guest’s ticket is visible')
  assert.ok(!labels.includes('Organizer'), 'Guest has staff controls')
}

async function signedOut() {
  await see('Rowan, Guest')
  await see('Mira, Guest')
  const labels = controls().map(n => n.AXLabel).join('\n')
  assert.doesNotMatch(labels, /FD-\d+|@example\.test|My tickets|cancel ticket|Release this seat/i)
}

function fixtureService(server, origin, con, views) {
  let service
  const start = async () => {
    const folder = process.env.FIELDDAY_SESSION_FIXTURE
    assert.equal(new URL(origin).hostname, '127.0.0.1')
    const file = name => path.join(folder, name)
    service = spawn(server, con ? [
      '--port','0','--data',file('con.json'),'--phone',file('service.json')
    ] : [
      '--site', file('public'), '--data', file('event.json'), '--listen', new URL(origin).host,
      '--origin', origin, '--tls-cert', file('leaf.crt'), '--tls-key', file('leaf.key'),
      '--auth-file', file('accounts.json'), '--session-file', file('sessions.json'),
      ...(shared ? ['--partner-dir', file('tickets')] : []),
      ...(views ? ['--views',path.resolve(__dirname,'../views'),'--confirm-layouts'] : []),
    ], {stdio:['ignore','pipe','inherit']})
    await new Promise((resolve,reject) => {
      const expected = con ? 'CitrusCon guest service listening on '+origin : origin+'/'
      let output = ''
      const timeout = setTimeout(()=>reject(Error('No HTTPS service')),10000)
      timeout.unref()
      service.stdout.on('data', data => {
        output += data
        if (output.split('\n').includes(expected)) {
          clearTimeout(timeout)
          resolve()
        }
      })
      service.once('exit', () => reject(Error('Server stopped')))
      service.once('error', reject)
    })
  }
  const stop = async () => {
    if (service?.pid && service.exitCode === null && service.kill()) await once(service,'exit')
    service = null
  }
  return {start, stop}
}

const launch = () => run('xcrun', ['simctl','launch','--terminate-running-process',id,bundle])
const restart = () => { sim('terminate',bundle); launch() }
async function submit(secret) {
  await tap('Password')
  execFileSync(process.env.AXE || 'axe', ['type','--stdin','--udid',id],
    {input:secret,timeout:15000,stdio:['pipe','ignore','ignore']})
  await tap('Sign in')
}

async function turnOff(control) {
  axe('tap','--id',control)
  await until(() => controls().some(n => n.AXUniqueId === control && n.AXValue === '0'), control + ' disabled')
}
async function menu(action) {
  await tap('Navigation menu')
  await tap(action, action === 'Sign out' ? undefined : 'switch.' + action.toLowerCase())
}
async function draftAcrossSwitch(showCitrus) {
  await tap('Reserve ↗')
  const name = 'jot.remote.field.name'
  const draft = 'Cedar'
  const hasDraft = () => controls().some(n => n.AXUniqueId === name && n.AXValue === draft)
  await until(() => controls().some(n => n.AXUniqueId === name), 'guest reservation form')
  axe('tap','--id',name)
  axe('type',draft)
  await until(hasDraft, 'unsubmitted reservation draft')
  await menu('CitrusCon')
  await showCitrus()
  assert.ok(!controls().some(n => n.AXUniqueId === name || n.AXValue === draft))
  await menu('Fieldday')
  await until(hasDraft, 'restored reservation draft')
  console.log('PASS  A warm event switch kept the unsubmitted draft private and restored it on return.')
}

async function appLoginJourney({field, con, passwords, pages, grants}) {
  const accounts = ['mira','rowan','desk']
  function capture(name) {
    if (!output) return
    fs.mkdirSync(output,{recursive:true})
    sim('io','screenshot',path.join(output,name + '.png'))
  }
  const loggedOut = async () => {
    await see('Password')
    const rows = controls()
    const find = name => rows.find(n => n.AXUniqueId === 'jot.login.' + name)
    const username = find('username'), password = find('password')
    assert.ok(username && (!username.AXValue || username.AXValue === 'Username'))
    assert.ok(password && (!password.AXValue || password.AXValue === 'Password'))
    assert.ok(find('remember') && !find('shared'))
    assert.ok(rows.some(n => n.type === 'Button' && n.AXLabel === 'Sign in'))
    assert.ok(!rows.some(n => n.AXUniqueId?.startsWith('event.') ||
      ['Choose event','Mira, Guest','Rowan, Guest','Organizer, Event desk','CitrusCon',...pages].includes(n.AXLabel)))
  }
  const chooser = async (staff = false) => {
    await see('Choose event')
    const rows = controls()
    assert.ok(!rows.some(n => ['Username','Password','Sign in',...pages].includes(n.AXLabel)))
    assert.ok(rows.some(n => n.AXUniqueId === 'event.fieldday' && n.enabled !== false))
    assert.equal(rows.some(n => n.AXUniqueId === 'event.citruscon'), !staff)
  }
  const login = async (index, remember) => {
    await loggedOut()
    if (index === 0) capture('login')
    if (!remember) await turnOff('jot.login.remember')
    await tap('Username')
    axe('type',accounts[index])
    await until(() => controls().some(n => n.AXUniqueId === 'jot.login.username' &&
      n.AXValue === accounts[index]), 'entered username')
    if (index === 0) {
      await submit('IncorrectFixturePassword')
      await see('Sign-in failed. Check your username and password.')
      assert.ok(!controls().some(n => n.AXUniqueId?.startsWith('event.')))
      assert.equal(grants(0).length + grants(1).length,0)
    }
    await submit(passwords[index])
    await chooser(index === 2)
    if (index === 0) capture('chooser')
  }
  const choose = title => tap(title, 'event.' + title.toLowerCase())
  const active = async index => {
    await see(pages[index])
    assert.ok(!controls().some(n => ['Password','Choose event',pages[1-index]].includes(n.AXLabel)))
  }
  await login(0,true)
  const original = grants(0)
  assert.equal(original.length,1)
  assert.equal(original[0].kind,'app-v1')
  assert.equal(original[0].account,'mira')
  await choose('Fieldday')
  await active(0)
  await draftAcrossSwitch(() => active(1))
  await menu('CitrusCon')
  await active(1)
  assert.equal(grants(1).length,0)
  await menu('Sign out')
  await see('Discard changes and sign out')
  capture('confirm')
  await tap('Cancel')
  await active(1)
  assert.ok(!controls().some(n => n.AXLabel === 'Discard changes and sign out'))
  console.log('PASS  One app sign-in preceded event selection. Both events opened with a single saved app grant.')

  // A cold start verifies the app identity. Event availability is checked
  // independently, without sending a second password or erasing the grant.
  await field.stop()
  await con.stop()
  restart()
  await see('Retry')
  assert.ok(!controls().some(n => ['Choose event','Password',...pages].includes(n.AXLabel)))
  await field.start()
  await tap('Retry')
  await chooser()
  await choose('CitrusCon')
  await see('Couldn’t open CitrusCon. Try again or choose another event.')
  await chooser()
  await con.start()
  await choose('CitrusCon')
  await active(1)
  assert.ok(JSON.stringify(grants(0)) === JSON.stringify(original), 'Saved app grant changed on resume')
  assert.equal(grants(1).length,0)
  console.log('PASS  A cold launch restored the chooser. CitrusCon recovered from an outage without another sign-in.')

  await menu('Sign out')
  await loggedOut()
  await until(() => grants(0).length === 0,'app grant revocation')
  assert.equal(grants(1).length,0)
  restart()
  await loggedOut()
  console.log('PASS  Signing out in CitrusCon closed both events and revoked the app grant.')

  await login(1,false)
  await choose('CitrusCon')
  await active(1)
  await menu('Fieldday')
  await active(0)
  assert.ok(!controls().some(n => n.AXValue === 'Cedar'))
  assert.equal(grants(0).length + grants(1).length,0)
  restart()
  await loggedOut()
  console.log('PASS  A one-time guest login opened both events and stayed signed out on relaunch.')

  await login(2,true)
  await choose('Fieldday')
  await active(0)
  await tap('Navigation menu')
  assert.ok(!controls().some(n => n.AXLabel === 'CitrusCon' || n.AXUniqueId === 'switch.citruscon'))
  await tap('Sign out')
  await loggedOut()
  await until(() => grants(0).length === 0,'organizer app grant revocation')
  console.log('PASS  An organizer could access Fieldday only, in both the chooser and event menu.')
}

async function switchEvents() {
  const {FIELDDAY_URL: primary, CITRUSCON_URL: secondary, FIELDDAY_SESSION_FIXTURE: root} = process.env
  const bundled = name => JSON.parse(fs.readFileSync(path.join(app, name), 'utf8'))
  const events = [bundled('JotWire.json'), bundled('JotEvents.json')[0].config]
  assert.notEqual(primary, secondary)
  for (const [event, origin] of [[events[0],primary],[events[1],secondary]]) {
    assert.equal(event.transport, 'https-v1')
    assert.equal(event.origin, origin)
    assert.equal(new URL(origin).hostname, '127.0.0.1')
  }
  assert.equal(events[0].signInPartner, shared ? events[1].storage : undefined)
  assert.equal(events[1].signInPartner, shared ? events[0].storage : undefined)
  assert.equal(events[0].appLogin === true, appLogin)
  assert.equal(events[1].appGuest === true, appLogin)
  const passwords = JSON.parse(fs.readFileSync(0, 'utf8'))
  assert.ok(passwords.length === (appLogin ? 3 : 2) && passwords.every(p => /^[a-f0-9]{24}$/.test(p)) &&
    new Set(passwords).size === passwords.length)
  const field = fixtureService(process.env.FIELDDAY_SERVER, primary, false, true)
  const con = fixtureService(process.env.CITRUSCON_SERVER, secondary, true, true)
  const pages = ['Riverfront photo walk', 'Inside AetherVale']
  const files = ['sessions.json', 'con-sessions.json'].map(file => path.join(root,file))
  const grants = index => JSON.parse(fs.readFileSync(files[index], 'utf8')).rows
  const guests = ['Mira', 'Rowan']
  const profiles = shared ? [0, 0] : [0, 1]
  const saved = []
  function check(index) {
    const rows = grants(index)
    assert.equal(rows.length, 1)
    assert.equal(rows[0].account, guests[profiles[index]].toLowerCase())
    // The original grant must survive each switch.
    const idHash = Buffer.from(rows[0].id_hash).toString('hex')
    saved[index] ??= idHash
    assert.ok(saved[index] === idHash)
  }
  async function enter(index, {remember = true, pair = shared} = {}) {
    const guest = guests[profiles[index]]
    await tap(guest + ', Guest')
    await see('Password')
    const form = controls()
    assert.ok(form.some(n => n.AXUniqueId === 'jot.login.username' && n.AXValue === guest.toLowerCase()))
    assert.ok(form.some(n => n.AXUniqueId === 'jot.login.remember' && n.AXValue === '1'))
    const toggle = form.find(n => n.AXUniqueId === 'jot.login.shared')
    if (shared) assert.equal(toggle?.AXValue, '1')
    else assert.ok(!toggle)
    if (shared && !pair) await turnOff('jot.login.shared')
    if (!remember) await turnOff('jot.login.remember')
    await submit(passwords[profiles[index]])
    await active(index, remember)
  }
  async function active(index, remember = true) {
    await see(pages[index])
    assert.ok(!controls().some(n => ['Password','Choose event','Organizer',pages[1-index]].includes(n.AXLabel)))
    if (remember) check(index)
    else assert.equal(grants(index).length, 0)
  }
  sim('install', app)
  try {
    await field.start()
    await con.start()
    launch()
    if (appLogin) {
      await appLoginJourney({field, con, passwords, pages, grants})
      return
    }
    await tap('Fieldday')
    await see('Common Ground')
    await enter(0)
    if (!shared) assert.equal(grants(1).length, 0)
    await menu('CitrusCon')
    if (shared) {
      await active(1)
      assert.ok(saved[0] !== saved[1])
      console.log('PASS  One Fieldday login opened CitrusCon for the same guest with separate device grants.')
    } else {
      await see('SEATTLE   /   AUG 21–22, 2027')
      await enter(1)
    }
    await menu('Fieldday')
    await active(0)
    await draftAcrossSwitch(() => active(1))
    check(0)
    await menu('CitrusCon')
    await active(1)
    restart()
    await active(1)
    await menu('Fieldday')
    await active(0)
    const data = sim('get_app_container',bundle,'data').trim()
    const preferences = path.join(data,'Library','Preferences',bundle+'.plist')
    const raw = run('/usr/bin/plutil',['-convert','json','-o','-',preferences])
    const pointers = Object.entries(JSON.parse(raw)).filter(([key]) => key.startsWith('JotWire.session.'))
    assert.equal(pointers.length, 2)
    // Only public IDs may be stored here. Match them to the two servers
    // without printing any credential or reading the device Keychain.
    for (const hash of saved) {
      assert.ok(pointers.some(([,value]) => createHash('sha256').update(value).digest('hex') === hash))
    }
    for (const text of [raw,...files.map(file => fs.readFileSync(file,'utf8'))])
      assert.ok(passwords.every(secret => !text.includes(secret)), 'Unexpected password in saved state')
    console.log('PASS  The menu switched events using separate guest grants across a cold launch.')

    // A warm workspace can still have valid local access. Drop both in-memory
    // clients to force server verification before displaying the other event.
    await con.stop()
    restart()
    await active(0)
    await menu('CitrusCon')
    await see('Retry')
    assert.ok(!controls().some(n => pages.includes(n.AXLabel)))
    await tap('Fieldday')
    await active(0)
    await con.start()
    check(1)
    console.log('PASS  The chooser returned to Fieldday while CitrusCon was unavailable.')

    await menu('Sign out')
    await signedOut()
    await until(() => grants(0).length === 0,'Fieldday revocation')
    if (shared) {
      await tap('Rowan, Guest')
      await see('Password')
      assert.ok(!controls().some(n => n.AXUniqueId === 'jot.login.shared'),
        'A fresh login must not overwrite a different active account')
    }
    await tap('CitrusCon')
    await active(1)
    await menu('Fieldday')
    await signedOut()
    await tap('CitrusCon')
    await active(1)
    await menu('Sign out')
    await signedOut()
    await until(() => grants(1).length === 0,'CitrusCon revocation')
    restart()
    await signedOut()
    assert.equal(grants(0).length + grants(1).length, 0)
    console.log('PASS  Sign-out revoked only the selected event. Neither grant returned after both sign-outs.')
    if (shared) {
      // Reverse the direction using a different guest and a one-time session.
      profiles.fill(1)
      await tap('CitrusCon')
      await enter(1, {remember:false})
      await menu('Fieldday')
      await active(0, false)
      restart()
      await signedOut()
      await tap('CitrusCon')
      await signedOut()
      assert.equal(grants(0).length + grants(1).length, 0)
      console.log('PASS  One-time CitrusCon login opened Fieldday. Neither event stayed signed in after relaunch.')

      saved.length = 0
      await enter(1, {pair:false})
      await menu('Fieldday')
      await signedOut()
      assert.equal(grants(0).length, 0)
      await tap('CitrusCon')
      await active(1)
      await menu('Sign out')
      await signedOut()
      await until(() => grants(1).length === 0,'CitrusCon revocation')
      console.log('PASS  Turning off shared sign-in opened only CitrusCon.')

      await con.stop()
      await tap('Fieldday')
      await enter(0)
      await see('Signed in to Fieldday only. Open CitrusCon to sign in separately.')
      await con.start()
      await menu('CitrusCon')
      await signedOut()
      assert.equal(grants(1).length, 0)
      await tap('Fieldday')
      await active(0)
      await menu('Sign out')
      await signedOut()
      await until(() => grants(0).length === 0,'Fieldday revocation')
      console.log('PASS  An unreachable partner left Fieldday signed in with a specific notice and no silent retry.')
    }
  } finally {
    await Promise.all([field.stop(), con.stop()])
    sim('uninstall', bundle)
  }
}

async function remote() {
  const {origin,protocol} = new URL(process.env.FIELDDAY_URL)
  const settings = citrus
    ? JSON.parse(fs.readFileSync(path.join(app, 'JotEvents.json'), 'utf8'))[0].config
    : JSON.parse(fs.readFileSync(path.join(app, 'JotWire.json'), 'utf8'))
  assert.ok(protocol === 'https:' && settings.transport === 'https-v1' && settings.origin === origin,
    'Build a password-required simulator app for this origin first')
  const password = process.env.FIELDDAY_PASSWORD
  assert.ok(password && /^[a-zA-Z0-9]{15,128}$/.test(password), 'Use an alphanumeric test password for AXe')
  delete process.env.FIELDDAY_PASSWORD
  // The private harness runs only with our disposable loopback app ID and CA.
  const views = persistent && process.argv.includes('--views')
  const guest = citrus || (views && process.argv.includes('--guest'))
  const profile = guest ? 'Rowan, Guest' : 'Organizer, Event desk'
  const active = citrus ? 'Inside AetherVale' : views ? 'Riverfront photo walk' : 'Work offline'
  const {start,stop} = fixtureService(process.env.FIELDDAY_SERVER, origin, citrus, views)
  sim('install', app)
  try {
    if (persistent) await start()
    launch()
    if (citrus) {
      await tap('CitrusCon')
      await see('SEATTLE   /   AUG 21–22, 2027')
    }
    await signedOut()
    await tap(profile)
    await see('Password')
    const form = controls()
    assert.ok(form.some(n => n.AXUniqueId === 'jot.login.username' && n.AXValue === (guest ? 'rowan' : 'desk')))
    assert.ok(form.some(n => n.AXUniqueId === 'jot.login.password' && n.AXLabel === 'Password'))
    console.log('PASS paired profile and password controls')
    await submit('IncorrectFixturePassword')
    await see('Sign-in failed. Check your profile and password.')
    await submit(password)
    await see(active)
    if (persistent) {
      sim('terminate',bundle)
      await stop()
      launch()
      await see('Retry')
      assert.ok(!controls().some(n => n.AXLabel === active))
      await start()
      await tap('Retry')
      await see(active)
      sim('terminate',bundle)
      launch()
      await see(active)
      if (citrus) {
        await see('My plan')
        assert.ok(!controls().some(n => ['Choose event','Password'].includes(n.AXLabel)))
        console.log('PASS  The event picker restored CitrusCon directly to the signed-in schedule.')
      }
      if (guest) {
        assert.ok(!controls().some(n => n.AXLabel === 'Organizer'))
        console.log('PASS  The Rowan guest session resumed without organizer controls.')
      }
      console.log('PASS  Offline restart kept private data locked. Retry and a second cold launch restored the Keychain session.')
    }
    await tap('Navigation menu')
    await tap('Sign out')
    await signedOut()
    assert.ok(!controls().some(n => n.AXLabel?.startsWith('Open offline')))
    if (persistent) {
      const grants = () => JSON.parse(fs.readFileSync(path.join(process.env.FIELDDAY_SESSION_FIXTURE,'sessions.json'))).rows.length
      await until(() => grants() === 0,'server to revoke the saved grant')
      sim('terminate',bundle)
      launch()
      await signedOut()
      await tap(profile)
      await see('Password')
      // AXe's accessibility tap sends real down/up events for a native switch.
      const toggled = value => controls().some(n =>
        n.AXUniqueId === 'jot.login.remember' && n.AXValue === value)
      await until(() => toggled('1'),'remember enabled by default')
      axe('tap','--id','jot.login.remember')
      await until(() => toggled('0'),'remember disabled')
      await submit(password)
      await see(active)
      assert.equal(grants(),0)
      sim('terminate',bundle)
      launch()
      await signedOut()
      console.log('PASS  Explicit sign-out and a one-time login both stayed signed out on relaunch.')
    }
    console.log('PASS  iOS rejected an incorrect password, signed in over HTTPS and returned to locked profiles.')
  } finally {
    await stop()
    sim('terminate', bundle)
  }
}

async function main() {
  assert.ok(id && fs.existsSync(app), 'Set IPHONE and build the Fieldday simulator app first')
  const devices = JSON.parse(run('xcrun', ['simctl','list','devices','--json'])).devices
  assert.ok(Object.values(devices).flat().some(d => d.udid === id && d.state === 'Booted' &&
    d.name.startsWith('Fieldday isolated ')), 'Use a booted, isolated Fieldday simulator')
  assert.equal(run('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', path.join(app,'Info.plist')]).trim(), bundle)
  if (persistent) assert.ok(process.env.FIELDDAY_URL && process.env.FIELDDAY_SESSION_FIXTURE)
  if (switching) return switchEvents()
  if (process.env.FIELDDAY_URL) return remote()
  if (output) fs.mkdirSync(output, {recursive:true})
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fieldday-auth-'))
  const data = path.join(dir, 'event.json')
  const state = () => JSON.parse(fs.readFileSync(data, 'utf8'))
  const server = spawn(path.join(build, 'fieldday-server'), [
    '--site', path.join(build, 'public'), '--port', '0', '--data', data
  ], {stdio:['ignore','pipe','inherit']})
  let relay, launched = false, expire = false, commits = 0, logouts = 0
  try {
    const url = await new Promise((resolve, reject) => {
      server.stdout.once('data', chunk => resolve(String(chunk).trim()))
      server.once('error', reject)
      server.once('exit', () => reject(Error('Test server stopped')))
    })
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/$/)
    const rowan = await book(url, 'rowan'), mira = await book(url, 'mira')
    const before = state()

    // The relay injects a bodyless 401 into one continuation. Leave the
    // credential lifecycle to the generated host and the real Rust server.
    relay = http.createServer((req, res) => {
      if (!/^\/(login|snapshot(\?after=\d+)?|commit|receipt|logout)$/.test(req.url)) return res.destroy()
      if (expire && req.url.startsWith('/snapshot?after=')) {
        expire = false
        res.writeHead(401, {'content-length':0})
        return res.end()
      }
      if (req.url === '/commit') commits++
      const remote = http.request(new URL(req.url, url), {
        method:req.method, headers:{...req.headers, host:new URL(url).host}
      }, response => {
        if (req.url === '/logout' && response.statusCode === 204) logouts++
        res.writeHead(response.statusCode, response.headers)
        response.pipe(res)
      })
      remote.on('error', () => res.destroy())
      req.pipe(remote)
    })
    relay.listen(0, '127.0.0.1')
    await once(relay, 'listening')
    sim('install', app)
    run('xcrun', ['simctl','launch','--terminate-running-process',id,bundle],
      {SIMCTL_CHILD_FIELDDAY_PORT:String(relay.address().port)})
    launched = true
    await sleep(1300)
    await tickets('Rowan', rowan, mira)
    await tap('Navigation menu')
    await tap('Sign out')
    await signedOut()
    await until(() => logouts === 1, 'server logout confirmation')
    await tickets('Mira', mira, rowan)
    console.log('PASS  iOS sign-out revoked the session and switching guests isolated tickets at the same revision.')

    await tap('Cancel ticket')
    await see('Yes, cancel ticket')
    expire = true
    await signedOut()
    assert.equal(expire, false, 'The continuation never received the 401')
    assert.deepEqual(state(), before, 'Unconfirmed cancellation changed the event')
    await tickets('Rowan', rowan, mira)
    assert.ok(!controls().some(n => n.AXLabel === 'Yes, cancel ticket'))
    await tap('Cancel ticket')
    await tap('Yes, cancel ticket')
    await see('Ticket FD-' + rowan.id + ' cancelled.')
    await see('No tickets yet')
    const after = state()
    assert.deepEqual(after.tickets, before.tickets.filter(t => t.id !== rowan.id))
    assert.equal(after.cursor, before.cursor + 1)
    assert.equal(commits, 1)
    console.log('PASS  An empty 401 cleared the private screen and pending confirmation. Only Rowan’s explicit cancellation committed.')
  } catch (error) {
    if (launched) {
      if (output) sim('io','screenshot',path.join(output,'auth-error.png'))
      console.error(controls().filter(n => n.AXLabel).map(n => [n.type,n.AXLabel]).slice(0,35))
    }
    throw error
  } finally {
    try {
      if (launched) sim('terminate', bundle)
    } finally {
      relay?.close()
      relay?.closeAllConnections()
      if (server.pid && server.exitCode === null && server.kill()) await once(server, 'exit')
      fs.rmSync(dir, {recursive:true, force:true})
    }
  }
}
main().catch(error => {console.error(error); process.exitCode = 1})
