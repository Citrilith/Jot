import type { ConfigNode } from './ast'
import type { DiagnosticBag } from './diagnostics'
import { parseSize } from './layout'

const NAME = /^[A-Za-z_][\w-]*$/

/**
 * Reads the `breakpoints` section of a config (RULEBOOK §16, D15).
 * Returns undefined when the config has no `breakpoints` section.
 */
export function readBreakpoints(cfg: ConfigNode, diags: DiagnosticBag): Record<string, number> | undefined {
  let result: Record<string, number> | undefined
  for (const section of cfg.sections) {
    if (section.name !== 'breakpoints') {
      diags.error('invalid-config', `Unknown config section \`${section.name}\`.`, section.span, 'JOTL v0.5 config has one section: `breakpoints`.')
      continue
    }
    if (result) {
      diags.error('invalid-config', '`breakpoints` is declared twice.', section.span)
      continue
    }
    result = {}
    for (const e of section.entries) {
      if (!NAME.test(e.key)) {
        diags.error('invalid-config', `\`${e.key}\` is not a breakpoint name.`, e.span)
        continue
      }
      if (e.key in result) {
        diags.error('invalid-config', `Breakpoint \`${e.key}\` is declared twice.`, e.span)
        continue
      }
      const px = /px$/.test(e.value) ? parseSize(e.value) : null
      if (px === null) {
        diags.error('invalid-config', `\`${e.value || '(empty)'}\` is not a pixel width.`, e.valueSpan, `Breakpoints are pixel widths, e.g. \`${e.key}: 768px\`.`)
        continue
      }
      result[e.key] = px
    }
  }
  return result
}
