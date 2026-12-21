/** Stage the portable Jot CLI from a built checkout. No app or platform
 * binary is included. The optional vendor directory is locked by Cargo. */
import { execFileSync } from 'node:child_process'
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const root = fileURLToPath(new URL('../../', import.meta.url))
const { positionals, values } = parseArgs({ allowPositionals: true, options: { vendor: { type: 'boolean' } } })
if (positionals.length !== 1 || !positionals[0]) throw new Error('Provide a new directory for the portable kit.')
const dir = resolve(positionals[0])
const kit = join(dir, 'jotkit')
if (existsSync(dir)) throw new Error('Choose a new kit directory.')
mkdirSync(dir, { recursive: true })
function copy(source, target) {
  const to = join(dir, target)
  mkdirSync(dirname(to), { recursive: true })
  copyFileSync(join(root, source), to)
}
copy('packages/compiler/dist/jotl.mjs', 'jot.mjs')
cpSync(join(root, 'packages/compiler/dist/jotkit'), kit, { recursive: true, errorOnExist: true, force: false })
copy('LICENSE', 'LICENSE')
copy('node_modules/chokidar/LICENSE', 'notices/chokidar.txt')
copy('node_modules/readdirp/LICENSE', 'notices/readdirp.txt')
copy('jotkit/tools/START.md', 'README.md')
copy('jotkit/tools/START.md', 'jotkit/tools/START.md')
copy('spec/JOTSCRIPT.md', 'spec/JOTSCRIPT.md')
copy('spec/CONTROLS.md', 'spec/CONTROLS.md')
copy('spec/JOTSTYLE.md', 'spec/JOTSTYLE.md')
copy('spec/EDITION-0.6.md', 'spec/EDITION-0.6.md')
copy('jotkit/README.md', 'jotkit/README.md')
copy('jotkit/tests/abi.c', 'jotkit/tests/abi.c')
for (const name of [
  'tests/language.mjs', 'tests/language/core.jot', 'tests/language/jotkit.json',
  'tests/appleTable.swift', 'tests/appleObservations.swift', 'tests/appleComposition.swift', 'tests/appleLoads.swift', 'tests/appleWrites.swift',
  'tests/apple-group.mjs', 'tests/appleGroup.swift', 'tests/appleGroupWindow.swift',
  'tests/account-ios/Host.swift', 'tests/account-ios/GroupTests.swift', 'tests/account-ios/project.yml',
  'runtime/tests/loads.rs', 'runtime/tests/mutations.rs', 'runtime/RESOURCES.md', 'runtime/tests/resource.rs', 'runtime/tests/optimistic.rs', 'runtime/tests/session.rs',
  'runtime/tests/outbox.rs', 'runtime/OBSERVATIONS.md',
  'runtime/tests/fixtures/profile-trace.json', 'tests/resources.mjs', 'runtime/tests/group.rs',
  'tests/group.mjs', 'tests/resources/build-group.mjs', 'tests/resources/group-check.mjs',
  'tests/resources/observed-group.rs', 'tests/resources/group.rs', 'tests/resources/home.jot', 'tests/resources/settings.jot',
  'tests/resources/lab.mjs', 'tests/resources/lab-host.mjs', 'tests/resources/lab.html',
  'tests/resources/lab-feed.html', 'tests/resources/lab-feed.mjs', 'tests/resources/lab-edit.html', 'tests/resources/lab-edit.mjs',
  'tests/resources/api.json', 'tests/resources/edit.jot', 'tests/resources/feed.jot', 'tests/resources/feed.jots', 'tests/resources/conditions.jot', 'tests/resources/collections.jot',
  'tests/resources/board.jot', 'tests/resources/board.jots',
  'tests/resources/owner.jot', 'tests/resources/owner.jots',
  'tests/resources/account.jot', 'tests/resources/account.jots', 'tests/resources/jotkit.json', 'tests/resources/trace.rs',
]) copy('jotkit/' + name, 'jotkit/' + name)
cpSync(join(root, 'conformance/v06'), join(dir, 'conformance/v06'), { recursive: true })
if (values.vendor) {
  const vendor = join(kit, 'vendor')
  execFileSync('cargo', ['vendor', '--locked', '--versioned-dirs', '--manifest-path', join(kit, 'Cargo.toml'), vendor],
    { cwd: dir, stdio: ['ignore', 'ignore', 'inherit'] })
  writeFileSync(join(kit, '.offline-kit'), 'Cargo dependencies match jotkit/Cargo.lock\n', { flag: 'wx' })
}
const lock = readFileSync(join(kit, 'Cargo.lock'), 'utf8')
const expected = readFileSync(join(root, 'jotkit/Cargo.lock'), 'utf8')
if (lock !== expected) throw new Error('Rebuild the compiler to refresh Cargo.lock.')
console.log('Created a portable Jot 0.6 kit in ' + dir)
