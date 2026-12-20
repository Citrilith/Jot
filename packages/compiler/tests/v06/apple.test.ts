import { expect, it } from 'vitest'
import { appleInfo, appleSettings } from '../../src/cli/apple'

it('scopes Apple bundle identities to a screen path independently of labels and source changes', () => {
  const settings = (path: string, label?: string) => appleSettings('mac-app', path, 'main', label, 'arm64', false, true)
  const app = settings('/a/main.jot', 'Me & <You>')
  const plist = appleInfo(app)
  expect(app.bundleID).toMatch(/^dev\.jotkit\.preview\.p[a-f0-9]{24}$/)
  expect(app.bundleID).toEqual(settings('/a/main.jot', 'Other').bundleID)
  expect(app.bundleID).not.toEqual(settings('/b/main.jot').bundleID)
  expect(plist).toContain('Me &amp; &lt;You&gt;')
  expect(plist).not.toContain('/a/main.jot')
  expect(plist).toContain('LSMinimumSystemVersion')
  expect(plist).not.toContain('iPhoneSimulator')
  const sim = appleInfo({ ...app, target: 'ios-sim-app' })
  expect(sim).toContain('iPhoneSimulator')
  expect(sim).toContain('UILaunchScreen')
  expect(sim).not.toContain('MacOSX')
  for (const label of ['', '\t', 'bad\0', 'z'.repeat(101)]) {
    expect(() => settings('main.jot', label)).toThrow(/--app-name/)
  }
})
