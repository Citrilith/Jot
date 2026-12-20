/** Opt-in Jot 0.6 source edition. Path resolution belongs to the host. */
import { readBreakpoints } from '../v05/config'
import { type Diagnostic, type Span, DiagnosticBag, sortDiagnostics } from '../v05/diagnostics'
import { buildDocument, literalValue, type IRAction } from '../v05/ir'
import { parseFile } from '../v05/parser'
import { SourceText } from '../v05/source'
import { Expander, dedupe } from '../v05/template'
import { DEFAULT_BREAKPOINTS } from '../v05/vocab'
import { type StyleOptions, Styles } from './styles'
import { type Profile, check } from './check'
import { type InterfaceOptions, declarations, signatures } from './declarations'
import { checkForms, FormExpansion } from './forms'
import { type Origins, checkIdentity, identify } from './identity'
import { type IRDocument, type IRVersion, IR_VERSION, target } from './targets'
import { mismatch, snapshot } from './types'
import { choices, prepare, validate } from './validate'
import { ARIA_ATTRS, BUILTIN_ACTIONS, GLOBAL_ATTRS, TAGS, LOCAL_CONTROLS } from './vocab'

export const EDITION = '0.6'

export interface TargetOptions {
  /** Source and wire versions are independent. */
  targetIR?: IRVersion
}
export interface TemplateOptions extends InterfaceOptions, TargetOptions, StyleOptions {
  projectConfig?: string
  projectConfigPath?: string
  strict?: boolean
  profile?: Profile
}
export interface CompileIROptions extends TemplateOptions { data?: unknown }
export interface CompileIRResult { ir: IRDocument | null; diagnostics: Diagnostic[] }
export interface RenderOptions extends TargetOptions {
  /** Developer tooling only. Entries never appear in serialized documents. */
  eventLocations?: WeakMap<IRAction, Span>
}
export interface JotTemplate {
  readonly diagnostics: Diagnostic[]
  readonly ok: boolean
  readonly actions: Readonly<Record<string, readonly string[]>>
  render(data: unknown, options?: RenderOptions): CompileIRResult
}

type SheetOptions = Pick<TemplateOptions, 'filename' | 'projectConfig' | 'projectConfigPath' | 'style'>

function projectBreakpoints(options: SheetOptions, base: DiagnosticBag) {
  let breakpoints: Record<string, number> = { ...DEFAULT_BREAKPOINTS }
  if (options.projectConfig !== undefined) {
    const bag = new DiagnosticBag(options.projectConfigPath ?? 'jotl.config.jot')
    const config = parseFile(new SourceText(options.projectConfig, EDITION), bag, { configOnly: true }).config
    if (config) breakpoints = readBreakpoints(config, bag) ?? breakpoints
    base.items.push(...bag.items)
  }
  return breakpoints
}

/** Check standalone Joss rules with the same spans, breakpoints and token policy as an import. */
export function checkStyle(source: string, options: SheetOptions = {}): Diagnostic[] {
  const bag = new DiagnosticBag(options.filename)
  const breakpoints = projectBreakpoints(options, bag)
  new Styles(options, breakpoints).parseSheet(source, bag)
  return dedupe(sortDiagnostics(bag.items))
}

export function compileTemplate(source: string, options: TemplateOptions = {}): JotTemplate {
  const src = new SourceText(source, EDITION)
  const base = new DiagnosticBag()
  const profile = options.profile ?? 'template'
  const preferred = options.targetIR ?? IR_VERSION
  let breakpoints = projectBreakpoints(options, base)
  let file = parseFile(src, base)
  const fallback = file.document?.span ?? src.span(0)
  if (file.config) breakpoints = readBreakpoints(file.config, base) ?? breakpoints
  file = new Styles(options, breakpoints).apply(file, src, base)
  if (file.script) base.error('unsupported-script', 'A script requires a local JotKit build.', file.script.span)
  const decls = declarations(file, src, options, base)
  check(file, decls, base, options.strict === true, profile)
  checkForms(file, base)

  function build(bag: DiagnosticBag, mode: 'template' | 'rendered', data: unknown, version: IRVersion,
                 locations?: RenderOptions['eventLocations']) {
    const symbolic = mode === 'template'
    const passive = profile === 'document'
    const origins: Origins = new WeakMap()
    const forms = new FormExpansion()
    const expanded = new Expander(bag, symbolic || passive ? 'static' : 'render', data, {
      edition: EDITION,
      row: (loop, item, row) => identify(loop, item, row, bag),
      enter: el => forms.enter(el),
      empty: (nodes, read) => forms.empty(nodes, read),
      prepare(el) {
        prepare(el, bag)
        forms.leave(el)
      },
    }).file(file)
    if (!symbolic && bag.hasErrors()) return null
    const body = buildDocument(expanded, bag, breakpoints, passive ? 'plain' : mode, {
      tags: TAGS, globals: GLOBAL_ATTRS, aria: ARIA_ATTRS, builtins: BUILTIN_ACTIONS,
      options: (value, span) => choices(value, span, bag),
      checkAction(action, span) {
        if (symbolic || passive) return
        const params = decls.actions.get(action.name)
        params?.forEach((type, i) => {
          const arg = action.args[i]
          if (!arg) return
          const error = mismatch(type, literalValue(arg), `@${action.name} argument ${i + 1}`)
          if (error) bag.error('type-mismatch', error, span)
        })
      },
      checkNode(el, node) {
        if (LOCAL_CONTROLS.includes(node.tag) || node.on?.drop || node.attrs?.drag !== undefined || node.attrs?.tooltip !== undefined) {
          bag.error('profile-mismatch', 'This interaction needs a local JotKit build.', el.tagSpan)
        }
        origins.set(node, el)
        if (locations && node.on) {
          for (const [event, action] of Object.entries(node.on)) {
            const attr = el.attrs.find(a => a.key === 'on.' + event)
            if (attr) locations.set(action, attr.valueSpan)
          }
        }
        if (!symbolic) forms.finish(el, node, origins, bag)
        validate(el, node, symbolic || passive, bag)
      },
    })
    if (symbolic || bag.hasErrors()) return null
    checkIdentity(body.children, origins, fallback, bag)
    return target(body, version, origins, fallback, bag)
  }

  build(base, 'template', undefined, preferred)
  const diagnostics = dedupe(sortDiagnostics(base.items))
  const ok = !base.hasErrors()
  return {
    ok, diagnostics, actions: signatures(decls),
    render(input, renderOptions = {}) {
      if (!ok) return { ir: null, diagnostics }
      const bag = new DiagnosticBag()
      let data: unknown
      if (profile === 'document') {
        const ir = build(bag, 'rendered', undefined, renderOptions.targetIR ?? preferred, renderOptions.eventLocations)
        return { ir, diagnostics: dedupe(sortDiagnostics([...diagnostics, ...bag.items])) }
      }
      try {
        data = snapshot(input)
      } catch (error) {
        bag.error('invalid-data', error instanceof Error ? error.message : 'Cannot read input data.', fallback)
      }
      if (!bag.hasErrors()) {
        for (const [key, { type, span }] of decls.props) {
          if (data === null || typeof data !== 'object' || !Object.hasOwn(data, key)) {
            bag.error('missing-input', `Required input \`&${key}\` is missing.`, span)
            continue
          }
          const problem = mismatch(type, (data as Record<string, unknown>)[key], '&' + key)
          if (problem) bag.error('type-mismatch', problem, span)
        }
      }
      const ir = bag.hasErrors() ? null : build(bag, 'rendered', data, renderOptions.targetIR ?? preferred, renderOptions.eventLocations)
      return { ir, diagnostics: dedupe(sortDiagnostics([...diagnostics, ...bag.items])) }
    },
  }
}

export function compileToIR(source: string, options: CompileIROptions = {}): CompileIRResult {
  const { data, ...rest } = options
  const profile = options.profile ?? (data === undefined ? 'document' : 'template')
  return compileTemplate(source, { ...rest, profile }).render(data === undefined ? {} : data)
}

export { IR_VERSION, type IRDocument, type IRVersion } from './targets'
export { COLORS, PRESENTATION, type StyleSettings } from './presentation'
export { PIECES } from './styles'
export type { Profile } from './check'
export { parseExpr, evaluate, graphemeLength, type Expr, type Scope } from './expressions'
export { ARIA_ATTRS, BUILTIN_ACTIONS, GLOBAL_ATTRS, TAGS, THEMES } from './vocab'
export { formatDiagnostic, type Diagnostic, type Severity, type Span } from '../v05/diagnostics'
export type { IRAction, IRNode, IRSpan, IRValue } from '../v05/ir'
