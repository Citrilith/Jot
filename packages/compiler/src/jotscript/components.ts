import { type JotFile, type DeclarationBlock } from '../v05/ast'
import { DiagnosticBag, type Span } from '../v05/diagnostics'
import { parseFile } from '../v05/parser'
import { SourceText } from '../v05/source'
import { Styles, type Parts, publicParts } from '../v06/styles'
import { ScriptModel } from './model'
import { type ModuleOptions, type ModuleSource, ScriptLinker } from './modules'
import { type Parameter, type ScriptUnit, type ViewImport, ScriptError, parseProps, parseUnit } from './syntax'
import { type Type, type Imports, type Term, Types, problem, boundary, copy } from './types'

export type Fields = Map<string, Type>
type Location = { file: string; span: Span }
export interface ComponentShape {
  props: Fields
  events: Map<string, Fields>
  sites: Map<string, Location>
  parameters: Map<string, Map<string, Span>>
}
export interface Component extends ComponentShape {
  filename: string
  checked?: boolean
  file: JotFile
  src: SourceText
  parts: Set<string>
  imports: Imports
  items: ScriptUnit['items']
  children: Map<string, Component>
  at: Span
}
export interface RenderContext {
  diagnosticFile?: string
  skeletons?: boolean
  styles: Styles
  src: SourceText
  parts?: Parts
  views: Map<string, Component>
  sequence: { locals: ScriptModel[]; next: number; mounts: number; resources?: boolean; asyncEvents: Set<string> }
  breakpoints: Record<string, number>
  events?: Map<string, Handler>
  transfers?: import('./transfers').Transfers
  filename?: string
}
export interface Handler {
  parameters: Fields
  emit: (args: Term[]) => string | undefined
}

export function readUnit(file: JotFile, src: SourceText): ScriptUnit {
  const script = file.script
  if (!script) return parseUnit('')
  if (!script.body) throw new ScriptError(script.span, 'An inline script needs a body.', 'invalid-script')
  if (script.attrs.length > 1 || script.attrs.some(a => a.breakpoint || a.key !== 'type' ||
      (a.value.type !== 'ident' && a.value.type !== 'string') || !['jot', 'jotscript'].includes(a.value.value))) {
    throw new ScriptError(script.span, 'This local target expects `>> script [type=jot]:`.', 'invalid-script')
  }
  return parseUnit(script.body.source, src, script.body.offset)
}

function sharedProps(block: DeclarationBlock, linker: ScriptLinker, from: string, sites: Map<string, Location>): Fields {
  const attrs = new Map(block.attrs.map(a => [a.key, a.value]))
  const path = attrs.get('from')
  const type = attrs.get('type')
  if (block.attrs.length !== 2 || block.attrs.some(a => a.breakpoint) || path?.type !== 'string' ||
      type?.type !== 'string' && type?.type !== 'ident') {
    throw new ScriptError(block.span, 'Use an inline props block or specify from and type.', 'component-props')
  }
  const unit = parseUnit('')
  unit.imports.push({ specifier: path.value, at: block.span, names: [{ name: type.value, at: block.span }] })
  const symbol = linker.imports(unit, from).get(type.value)
  if (symbol?.kind !== 'record') problem(block.span, 'A shared props declaration requires an exported record.')
  if (symbol.declaration.kind === 'record') {
    for (const field of symbol.declaration.fields) sites.set(field.name, { file: symbol.file, span: field.at })
  }
  return new Map(symbol.type.fields)
}

function fields(items: Parameter[], types: Types): Fields {
  const result: Fields = new Map()
  for (const param of items) {
    if (result.has(param.name)) problem(param.at, `Duplicate input \`${param.name}\`.`)
    const t = types.resolve(param.type)
    if (t === 'Unit' || typeof t === 'object' && t.kind === 'result') problem(param.at, 'Handle errors before passing this value to a component.')
    result.set(param.name, t)
  }
  return result
}

/** A child gets lexical props, its own imports and explicitly declared outputs. A fresh model
 * is used for each mounting site, so parent cells and loop names cannot leak into a child. */
export function componentModel(component: Component, values: Map<string, string>, id = 0): ScriptModel {
  const local = component.items.length ? { id, props:component.props, at:component.at } : undefined
  let model: ScriptModel
  try {
    model = new ScriptModel(component.items, component.imports, { local })
  } catch (error) {
    if (error instanceof ScriptError) error.file ??= component.filename
    throw error
  }
  if (!local) for (const [name, type] of component.props) {
    model.cells.set(name, { type, writable: false, at: component.at, code: copy(type, values.get(name)!) })
    model.declarations.props.set(name, { type: boundary(type), span: component.at })
  }
  for (const [name, params] of component.events) {
    model.declarations.actions.set(name, [...params.values()].map(boundary))
  }
  return model
}

export class ComponentGraph {
  readonly loaded = new Map<string, Component>()
  private active = new Set<string>()
  private total = 0

  constructor(private options: ModuleOptions, private scripts: ScriptLinker) {}

  children(unit: ScriptUnit, imports: Imports, from = this.options.filename): Map<string, Component> {
    const result = new Map<string, Component>()
    for (const ref of unit.views) {
      if (result.has(ref.name) || imports.has(ref.name) || unit.items.some(x => x.name === ref.name)) {
        throw new ScriptError(ref.at, `Duplicate import \`${ref.name}\`.`, 'duplicate-import')
      }
      result.set(ref.name, this.load(ref, from))
    }
    return result
  }

  private load(ref: ViewImport, from?: string): Component {
    const { at, specifier } = ref
    if (!/^\.{1,2}\/.+\.jot$/.test(specifier) || /[\\\x00-\x1f?#]/.test(specifier)) {
      throw new ScriptError(at, 'A component import needs a relative .jot path.', 'invalid-import')
    }
    const source = this.options.readView?.(specifier, from)
    if (!source) throw new ScriptError(at, `Cannot resolve ${JSON.stringify(specifier)} in this project.`, 'missing-component')
    const name = source.file
    if (this.active.has(name) || name === this.options.filename) {
      throw new ScriptError(at, `Component import cycle through ${JSON.stringify(specifier)}.`, 'import-cycle')
    }
    const cached = this.loaded.get(name)
    if (cached) return cached
    this.total += source.source.length
    if (this.active.size >= 32 || this.loaded.size + this.active.size >= 128 || this.total > 8 * 1024 * 1024) {
      throw new ScriptError(at, 'This component graph exceeds the local compiler limits.', 'module-limit')
    }
    this.active.add(name)
    try {
      const component = this.parse(source)
      this.loaded.set(name, component)
      this.scripts.dependencies.push(source)
      return component
    } catch (error) {
      if (error instanceof ScriptError) error.file ??= name
      throw error
    } finally { this.active.delete(name) }
  }

  /** A root can own state alongside its read-only inputs. The type checker and
   * editor must use the same record identities for the script and its props. */
  screen(file: JotFile, src: SourceText, unit: ScriptUnit, imports: Imports, filename: string) {
    const types = new Types(unit.items, imports)
    const shape = file.props || unit.events.length ? this.shape(file, src, unit, imports, filename, types) : undefined
    const inputs = file.props && shape && { at: file.props.span, fields: shape.props }
    return { shape, model: new ScriptModel(unit.items, imports, { types, inputs }) }
  }

  /** Resolve a typed interface without requiring a complete document in the editor. */
  shape(file: JotFile, src: SourceText, unit: ScriptUnit, imports: Imports, filename: string,
        types = new Types([], imports)): ComponentShape {
    const sites = new Map<string, Location>()
    const parameters = new Map<string, Map<string, Span>>()
    const block = file.props
    if (block?.body && block.attrs.length) problem(block.span, 'Choose inline or shared props.')
    let props: Fields = new Map()
    if (block?.body) {
      const inline = parseProps(block.body.source, src, block.body.offset)
      props = fields(inline, types)
      for (const input of inline) sites.set(input.name, { file: filename, span: input.at })
    } else if (block) props = sharedProps(block, this.scripts, filename, sites)
    for (const name of props.keys()) {
      if (imports.has(name) || name === 'key' || unit.items.some(d => d.name === name) || unit.views.some(v => v.name === name)) {
        problem(block!.span, `The input name \`${name}\` is already in use.`)
      }
    }
    const events = new Map<string, Fields>()
    for (const event of unit.events) {
      if (events.has(event.name) || imports.has(event.name) || props.has(event.name) || unit.items.some(d => d.name === event.name)) problem(event.at, `Duplicate component member \`${event.name}\`.`)
      events.set(event.name, fields(event.params, types))
      sites.set(event.name, { file: filename, span: event.at })
      parameters.set(event.name, new Map(event.params.map(p => [p.name, p.at])))
    }
    return { props, events, sites, parameters }
  }

  parse(source: ModuleSource): Component {
    const filename = source.file
    const src = new SourceText(source.source, '0.6')
    const bag = new DiagnosticBag()
    const file = parseFile(src, bag)
    const issue = bag.items.find(d => d.severity === 'error')
    if (issue) throw new ScriptError(issue, issue.message, issue.code, issue.hint)
    const at = file.document?.span ?? src.span(0)
    const unit = readUnit(file, src)
    const conflict = file.actions ?? file.config ?? file.meta[0]
    if (conflict) throw new ScriptError(conflict.span, 'Keep configuration and host declarations on the screen in this component preview.', 'component-directive')
    const unsupported = unit.items.find(d => d.kind === 'record' || d.kind === 'store' || d.kind === 'resource' ||
      (d.kind === 'action' || d.kind === 'fn') && d.async)
    if (unsupported) throw new ScriptError(unsupported.at, 'Use state, let, derive, fn or a synchronous action here. Import shared types and keep resources and writes on the screen.', 'component-scope')
    const imports = this.scripts.imports(unit, filename)
    if (unit.items.length && [...imports.values()].some(symbol => symbol.kind === 'store')) {
      throw new ScriptError(unit.items[0]!.at, 'Pass store values as props and send events to their owner from stateful components.', 'component-scope')
    }
    const shape = this.shape(file, src, unit, imports, filename)
    const children = this.children(unit, imports, filename)
    for (const ref of unit.views) {
      if (shape.props.has(ref.name) || shape.events.has(ref.name)) problem(ref.at, 'An imported view needs its own name.')
    }
    const roots = file.document?.children.filter(n => n.kind !== 'blank') ?? []
    if (roots.length !== 1 || roots[0]?.kind !== 'element') {
      throw new ScriptError(at, 'A component in this preview needs one root element.', 'component-root')
    }
    if (roots[0].attrs.some(a => a.key === 'key')) problem(roots[0].span, 'Set the key on the component instance in its parent.')
    return { file, src, filename, imports, items:unit.items, ...shape, children, parts: publicParts(file, children), at }
  }
}
