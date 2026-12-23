// Build examples/fieldday/pocket with --target ios-sim-app --persist first.
// IPHONE=<isolated UDID> JOT_APP=<path to JotApp.app> AXE=<axe> node jotkit/tests/apple-navigation.cjs
const assert = require('node:assert/strict')
const {execFileSync} = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const {setTimeout: sleep} = require('node:timers/promises')
const {IPHONE: id, JOT_APP: app, EVENT_QA: output} = process.env
const run = (program, ...args) => execFileSync(program, args, {encoding:'utf8', timeout:60000})
const sim = (command, ...args) => run('xcrun', 'simctl', command, id, ...args)
const axe = (...args) => run(process.env.AXE || 'axe', ...args, '--udid', id)
const shot = name => {
  if (output) sim('io', 'screenshot', path.join(output, 'pocket-' + name + '.png'))
}

function controls() {
  const rows = []
  function collect(node, bar = false) {
    const {x, y, width, height} = node.frame || {}
    const cy = Math.round(y + height / 2)
    bar ||= node.type === 'NavigationBar'
    // Some simulator versions omit the NavigationBar parent.
    rows.push({...node, cx:Math.round(x + width / 2), cy, inBar:bar || (cy > 44 && cy < 116)})
    for (const child of node.children || []) collect(child, bar)
  }
  for (const root of JSON.parse(axe('describe-ui'))) collect(root)
  return rows
}

const named = label => n => n.AXLabel === label
const button = label => n => n.type === 'Button' && named(label)(n)
const toolbar = label => n => n.inBar && ['Button','PopUpButton'].includes(n.type) && named(label)(n)
const back = n => n.inBar && n.type === 'Button' && n.frame.x < 50 &&
  (['Fieldday','Saved'].includes(n.AXLabel) || /\bback\b/i.test(n.AXLabel) || /backbutton/i.test(n.AXUniqueId))
const program = named('Common Ground')
const saved = named('My day')
const walk = button('View Riverfront photo walk')
const add = button('Save to my day')
const remove = button('Remove from my day')

async function wait(match, description) {
  const end = Date.now() + 11000
  let rows
  do {
    rows = controls()
    const node = rows.find(match)
    if (node) return node
    await sleep(200)
  } while (Date.now() < end)
  console.error(rows.filter(n => n.AXLabel).map(n => [n.type, n.AXLabel, n.cx, n.cy]).slice(0, 28))
  throw Error('Missing control in Pocket app: ' + description)
}

async function tap(match, description) {
  const node = await wait(match, description)
  assert.notEqual(node.enabled, false, description + ' is disabled')
  axe('tap', '-x', String(node.cx), '-y', String(node.cy))
  await sleep(600)
}

async function main() {
  assert.ok(id && app, 'Set IPHONE and JOT_APP')
  const devices = JSON.parse(run('xcrun', 'simctl', 'list', 'devices', '--json')).devices
  assert.ok(Object.values(devices).flat().some(d => d.udid === id && d.state === 'Booted' &&
    d.name.startsWith('Fieldday isolated ')), 'Use a booted, isolated Fieldday simulator')
  const bundle = run('/usr/libexec/PlistBuddy', '-c', 'Print :CFBundleIdentifier', path.join(app, 'Info.plist')).trim()
  assert.match(bundle, /^dev\.jotkit\.preview\.p[a-f0-9]{24}$/, 'Expected a generated Jot app')
  if (output) fs.mkdirSync(output, {recursive:true})
  const launch = () => run('xcrun', 'simctl', 'launch', '--terminate-running-process', id, bundle)
  sim('install', app)
  const folder = path.join(sim('get_app_container', bundle, 'data').trim(), 'Library', 'Application Support', bundle)
  // Reinstalling a build with a different schema must preserve older snapshots.
  const snapshots = () => new Map((fs.existsSync(folder) ? fs.readdirSync(folder) : [])
    .filter(name => /^session(-.+)?\.json$/.test(name))
    .map(name => [name, fs.readFileSync(path.join(folder, name))]))
  const before = snapshots()
  launch()
  try {
    // A prior interrupted run may have persisted a non-root screen.
    await sleep(1300)
    await wait(n => program(n) || back(n), 'initial screen')
    for (let depth = 0; depth < 2 && !controls().some(program); depth++) await tap(back, 'Back')
    await wait(program, 'program')
    shot('program')
    await tap(walk, 'open session')
    const original = await wait(n => add(n) || remove(n), 'save or remove')
    if (remove(original)) await tap(remove, 'remove prior pick')
    await tap(add, 'save session')
    await wait(remove, 'saved session')
    await tap(back, 'Back to program')
    await wait(program, 'program after Back')
    await tap(toolbar('Saved'), 'Saved shortcut')
    await wait(saved, 'saved list')
    await tap(walk, 'open saved session')
    await wait(remove, 'saved session in nested route')
    shot('session')

    launch()
    await sleep(1300)
    await wait(remove, 'restored pick and nested route, build with --persist')
    const after = snapshots()
    const changed = [...after.keys()].filter(name => !before.get(name)?.equals(after.get(name)))
    assert.equal(changed.length, 1, 'Expected exactly one saved session to change')
    assert.match(changed[0], /^session-.+\.json$/)
    for (const name of before.keys()) assert.ok(after.has(name), 'Older session was removed')
    await tap(back, 'Back to Saved')
    await wait(saved, 'saved list after restart')
    await wait(walk, 'restored session')
    shot('saved')
    await tap(back, 'Back to program')
    await wait(program, 'root after two Back actions')
    await tap(toolbar('Navigation menu'), 'open menu')
    const entry = n => !n.inBar && ['Button','MenuItem'].includes(n.type) && named('Saved')(n)
    await wait(entry, 'Saved in menu')
    shot('menu')
    await tap(entry, 'Saved in menu')
    await wait(saved, 'Saved via menu')
    if (add(original)) {
      await tap(walk, 'reopen pick')
      await tap(remove, 'restore original selection')
      await wait(add, 'pick removed')
      await tap(back, 'Back to Saved after removal')
      await wait(saved, 'saved list after removal')
      assert.ok(!controls().some(walk), 'Removed session still appears in Saved')
    }
    await tap(back, 'Back to program')
    await wait(program, 'program after menu')
    console.log('PASS  Generated iOS app, native Back, toolbar, menu and nested saved session across relaunch.')
  } catch (error) {
    shot('error')
    throw error
  } finally {
    sim('terminate', bundle)
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
