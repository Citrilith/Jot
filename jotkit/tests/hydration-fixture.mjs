import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export function buildFixture(name, flags = []) {
  const target = process.env.CARGO_TARGET_DIR || fileURLToPath(new URL('../cli/target', import.meta.url))
  const cli = process.env.JOT_BIN || resolve(target, 'release', process.platform === 'win32' ? 'jot.exe' : 'jot')
  const source = fileURLToPath(new URL('./hydration/' + name + '.jot', import.meta.url))
  const temp = mkdtempSync(join(tmpdir(), 'jot-hydration-'))
  try {
    const out = join(temp, name)
    execFileSync(cli, ['build', source, '--target', 'wasm', '--prerender', '--offline', ...flags, '-o', out], {stdio:'pipe'})
    const result = {
      html:readFileSync(join(out,'initial.html'),'utf8'),
      head:readFileSync(join(out,'head.html'),'utf8'),
      css:readFileSync(join(out,'initial.css'),'utf8'),
      wasm:readFileSync(join(out,'screen.wasm')),
    }
    if (flags.includes('--diagnostics')) result.diagnostics=JSON.parse(readFileSync(join(out,'hydration.map.json'),'utf8'))
    if (flags.includes('--shared-host')) {
      result.host = Object.fromEntries(['dom','wasm','lazy'].map(file=>['/host/'+file+'.mjs',readFileSync(join(out,'host',file+'.mjs'))]))
    }
    return result
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}
