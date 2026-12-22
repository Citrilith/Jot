/** JotScript ahead-of-time compiler for trusted local source. No module or file IO. */
import { type Diagnostic, DiagnosticBag, sortDiagnostics } from '../v05/diagnostics'
import { parseFile } from '../v05/parser'
import { readBreakpoints } from '../v05/config'
import { SourceText } from '../v05/source'
import { DEFAULT_BREAKPOINTS } from '../v05/vocab'
import { dedupe } from '../v05/template'
import { signatures } from '../v06/declarations'
import { Styles, type StyleOptions } from '../v06/styles'
import { type Declaration, ScriptError } from './syntax'
import { type Component, type Handler, ComponentGraph, componentModel, readUnit } from './components'
import { type ModuleOptions, type ModuleSource, ScriptLinker, moduleDiagnostic } from './modules'
export { type ModuleOptions, type ModuleSource, checkModule } from './modules'
import { View } from './view'
import type { ScriptModel } from './model'
import { Transfers } from './transfers'
import { snapshotLayout, type SnapshotLayout } from './snapshot'

export interface LocalOptions extends ModuleOptions {
  /** Check a screen or component on its own, without requiring a runnable entry point. */
  checkOnly?: boolean
  /** Emit a standalone bridge unless the build host provides a crate-level bridge. */
  bridge?: boolean
  /** A bundled local host with no external inputs, account provider or service adapter. */
  standalone?: boolean
  /** Single observed session resource for a configured native JotWire group. */
  wireResource?: string
  /** Record source positions only in the native frame used for hydration diagnostics. */
  hydrationLocations?: boolean
  /** Opt-in local preview. Explicit loading arms always take precedence. */
  skeletons?: boolean
  /** Stable identifier for this application and its persisted model schema. */
  schema?: string | ((dependencies: readonly ModuleSource[], rootLayout?: SnapshotLayout) => string)
  projectConfig?: string
  projectConfigPath?: string
}
export interface LocalResult {
  rust: string | null
  diagnostics: Diagnostic[]
  actions: Record<string, string[]>
  features: string[]
  dependencies: string[]
}

export function compileLocal(source: string, options: LocalOptions = {}): LocalResult {
  return compile(source, options)
}

/** @internal Keep checked models out of the serialized compilation result. */
export function checkForReview(source: string, options: LocalOptions,
                              checked: (root: ScriptModel, linker: ScriptLinker) => void): LocalResult {
  return compile(source, { ...options, checkOnly: true }, undefined, checked)
}

/** An internal, single-file preview format. It is never accepted as a published document IR. */
export interface PreviewProgram {
  format: 1
  declarations: Declaration[]
  stateTypes: SnapshotLayout
  document: unknown
}

export function compileExample(source: string, options: StyleOptions = {}): { program: PreviewProgram | null; diagnostics: Diagnostic[] } {
  if (source.length > 32768) {
    return { program: null, diagnostics: [{ line: 1, column: 1, endLine: 1, endColumn: 1,
      severity: 'error', code: 'preview-size', message: 'Keep a browser example under 32,768 characters.' }] }
  }
  let program: PreviewProgram | null = null
  const result = compile(source, options, (declarations, document, stateTypes) => {
    program = { format: 1, declarations, document, stateTypes }
  })
  return { program: result.rust ? program : null, diagnostics: result.diagnostics }
}

function compile(source: string, options: LocalOptions,
                 capture?: (items: Declaration[], document: unknown, stateTypes: SnapshotLayout) => void,
                 checked?: (root: ScriptModel, linker: ScriptLinker) => void): LocalResult {
  const src = new SourceText(source, '0.6')
  const bag = new DiagnosticBag()
  const file = parseFile(src, bag)
  const at = file.document?.span ?? src.span(0)
  let breakpoints = { ...DEFAULT_BREAKPOINTS }
  if (options.projectConfig !== undefined) {
    const cfgBag = new DiagnosticBag(options.projectConfigPath ?? 'jotl.config.jot')
    const cfg = parseFile(new SourceText(options.projectConfig, '0.6'), cfgBag, { configOnly: true })
    if (cfg.config) breakpoints = readBreakpoints(cfg.config, cfgBag) ?? breakpoints
    bag.items.push(...cfgBag.items)
  }
  if (file.config) breakpoints = readBreakpoints(file.config, bag) ?? breakpoints
  if (file.actions) {
    bag.error('local-interface', 'Local screens discover actions from their script.', file.actions.span)
  }
  if (file.props && capture) {
    bag.error('local-interface', 'Root props need a compiled screen and a host to supply the values.', file.props.span)
  }
  if (file.props && options.standalone) {
    bag.error('local-interface', 'Root props need a host to supply their values. Build with --target rust and provide a host, or use local state.', file.props.span)
  }
  const linker = new ScriptLinker(options)
  const styles = new Styles(options, breakpoints)
  let rust: string | null = null
  const features = new Set<string>()
  let actions: Record<string, string[]> = {}
  if (!bag.hasErrors()) {
    try {
      const unit = readUnit(file, src)
      const store = unit.items.find(d => d.kind === 'store')
      if (store) throw new ScriptError(store.at, 'Define the store in a .jots file and import it here.', 'store-module')
      const graph = new ComponentGraph(options, linker)
      const sequence = { locals: [] as ScriptModel[], next: 0, mounts: 0, resources: false, asyncEvents: new Set<string>() }
      const verify = (component: Component, file?: string) => {
        const props = new Map([...component.props.keys()].map(k => [k, 'placeholder_' + k]))
        const model = componentModel(component, props)
        const events = new Map<string, Handler>()
        for (const [name, parameters] of component.events) events.set(name, { parameters, emit: () => undefined })
        const local = new DiagnosticBag(file)
        try {
          new View(model, local, component.at, new Set(), {
            breakpoints, sequence, views: component.children, events, styles, src: component.src, filename: component.filename,
          }).compile(component.file)
        } catch (error) {
          if (error instanceof ScriptError) error.file ??= file
          throw error
        } finally { bag.items.push(...local.items) }
      }
      if (options.checkOnly && unit.events.length) {
        verify(graph.parse({ source, file: options.filename ?? '<component>' }))
      } else {
        if (unit.events.length) throw new ScriptError(unit.events[0]!.at, 'Declare events on an imported component.', file.props ? 'local-interface' : 'component-event')
        const imports = linker.imports(unit)
        const views = graph.children(unit, imports)
        const { model } = graph.screen(file, src, unit, imports, options.filename ?? '<screen>')
        sequence.resources = [...linker.stores.values()].some(store =>
          store.declaration.members.some(member => member.kind === 'resource'))
        if (options.wireResource) {
          const reads = [...linker.stores.values()].flatMap(({declaration: store}) =>
            store.members.flatMap(member => member.kind === 'resource' ? [{store, member}] : []))
          const read = reads[0]
          if (reads.length !== 1 || !read || read.store.scope !== 'session' || read.member.args.length ||
              read.store.name + '.' + read.member.name !== options.wireResource) {
            bag.error('local-interface', 'The JotWire host requires exactly one session resource named ' +
              options.wireResource + ' with a read that takes no arguments.', at)
          }
        }
        if (options.standalone && (sequence.resources || [...linker.stores.values()].some(store => store.declaration.scope === 'session'))) {
          bag.error('local-interface', 'Session stores and service resources need a host. Build with --target rust and provide a host, or use a local store.', at)
        }
        actions = signatures(model.declarations)
        const transfers = new Transfers()
        const view = new View(model, bag, at, features, { breakpoints, views, sequence, transfers, styles, src,
            skeletons: options.skeletons,
            diagnosticFile: options.hydrationLocations ? options.filename ?? 'main.jot' : undefined })
          .compile(file, capture ? document => capture(unit.items, document, snapshotLayout(model)) : undefined)
        if (view && !bag.hasErrors()) transfers.check()
        if (view && !bag.hasErrors()) checked?.(model, linker)
        if (view && !bag.hasErrors() && !options.checkOnly) {
          // Only plain screens have all their writable state in the root snapshot.
          // The dev host can use that layout to distinguish a wording edit from
          // an incompatible model. Persistent schema policy stays with the host.
          const hasOwners = file.props || linker.stores.size || sequence.locals.length || sequence.resources
          const schema = typeof options.schema === 'function'
            ? options.schema(linker.dependencies, hasOwners ? undefined : snapshotLayout(model))
            : options.schema
          rust = model.rust(view, schema ?? 'jotkit-local-1', linker.models, linker.stores, sequence.resources, sequence.asyncEvents, sequence.locals).replace(/[ \t]+$/gm, '')
          if (options.bridge !== false) rust += 'jotkit::export_model!(Screen);\n'
        }
      }
      // Check unused imports too, beginning with parents to avoid duplicate work.
      for (const c of [...graph.loaded.values()].reverse()) if (!c.checked) verify(c, c.filename)
    } catch (error) {
      if (!(error instanceof ScriptError)) throw error
      bag.items.push(moduleDiagnostic(error))
    }
  }
  return { rust: bag.hasErrors() ? null : rust, actions, features: [...features], dependencies: [...linker.dependencies, ...styles.dependencies].map(x => x.file), diagnostics: dedupe(sortDiagnostics(bag.items)) }
}
