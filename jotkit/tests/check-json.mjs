// Exercise the real bundled Node and embedded native front ends, including
// errors that occur before a template reaches the compiler.
import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const node = join(root, 'packages/compiler/dist/jotl.mjs')
const target = resolve(process.env.CARGO_TARGET_DIR ?? join(root, 'jotkit/cli/target'))
const native = join(target, 'debug', process.platform === 'win32' ? 'jot.exe' : 'jot')

function fixture(t, settings = 'profile: template strict: true') {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'Jot check ')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  function write(name, source) {
    const path = join(dir, name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, source)
    return path
  }
  write('jotkit.jd', '>> jotkit [edition: "0.6" ' + settings + ']')
  write('main.jot', '>> props:\n  count: Int\n<<\n>> document:\n  > text: &count <\n<<')
  function check(input, code, data, level = 'error') {
    const args = ['check', input, '--json', ...data ? ['--data', data] : []]
    const run = (exe, args) => {
      const r = spawnSync(exe, args, { cwd: dir, encoding: 'utf8', timeout: 10000 })
      assert.ifError(r.error)
      assert.equal(r.status, code && level === 'error' ? 1 : 0, r.stderr || r.stdout)
      assert.equal(r.stderr, '')
      const value = JSON.parse(r.stdout)
      assert.ok(Array.isArray(value))
      return value
    }
    const actual = run(native, args)
    assert.deepEqual(actual, run(process.execPath, [node, ...args]))
    if (code) {
      assert.equal(actual[0].code, code)
      assert.equal(actual[0].severity, level)
    } else assert.deepEqual(actual, [])
    return actual[0]
  }
  return { check, write }
}

test('a declaration and a successful render both exit cleanly, missing data fails', t => {
  const { check, write } = fixture(t)
  write('ok.jd', '>> page\n  count: 1')
  write('empty.json', '{}')
  check('main.jot')
  check('main.jot', null, 'ok.jd')
  const missing = check('main.jot', 'missing-input', 'empty.json')
  assert.equal(missing.line, 2)
})

test('a bad imported JD file has the same location directly and through --data', t => {
  const { check, write } = fixture(t)
  const file = write('sub/input.jd', '>> totals\r\n  count: 007')
  write('root.jd', '>> import [t: "./sub/input.jd"]\n>>\n  count: &t.count')
  const problem = check('sub/input.jd', 'jd-leading-zero')
  assert.equal(problem.file, file)
  assert.deepEqual([problem.line, problem.column, problem.endLine, problem.endColumn], [2, 1, 2, 2])
  assert.deepEqual(check('root.jd', problem.code), problem)
  assert.deepEqual(check('main.jot', problem.code, 'root.jd'), problem)
})

test('a concrete cycle is valid JD but cannot be projected to template data', t => {
  const { check, write } = fixture(t)
  write('cycle.jd', '>>\n  # entry\n    self: &entry')
  check('cycle.jd')
  check('main.jot', 'jd-graph-cycle', 'cycle.jd')
})

test('malformed JSON and unreadable files return diagnostics without an input excerpt', t => {
  const { check, write } = fixture(t)
  const file = write('broken.json', '{"count":private-value}')
  const problem = check('main.jot', 'invalid-data', 'broken.json')
  assert.equal(problem.file, file)
  assert.doesNotMatch(problem.message, /private-value/)
  check('main.jot', 'invalid-data', 'absent.jd')
  check('absent.jot', 'read-error')
})

test('strict errors retain hints, warnings stay nonfatal and no extra text is printed', t => {
  const { check, write } = fixture(t)
  write('main.jot', '>> document:\n  > button [on.press=@save]: Save <\n<<')
  const error = check('main.jot', 'unknown-action')
  assert.ok(error.hint)
  write('jotkit.jd', '>> jotkit [edition: "0.6" profile: template]')
  const warning = check('main.jot', 'unknown-action', undefined, 'warning')
  assert.deepEqual(warning, { ...error, severity: 'warning' })
})

test('bad local actions, Joss and malformed manifests use the same diagnostic array', t => {
  const { check, write } = fixture(t, 'profile: local')
  write('main.jot', '>> document:\n  > button [on.press=@missing]: Play <\n<<')
  check('main.jot', 'unknown-action')
  write('bad.joss', '.title [color=accnt]')
  check('bad.joss', 'invalid-style-value')
  const file = write('jotkit.jd', '>> jotkit\n  edition: "0.6"\n  profile:')
  const problem = check('main.jot', 'invalid-config')
  assert.equal(problem.file, file)
  assert.equal(problem.line, 3)
  assert.deepEqual(check('jotkit.jd', 'invalid-config'), problem)
})

test('invalid project settings are attributed to the manifest, including conflicts', t => {
  const { check, write } = fixture(t)
  for (const property of ['edition: 0.6', 'edition: "0.6" strict: "false"', 'edition: "0.6" profile: missing']) {
    const file = write('jotkit.jd', '>> jotkit [' + property + ']')
    assert.equal(check('main.jot', 'invalid-config').file, file)
  }
  write('jotkit.json', '{"edition":"0.6"}')
  check('main.jot', 'invalid-config')
})
