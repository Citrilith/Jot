// Parses the repository's .jot files with the grammar.
//
// - Every conformance case the compiler accepts (it has an `.ir.json`) and
//   every example screen must parse without ERROR or MISSING nodes.
// - Every other conformance case (they have diagnostics) must parse without
//   crashing or hanging; errors in them are expected.

import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const pkg = join(here, '..')
const root = join(pkg, '..', '..')
const cases = join(root, 'conformance', 'cases')

const walk = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith('.jot') ? [join(dir, e.name)] : []))

const all = readdirSync(cases)
  .filter((f) => f.endsWith('.jot'))
  .map((f) => join(cases, f))
const valid = [
  ...all.filter((f) => existsSync(f.replace(/\.jot$/, '.ir.json'))),
  ...walk(join(root, 'examples', 'server', 'screens')),
  ...walk(join(root, 'examples', 'storefront')),
]

function parse(files) {
  const result = spawnSync('tree-sitter', ['parse', '--quiet', ...files], { cwd: pkg, encoding: 'utf8', timeout: 60_000 })
  if (result.error) throw result.error
  if (result.signal) throw new Error(`tree-sitter parse was stopped (${result.signal})`)
  // With --quiet, only files with errors are listed.
  return result.stdout
    .split('\n')
    .filter((line) => /\((ERROR|MISSING)/.test(line))
    .map((line) => line.trim())
}

const failures = parse(valid)
if (failures.length > 0) {
  console.error(`These files should parse without errors:\n${failures.join('\n')}`)
  process.exit(1)
}
parse(all.filter((f) => !valid.includes(f)))
console.log(`parse-files: ${valid.length} files parse cleanly; ${all.length - valid.length} invalid cases parse without crashing.`)
console.log(`  (${relative(root, cases)}, examples/server/screens, examples/storefront)`)
