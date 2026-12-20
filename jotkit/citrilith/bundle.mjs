/** Shared assets for release builds. Everything is inlined for offline use. */
import { readFileSync } from 'node:fs'
const bytes = name => readFileSync(new URL(name, import.meta.url))
const text = name => bytes(name).toString('utf8')
export const logo = (where = 'light', size = '') =>
  'data:image/svg+xml;base64,' + bytes(where + '/Jot' + size + '.svg').toString('base64')
export const tokens = text('tokens.css')
export const inter = text('inter-license.txt')
export const font = '@font-face{font-family:Inter;src:url("data:font/woff2;base64,' +
  bytes('inter.woff2').toString('base64') + '") format("woff2");font-weight:400 800;font-display:swap}'
export const foundation = '/*\n' + inter + '\n*/\n' + font + '\n' + tokens
export const host = foundation + '\n' + text('../host/theme.css')
export const badge = ':root{--jot-logo:url("' + logo() + '")}\n:root[data-theme=dark]{--jot-logo:url("' + logo('dark') + '")}'
