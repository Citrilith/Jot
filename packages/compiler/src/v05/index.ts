/**
 * JOTL v0.5 front-end: parse → validate → IR (spec/IR.md).
 *
 * Platform-neutral: no file system access. The CLI finds `jotl.config.jot`
 * and passes its contents as `projectConfig` (D15).
 */
import { readBreakpoints } from './config'
import { type Diagnostic, DiagnosticBag, sortDiagnostics } from './diagnostics'
import { type IRDocument, buildIR } from './ir'
import { parseFile } from './parser'
import { SourceText } from './source'
import { compileTemplate } from './template'
import { DEFAULT_BREAKPOINTS } from './vocab'

export interface CompileIROptions {
  /** Contents of the project's `jotl.config.jot`, if any. */
  projectConfig?: string
  /** Path shown in diagnostics that come from the project config. */
  projectConfigPath?: string
  /**
   * Data to render the document with (D37): references, `{…}` expressions and
   * `~ for` / `~ if` are resolved, and the IR holds only values. Without it,
   * references stay unresolved (D22) and control flow is an error.
   */
  data?: unknown
}

export interface CompileIRResult {
  /** `null` when any error was reported. */
  ir: IRDocument | null
  diagnostics: Diagnostic[]
}

export function compileToIR(source: string, options: CompileIROptions = {}): CompileIRResult {
  if (options.data !== undefined) {
    const { data, ...rest } = options
    return compileTemplate(source, rest).render(data)
  }
  const all: Diagnostic[] = []
  let breakpoints: Record<string, number> = { ...DEFAULT_BREAKPOINTS }

  if (options.projectConfig !== undefined) {
    const bag = new DiagnosticBag(options.projectConfigPath ?? 'jotl.config.jot')
    const cfgFile = parseFile(new SourceText(options.projectConfig), bag, { configOnly: true })
    const bps = cfgFile.config ? readBreakpoints(cfgFile.config, bag) : undefined
    if (bps) breakpoints = bps
    all.push(...bag.items)
  }

  const diags = new DiagnosticBag()
  const file = parseFile(new SourceText(source), diags)
  if (file.config) {
    const bps = readBreakpoints(file.config, diags)
    if (bps) breakpoints = bps
  }
  const ir = buildIR(file, diags, breakpoints)
  all.push(...diags.items)

  const hasErrors = all.some((d) => d.severity === 'error')
  return { ir: hasErrors ? null : ir, diagnostics: sortDiagnostics(all) }
}

export type { Diagnostic, Severity, Span } from './diagnostics'
export { formatDiagnostic } from './diagnostics'
export type { IRAction, IRBreakpointValue, IRDocument, IRExpr, IRNode, IRRef, IRSpan, IRValue } from './ir'
export { IR_VERSION } from './ir'
export { type DartOptions, dartString, irToDart } from './dart'
export {
  ALL_EVENTS,
  ARIA_ATTRS,
  type AttrSpec,
  BARE_TAG,
  BUILTIN_ACTIONS,
  type BuiltinAction,
  closest,
  DEFAULT_BREAKPOINTS,
  FIELD_TYPES,
  GLOBAL_ATTRS,
  POSITIONS,
  SPACE_TOKENS,
  TAGS,
  type TagSpec,
} from './vocab'
export { type JotlTemplate, type RenderResult, type TemplateOptions, compileTemplate } from './template'
export { type Expr, evaluate, parseExpr, truthy } from './expr'
