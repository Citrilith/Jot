// Run with node --test checks/contract.test.mjs from this draft directory.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, lstatSync } from 'node:fs'
import { parseJotManifest } from '../../../../packages/compiler/dist/jotdata.js'
import { plan, accepts, calendarPlan } from './examples.mjs'

const examples = new URL('../examples/', import.meta.url)
const file = path => readFileSync(new URL(path, examples), 'utf8')
const read = path => path.endsWith('.jd') ? parseJotManifest(file(path)) : JSON.parse(file(path))
const workshop = path => read('workshop/' + path)
const members = workshop('jotkit.jd').workspace.members
const manifests = Object.fromEntries(members.map(m => [m, workshop(m + '/jotkit.jd')]))
const sorted = obj => Object.fromEntries(Object.keys(obj).sort().map(key => [key, obj[key]]))

test('The first local add edits only package fields and the lock', () => {
  const { before, expected } = read('first-add.json')
  const { changes } = expected
  const paths = changes.map(change => [change.file, change.op, change.key])
  assert.deepEqual(paths, [
    ['jotkit.jd', 'set', ['dependencies']],
    ['jotkit.jd', 'set', ['package']],
    ['jot.lock', 'set', []],
  ])
  assert.equal(expected.dryRun, true)
  assert.deepEqual(expected.addedExecutables, [])
  assert.deepEqual(expected.addedTargets, [])
  const after = structuredClone(before)
  for (const { key, value } of changes.slice(0, 2)) {
    assert.equal(Object.hasOwn(after, key[0]), false)
    after[key[0]] = value
  }
  assert.deepEqual(after, read('json/counter/jotkit.json'))
  assert.equal(after.appId, before.appId)
  assert.equal(JSON.stringify(changes[2].value, null, 2) + '\n', file('counter/jot.lock'))
})

test('The standalone counter owns a single local path without a workspace', () => {
  const app = read('counter/jotkit.jd')
  const lib = read('counter/packages/controls/jotkit.jd')
  const path = app.dependencies.controls.path.slice(2)
  assert.equal(path, 'packages/controls')
  assert.equal(lib.package.name, 'controls')
  const expected = {
    format: 1, members: ['.'],
    packages: [
      { path: '.', ...app.package, exports: {}, dependencies: { controls: path } },
      { path, ...lib.package, exports: { ...lib.exports }, dependencies: {} },
    ],
  }
  assert.deepEqual(read('counter/jot.lock'), expected)
  assert.match(file('counter/main.jot'), /import Controls from "controls"/)
  assert.match(file('counter/' + path + '/' + lib.exports['.']), /event change\(by: Int\)/)
})

for (const dir of ['counter', 'counter/packages/controls', 'workshop', ...members.map(m => 'workshop/' + m)]) {
  test(dir + ' JD and JSON manifests have identical values', () => {
    // JD uses null-prototype dictionaries. Compare the data, including field types.
    const jd = read(dir + '/jotkit.jd')
    assert.deepEqual(JSON.parse(JSON.stringify(jd)), read('json/' + dir + '/jotkit.json'))
  })
}

// The workshop uses only named member edges. This intentionally does not inspect host paths.
function graph(paths, sources) {
  const ids = new Map()
  for (const path of paths) {
    const { name } = sources[path].package
    if (ids.has(name)) throw new Error('package-source-conflict')
    ids.set(name, path)
  }
  const members = [...paths].sort()
  const packages = members.map(path => {
    const { package: { name, version }, exports = {}, dependencies = {} } = sources[path]
    const edges = {}
    const seen = new Set()
    for (const [alias, source] of Object.entries(dependencies)) {
      if (!ids.has(source.workspace)) throw new Error('package-member-missing')
      if (seen.has(source.workspace)) throw new Error('package-source-conflict')
      seen.add(source.workspace)
      edges[alias] = ids.get(source.workspace)
    }
    return { path, name, version, exports: sorted(exports), dependencies: sorted(edges) }
  })
  const byPath = new Map(packages.map(p => [p.path, p]))
  function visit(path, chain) {
    if (chain.includes(path)) throw new Error('package-cycle ' + [...chain, path].join(' -> '))
    for (const edge of Object.values(byPath.get(path).dependencies)) visit(edge, [...chain, path])
  }
  for (const path of members) visit(path, [])
  return { format: 1, members, packages }
}

test('The workshop lock is canonical and independent of discovery order', () => {
  const expected = file('workshop/jot.lock')
  const input = structuredClone(manifests)
  const app = input['apps/scoreboard']
  app.dependencies = Object.fromEntries(Object.entries(app.dependencies).reverse())
  for (const paths of [members, [...members].reverse()]) {
    assert.equal(JSON.stringify(graph(paths, input), null, 2) + '\n', expected)
  }
  for (const [path, pkg] of Object.entries(manifests)) {
    for (const name of Object.values(pkg.exports || {})) {
      assert.ok(lstatSync(new URL('workshop/' + path + '/' + name, examples)).isFile())
    }
  }
})

test('Two aliases preserve the same public type and internal helpers stay private', () => {
  const { packages } = graph(members, manifests)
  const [app, controls, scoring] = packages
  assert.equal(app.dependencies.score, controls.dependencies.points)
  assert.equal(scoring.path, app.dependencies.score)
  assert.equal(scoring.exports['.'], './score.jots')
  assert.equal(controls.exports.theme, './theme.joss')
  assert.equal(controls.exports.move, './Move.jot')
  assert.equal(Object.hasOwn(controls.exports, 'step'), false)
  assert.equal(Object.hasOwn(app.dependencies, 'points'), false)
  assert.match(file('workshop/packages/controls/Move.jot'), /from "\.\/step\.jots"/)
})

test('Two aliases in one owner cannot point to the same package', () => {
  const duplicate = structuredClone(manifests)
  const app = duplicate['apps/scoreboard']
  app.dependencies.points = app.dependencies.score
  assert.throws(() => graph(members, duplicate), /package-source-conflict/)
})

test('Unrelated settings leave the lock alone, public changes invalidate it', () => {
  const changed = structuredClone(manifests)
  const current = workshop('jot.lock')
  changed['apps/scoreboard'].appId = 'new-test-instance'
  assert.deepEqual(graph(members, changed), current)
  changed['packages/controls'].exports.move = './Move2.jot'
  assert.notDeepEqual(graph(members, changed), current)
})

test('Missing, conflicting and cyclic member edges fail', () => {
  assert.throws(() => graph(members.slice(0, 2), manifests), /package-member-missing/)
  const duplicate = structuredClone(manifests)
  duplicate['packages/scoring'].package.name = '@workshop/controls'
  assert.throws(() => graph(members, duplicate), /package-source-conflict/)
  const cyclic = structuredClone(manifests)
  cyclic['packages/scoring'].dependencies = { controls: { workspace: '@workshop/controls' } }
  assert.throws(() => graph(members, cyclic), /package-cycle .*packages\/controls -> packages\/scoring -> packages\/controls/)
})

const targets = read('targets.json')
for (const sample of targets.cases) {
  test(sample.case, () => {
    assert.deepEqual(plan(targets.ports, sample), sample.expect)
    const reversed = structuredClone(targets.ports)
    for (const port of Object.values(reversed)) port.providers.reverse()
    assert.deepEqual(plan(reversed, sample), sample.expect)
  })
}

const versions = read('versions.json')
for (const [req, version, expected] of versions.requirements) {
  test(req + ' against ' + version, () => assert.equal(accepts(req, version), expected))
}
for (const sample of versions.scenarios) {
  test([sample.operation, sample.additionalRequirement?.dates].filter(Boolean).join(' with dates '), () => {
    const other = structuredClone(versions)
    for (const [name, entries] of Object.entries(other.catalog)) {
      other.catalog[name] = Object.fromEntries(Object.entries(entries).reverse())
    }
    assert.deepEqual(calendarPlan(versions, sample), sample.expect)
    assert.deepEqual(calendarPlan(other, sample), sample.expect)
  })
}
