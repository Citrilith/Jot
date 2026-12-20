import type { Span } from '../v05/diagnostics'
import { ScriptError } from './syntax'
import { type Type, describe, problem, rustType } from './types'

type Site = { type: Type; at: Span; file?: string }

/** Match endpoints after linking the complete screen, including imported children,
 * loops with zero iterations and both arms of a condition. The host treats the
 * token as opaque. A record's declaring module is part of its identity. */
export class Transfers {
  private sources = new Map<string, Site>()
  private targets = new Map<string, Site>()

  add(source: boolean, type: Type, at: Span, file?: string) {
    if (type === 'Unit' || typeof type === 'object' && type.kind === 'result') {
      problem(at, 'Drag a value after handling its result.')
    }
    const token = rustType(type)
    const sites = source ? this.sources : this.targets
    if (!sites.has(token)) sites.set(token, { type, at, file })
    return token
  }

  check() {
    const check = (sites: Map<string, Site>, peers: Map<string, Site>, source: boolean) => {
      for (const [token, { type, at, file }] of sites) {
        if (peers.has(token)) continue
        const name = describe(type)
        const found = [...peers.values()].map(x => describe(x.type))
        const hint = found.includes(name) ? 'Import the same type declaration on both sides.'
          : found.length ? 'Available types are ' + found.join(', ') + '.'
          : 'Pair drag with on.drop on a labeled layout.'
        const error = new ScriptError(at, source ? 'No drop action accepts ' + name + '.'
          : 'No drag source supplies ' + name + '.', 'unmatched-transfer', hint)
        error.file = file
        throw error
      }
    }
    check(this.sources, this.targets, true)
    check(this.targets, this.sources, false)
  }
}
