import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { kitRoot } from './kit'

export type AppleApp = 'mac-app' | 'ios-sim-app'

export interface AppleSettings {
  target: AppleApp
  arch: string
  title: string
  bundleID: string
  displayName: string
  release: boolean
  persist: boolean
}

export function appleSettings(target: AppleApp, path: string, title: string, appName: string | undefined,
                              arch: string, release: boolean, persist: boolean): AppleSettings {
  const displayName = appName ?? title
  if (!displayName.trim() || displayName.length > 100 || /[\x00-\x1f\ufffe\uffff]/u.test(displayName)) {
    throw new Error('Choose an --app-name with 1–100 printable characters.')
  }
  const identity = createHash('sha256').update(path).digest('hex').slice(0, 24)
  return { target, title, displayName, arch, release, persist, bundleID: 'dev.jotkit.preview.p' + identity }
}

export function appleInfo(app: AppleSettings) {
  const name = app.displayName.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  const mac = app.target === 'mac-app'
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleDevelopmentRegion</key><string>en</string>
  <key>CFBundleExecutable</key><string>JotApp</string>
  <key>CFBundleIdentifier</key><string>${app.bundleID}</string>
  <key>CFBundleName</key><string>${name}</string>
  <key>CFBundleDisplayName</key><string>${name}</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleShortVersionString</key><string>0.1</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>CFBundleSupportedPlatforms</key><array><string>${mac ? 'MacOSX' : 'iPhoneSimulator'}</string></array>
  ${mac ? `<key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSPrincipalClass</key><string>NSApplication</string>` :
    `<key>MinimumOSVersion</key><string>17.0</string>
  <key>LSRequiresIPhoneOS</key><true/>
  <key>UIDeviceFamily</key><array><integer>1</integer><integer>2</integer></array>
  <key>UILaunchScreen</key><dict/>
  <key>UIApplicationSceneManifest</key><dict>
    <key>UIApplicationSupportsMultipleScenes</key><false/>
    <key>UISceneConfigurations</key><dict/>
  </dict>`}
</dict></plist>
`
}

// The compiler owns exactly one app in each platform folder. Never recursively replace
// a folder after it was modified by a user, or follow a link from a previous build.
function fingerprint(dir: string): string {
  const hash = createHash('sha256')
  function walk(folder: string) {
    for (const name of readdirSync(folder).sort()) {
      const file = join(folder, name)
      const info = lstatSync(file)
      hash.update(JSON.stringify(name))
      if (info.isDirectory()) {
        hash.update('{')
        walk(file)
        hash.update('}')
      } else if (info.isFile() && info.nlink === 1) {
        hash.update(createHash('sha256').update(readFileSync(file)).digest())
      } else throw new Error(`Refusing to replace ${file}.`)
    }
  }
  walk(dir)
  return hash.digest('hex')
}

const stamp = '.jotkit-bundle'

function assertGenerated(folder: string, bundle: string) {
  const info = lstatSync(folder, { throwIfNoEntry: false })
  if (!info) return false
  const app = join(folder, bundle)
  const file = join(folder, stamp)
  if (!info.isDirectory() || readdirSync(folder).length !== 2 ||
      !lstatSync(app, { throwIfNoEntry: false })?.isDirectory() ||
      !lstatSync(file, { throwIfNoEntry: false })?.isFile() ||
      readFileSync(file, 'utf8') !== fingerprint(app)) {
    throw new Error(`Choose a new --out-dir. ${folder} contains existing or modified files.`)
  }
  return true
}

export function buildApple(dir: string, archive: string, app: AppleSettings) {
  const mac = app.target === 'mac-app'
  const platform = mac ? 'macosx' : 'iphonesimulator'
  const sdk = execFileSync('xcrun', ['--sdk', platform, '--show-sdk-path'], { encoding: 'utf8' }).trim()
  const dest = join(dir, app.target)
  const bundle = app.title + '.app'
  assertGenerated(dest, bundle)
  const target = app.arch + (mac ? '-apple-macosx14.0' : '-apple-ios17.0-simulator')
  const staged = mkdtempSync(join(dir, '.jotkit-apple-'))
  const next = join(staged, 'next')
  const prior = join(staged, 'prior')
  const root = join(next, bundle)
  const contents = mac ? join(root, 'Contents') : root
  const bin = mac ? join(contents, 'MacOS') : contents
  const src = join(kitRoot, 'apple')
  const sources = ['JotModel', 'JotView', 'JotField', 'JotControls', 'JotCarousel', 'JotStyle', 'JotNavigation', 'JotApp'].map(name => join(src, name + '.swift'))
  let canClean = true
  try {
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(contents, 'Info.plist'), appleInfo(app))
    execFileSync('xcrun', ['--sdk', platform, 'swiftc', '-swift-version', '6', '-parse-as-library',
      '-sdk', sdk, '-target', target, '-import-objc-header', join(dir, 'jotkit.h'),
      ...(app.release ? ['-O', '-whole-module-optimization', '-Xlinker', '-dead_strip'] : []),
      ...(app.persist ? ['-D', 'JOT_PERSIST'] : []),
      ...sources, archive, '-o', join(bin, 'JotApp')], { stdio: 'inherit' })
    execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', '--timestamp=none', root], { stdio: 'inherit' })
    execFileSync('/usr/bin/codesign', ['--verify', '--strict', root], { stdio: 'inherit' })
    writeFileSync(join(next, stamp), fingerprint(root))
    const replace = assertGenerated(dest, bundle)
    if (replace) renameSync(dest, prior)
    try {
      renameSync(next, dest)
    } catch (error) {
      if (replace) {
        canClean = false
        renameSync(prior, dest)
        canClean = true
      }
      throw error
    }
  } finally {
    if (canClean) rmSync(staged, { recursive: true, force: true })
  }
  console.log('Local app ' + join(dest, bundle))
  console.log('Bundle ID ' + app.bundleID)
}
