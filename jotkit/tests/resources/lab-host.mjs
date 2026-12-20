/** Share the offline host between the portable and native CLI packages.
 * Native --shell injects only the freshly compiled entry and its source. */
import { readFileSync } from 'node:fs'

export function serviceHost({ theme, adapter, files, wasm, editor = false, group = false, http = false }) {
  const name = editor ? 'edit' : 'feed'
  const read = file => readFileSync(new URL(file, import.meta.url), 'utf8')
  const intro = group
    ? '<h1>One profile, three screens</h1>\n    <p>Save a name in Profile. Home and Settings read the same account. Watch the request counts as all three update.</p>'
    : '<h1>What happens when a save goes wrong?</h1>\n    <p>Choose how the service responds, then save a new name. Each setting applies to one save.</p>'
  const peers = group ? [
    '<section class="peer" aria-label="Home"><div class="cap">home.jot</div><div id="home"></div></section>',
    '<section class="peer" aria-label="Settings"><div class="cap">settings.jot</div><div id="settings"></div></section>',
  ].join('\n    ') : ''
  const template = read('./lab.html')
    .replace("default-src 'none';", http ? "default-src 'none'; connect-src 'self';" : "$&")
    .replace('Offline demo · Simulated API', http ? 'Local Rust service · Test accounts' : '$&')
    .replace('<body>', http ? '<body data-http>' : '$&')
    .replace('<!-- TITLE -->', editor ? 'Profile saves' : 'Profile requests')
    .replace('  <!-- PANEL -->', () => read('./lab-' + name + '.html').trimEnd())
    .replace('<!-- INTRO -->', () => intro)
    .replace('<!-- PEERS -->', () => peers)
    .replace('  /* SERVICE */', () => read('./lab-' + name + '.mjs').trimEnd())
  const sources = files ? JSON.stringify(files).replaceAll('<', '\\u003c')
    : '{"' + name + '.jot":new TextDecoder().decode(Uint8Array.from(atob("%%JOT_SOURCE%%"),c=>c.charCodeAt(0)))}'
  const html = template
    .replace('/* THEME */', () => theme)
    .replace('/* HOST */', () => adapter.replace(/<\/script/gi, '<\\/script'))
    .replace('/* SOURCE */', () => sources)
    .replace('/* BYTES */', () => JSON.stringify(wasm ?? '%%JOT_WASM%%'))
  return files ? html : html.replace('View Jot, JotScript and the service contract', 'View ' + name + '.jot')
}
