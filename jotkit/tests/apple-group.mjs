/** Reproduce the multi-screen test from a checkout or extracted developer kit.
 * XcodeGen is only needed to create the optional Simulator UI test project.
 */
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildArchive } from './resources/build-group.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const units = ['JotModel', 'JotField', 'JotView', 'JotControls', 'JotCarousel', 'JotStyle']
  .map(name => join(root, 'apple', name + '.swift'))
const header = join(root, 'host', 'jotkit.h')

function check(folder, test, archive) {
  const triple = (process.arch === 'arm64' ? 'arm64' : 'x86_64') + '-apple-macosx14.0'
  const file = join(folder, test)
  execFileSync('xcrun', [
    'swiftc', '-target', triple, '-swift-version', '6', '-warnings-as-errors', '-parse-as-library',
    '-import-objc-header', header, ...(test === 'appleGroupWindow' ? units : [units[0]]),
    join(root, 'tests', test + '.swift'), archive, '-o', file,
  ], { stdio: 'inherit' })
  execFileSync(file, [], { stdio: 'inherit' })
}

export function checkAccount(folder, window = true) {
  const archive = buildArchive()
  check(folder, 'appleGroup', archive)
  if (window) check(folder, 'appleGroupWindow', archive)
}

function generateProject(folder) {
  const template = join(root, 'tests', 'account-ios')
  const archive = buildArchive(process.arch === 'arm64' ? 'aarch64-apple-ios-sim' : 'x86_64-apple-ios')
  for (const dir of ['App', 'Model', 'UITests']) mkdirSync(join(folder, dir))
  for (const file of [...units, header]) copyFileSync(file, join(folder, 'App', basename(file)))
  copyFileSync(archive, join(folder, 'Model', 'libjot_account_app.a'))
  copyFileSync(join(template, 'Host.swift'), join(folder, 'App', 'Host.swift'))
  copyFileSync(join(template, 'GroupTests.swift'), join(folder, 'UITests', 'GroupTests.swift'))
  copyFileSync(join(template, 'project.yml'), join(folder, 'project.yml'))
  execFileSync('xcodegen', ['generate'], { cwd: folder, stdio: 'inherit' })
  console.log(join(folder, 'GroupCheck.xcodeproj'))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.platform !== 'darwin') throw new Error('These tests require macOS with Xcode and Swift 6.')
  const simulator = process.argv[2] === '--simulator-project'
  const headless = process.argv[2] === '--headless'
  if (process.argv.length !== (simulator || headless ? 3 : 2)) {
    throw new Error('Use apple-group.mjs [--simulator-project | --headless].')
  }
  mkdirSync(join(root, 'build'), { recursive: true })
  const folder = mkdtempSync(join(root, 'build', simulator ? 'account-ios-' : 'account-mac-'))
  if (simulator) generateProject(folder)
  else {
    try {
      checkAccount(folder, !headless)
      if (headless) check(folder, 'appleObservations', buildArchive(undefined, false, {observe:true}))
    }
    finally { rmSync(folder, { recursive: true, force: true }) }
  }
}
