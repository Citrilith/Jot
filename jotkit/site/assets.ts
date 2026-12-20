/** Bundle the exported SVG artwork byte-for-byte, including the optical sizes.
 * No runtime fetches or platform font installation. */
import { join } from 'node:path'
import { tokens, inter, font } from '../citrilith/bundle.mjs'

const read = (name: string) => Bun.file(join(import.meta.dir, '../citrilith', name))
async function asset(path: string, type = 'image/svg+xml') {
  return 'data:' + type + ';base64,' + Buffer.from(await read(path).arrayBuffer()).toString('base64')
}
export async function library() {
  const regular = await asset('light/Jot.svg')
  const inverse = await asset('dark/Jot.svg')
  const favicon = await asset('light/Jot-16.svg')
  const faviconDark = await asset('dark/Jot-16.svg')
  const icons: Record<string,string> = {
    'logo-light':regular, 'logo-dark':inverse,
    'file-light':await asset('light/Jot-20.svg'), 'file-dark':await asset('dark/Jot-20.svg'),
    'script-logo':await asset('light/JotScript.svg'), 'style-logo':await asset('light/JotStyle.svg'),
    'i-code':await asset('icons/code.svg'), 'i-back':await asset('icons/refresh.svg'),
    'i-pairs':await asset('icons/grid.svg'), 'i-book':await asset('icons/book.svg'),
    'i-chevron':await asset('icons/chevron.svg'),
  }
  const variables = Object.entries(icons).map(([name,url])=>`--${name}:url("${url}");`).join('')
  const foundation = `${font}\n${tokens}\n:root{${variables}}`
  const notices = inter + '\n\nTabler\n' + (await read('icons/LICENSE.txt').text())
  return {
    foundation, notices,
    links:`<link rel="icon" type="image/svg+xml" href="${favicon}"><link rel="icon" type="image/svg+xml" href="${faviconDark}" media="(prefers-color-scheme:dark)">`,
  }
}
