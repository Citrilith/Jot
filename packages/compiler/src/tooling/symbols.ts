import type { ScriptModel } from '../jotscript/model'
import { type Declaration, type ScriptUnit, type TypeRef, type Parameter, ScriptError, parseUnit } from '../jotscript/syntax'
import { type ModuleOptions, ScriptLinker } from '../jotscript/modules'
import type { JotFile } from '../v05/ast'
import { ComponentGraph, type ComponentShape } from '../jotscript/components'
import { type Store, boundary, describe } from '../jotscript/types'
import { DiagnosticBag, type Span } from '../v05/diagnostics'
import { parseFile } from '../v05/parser'
import { SourceText } from '../v05/source'
import { type InterfaceOptions, declarations } from '../v06/declarations'
import type { Profile } from '../v06/check'
import { type Type, typeName } from '../v06/types'
import { walk } from './source'
import { DocSource, type JotDoc } from './docs'

export interface JotSymbol {
  name: string
  kind: Declaration['kind'] | 'prop' | 'component' | 'event'
  detail: string
  span: Span
  /** Only markup-visible values have a boundary type. */
  value?: Type
  parameters?: string[]
  /** Friendly name before boundary lowering, e.g. Tile[] or Result<T, E>. */
  typeLabel?: string
  documentation?: JotDoc
  /** First line of a declaration, including its lifetime annotation. */
  declarationLine?: number
  exported?: boolean
  /** Components expose inputs and events. An event exposes named arguments. */
  members?: JotSymbol[]
  imported?: boolean
  origin?: { file: string; span: Span; bom: boolean }
}

export interface Outline {
  symbols: JotSymbol[]
  documentation?: JotDoc
  script?: Span
  props?: Span
  forms: Span[]
  loops: { span: Span; name: string; index?: string; source: string }[]
}

function cover(start: Span, end: Span): Span {
  return { line: start.line, column: start.column, endLine: end.endLine, endColumn: end.endColumn }
}

function displayRef(type: TypeRef): string {
  const args = type.args.map(displayRef)
  if (type.name === 'List' && args.length === 1) return args[0] + '[]'
  if (type.name === 'Option' && args.length === 1) return args[0] + '?'
  if (type.name === 'Tuple') return '(' + args.join(', ') + ')'
  return type.name + (args.length ? '<' + args.join(', ') + '>' : '')
}

function annotate(symbols: JotSymbol[], src: DocSource, imports = new Map<string, DocSource>(), parent?: JotSymbol, screen?: JotDoc) {
  for (const item of symbols) {
    const reader = item.origin ? imports.get(item.origin.file) : item.imported ? undefined : src
    const line = (item.origin?.span ?? item.span).line
    const sameLine = parent && line === (parent.origin?.span ?? parent.span).line
    const first = reader?.start(line, item.kind) ?? line
    if (first !== line) item.declarationLine = first
    const doc = item.kind === 'component' ? item.documentation : sameLine ? undefined : reader?.before(first) ?? reader?.before(line)
    const owner = parent?.documentation ?? (!parent && item.kind === 'prop' ? screen : undefined)
    const param = owner?.parameters.find(p => p.name === item.name)
    if (doc) item.documentation = doc
    else if (param?.text) item.documentation = { summary: param.text, parameters: [], examples: [] }
    if (item.members) annotate(item.members, src, imports, item)
  }
}

/** Extract checked interfaces without running code. A half-typed view can
 * still query declarations in the preceding, complete script block. */
export function outline(source: string, options: InterfaceOptions & ModuleOptions & { profile?: Profile } = {}): Outline {
  const src = new SourceText(source, '0.6')
  const result: Outline = { symbols: [], loops: [], forms: [] }
  if (options.profile === 'local' && options.filename?.endsWith('.jots')) {
    return scriptSymbols(result, src, { offset: 0, source: src.text }, options)
  }
  const bag = new DiagnosticBag()
  const ends = new WeakMap<object, Span>()
  const file = parseFile(src, bag, { onClose(node, marker) { ends.set(node, marker) } })
  const end = src.span(src.length, src.length)
  walk(file, node => {
    if (node.kind === 'element' && node.tag === 'form') result.forms.push(cover(node.span, ends.get(node) ?? end))
    if (node.kind === 'for') result.loops.push({
      span: cover(node.span, ends.get(node) ?? end), name: node.item, index: node.index,
      source: node.list.sigil + node.list.path.join('.'),
    })
  })
  const { symbols } = result
  const docs = new DocSource(src.text)
  result.documentation = docs.screen(file)
  if (file.props) result.props = file.props.span
  const script = file.script?.body
  if (script) result.script = src.span(script.offset, script.offset + script.source.length)
  if (options.profile !== 'local') {
    const decls = declarations(file, src, options, bag)
    for (const [name, { type, span }] of decls.props) {
      symbols.push({ name, span, kind: 'prop', detail: name + ': ' + typeName(type), value: type, imported: !file.props?.body })
    }
    for (const [name, params] of decls.actions) {
      const span = (file.actions?.body ? decls.actionSites?.get(name) : file.actions?.span) ?? src.span(0)
      const imported = !file.actions?.body
      const members = decls.actionParameters?.get(name)?.map((param,i):JotSymbol => ({
        kind:'prop', name:param.name, detail:param.name + ': ' + typeName(params[i]!),
        span: imported ? span : param.span, value:params[i], typeLabel:typeName(params[i]!), imported,
      }))
      const parameters = members?.map(p => p.detail) ?? params.map(typeName)
      symbols.push({ name, span, kind: 'action', detail: name + '(' + parameters.join(', ') + ')', parameters, members, imported })
    }
    annotate(symbols, docs, undefined, undefined, result.documentation)
    return result
  }
  return script || file.props
    ? scriptSymbols(result, src, script ?? { offset: 0, source: '' }, options, file) : result
}

function scriptSymbols(result: Outline, src: SourceText, script: { source: string; offset: number }, options: ModuleOptions, file?: JotFile) {
  if (!file || file.script?.body) result.script = src.span(script.offset, script.offset + script.source.length)
  let unit: ScriptUnit
  try {
    unit = parseUnit(script.source, src, script.offset)
  } catch (error) {
    if (!(error instanceof ScriptError)) throw error
    // Recover only complete declarations preceding the failed line. Never
    // manufacture unverified declarations by searching through strings.
    const lines = script.source.split('\n').slice(0, error.at.line - result.script!.line)
    // A partially typed callback or action may leave several braces open.
    // Back up to a complete top-level declaration. Bound the recovery work
    // on malformed or deeply nested files. This never affects diagnostics.
    let recovered: ScriptUnit | undefined
    for (let i = lines.length, attempts = 0; i >= 0 && attempts < 12; i--) {
      if (i < lines.length && !/^\s*(?:@\w+\s+)?(?:export\s+)?(?:async\s+)?(?:action|fn|event|state|derive|let|type|store|import)\b/.test(lines[i]!)) continue
      attempts++
      try { recovered = parseUnit(lines.slice(0, i).join('\n'), src, script.offset); break }
      catch (cause) { if (!(cause instanceof ScriptError)) throw cause }
    }
    if (!recovered) return result
    unit = recovered
  }
  const items = [...unit.items]
  const stores = new Map<string, Store>()
  const origins = new Map<Declaration, JotSymbol['origin']>()
  let model: ScriptModel | undefined
  const linker = new ScriptLinker(options)
  try {
    const imports = linker.imports(unit)
    for (const spec of unit.imports) for (const token of spec.names) {
      const external = imports.get(token.name)
      if (!external || external.kind === 'service' || external.kind === 'wire') continue
      if (external.kind === 'store') stores.set(token.name, external)
      const item = { ...external.declaration, at: token.at }
      const source = linker.dependencies.find(d => d.file === external.file)?.source
      origins.set(item, { file: external.file, span: external.declaration.at, bom: source?.startsWith('\uFEFF') ?? false })
      items.push(item)
    }
    if (!file) {
      const library = linker.compile(unit, options.filename ?? '<module>', 'entry_')
      for (const [name, spec] of library.exports) if (spec.kind === 'store') stores.set(name, spec)
      model = library.model
    } else {
      const graph = new ComponentGraph(options, linker)
      const current = options.filename ?? '<component>'
      let screen: ReturnType<ComponentGraph['screen']>
      try {
        screen = graph.screen(file, src, unit, imports, current)
      } catch (error) {
        // A syntactically valid partial call such as replaceAll("a", )
        // can fail arity checking. Recheck the known-good prefix once so
        // earlier inferred bindings remain usable while editing the call.
        if (!(error instanceof ScriptError) || error.file && error.file !== current) throw error
        const items = unit.items.filter(d => d.at.line < error.at.line)
        if (items.length === unit.items.length) throw error
        screen = graph.screen(file, src, { ...unit, items }, imports, current)
      }
      model = screen.model
      const location = (file: string, span: Span) => {
        const bom = linker.dependencies.find(d => d.file === file)?.source.startsWith('\uFEFF') ?? false
        return file === current ? { span } : { span, imported: true, origin: { file, span, bom } }
      }
      const fields = (shape: ComponentShape): JotSymbol[] => {
        const children: JotSymbol[] = []
        for (const [name, type] of shape.props) {
          const site = shape.sites.get(name)!
          children.push({ kind: 'prop', name, value: boundary(type), typeLabel: describe(type), detail: name + ': ' + describe(type),
            ...location(site.file, site.span) })
        }
        for (const [name, args] of shape.events) {
          const site = shape.sites.get(name)!
          const parameters = [...args].map(([n, t]) => n + ': ' + describe(t))
          const members = [...args].map(([n, t]): JotSymbol => ({
            kind: 'prop', name: n, detail: n + ': ' + describe(t), value: boundary(t), typeLabel: describe(t),
            ...location(site.file, shape.parameters.get(name)!.get(n)!),
          }))
          children.push({ kind: 'event', name, detail: 'event ' + name + '(' + parameters.join(', ') + ')',
            parameters, members, ...location(site.file, site.span) })
        }
        return children
      }
      if (screen.shape) result.symbols.push(...fields(screen.shape))
      for (const ref of unit.views) {
        try {
          const component = graph.children({ ...unit, views: [ref] }, imports).get(ref.name)!
          const members = fields(component)
          const origin = location(component.filename, component.file.props?.span ?? component.at).origin
          const detail = ref.name + '(' + members.map(m => m.detail).join(', ') + ')'
          const source = linker.dependencies.find(d => d.file === component.filename)?.source
          const documentation = source && new DocSource(source).screen(component.file) || undefined
          result.symbols.push({ kind: 'component', name: ref.name, origin, imported: true, span: ref.at, members, detail, documentation })
        } catch (error) { if (!(error instanceof ScriptError)) throw error }
      }
    }
  } catch (error) { if (!(error instanceof ScriptError)) throw error }
  for (const item of items) {
    const { kind, name, at: span } = item
    const info: JotSymbol = { name, kind, span, detail: kind + ' ' + name }
    const origin = origins.get(item)
    if (origin) { info.imported = true; info.origin = origin }
    if (!origin && unit.exports.has(name)) info.exported = true
    const cell = model?.cells.get(name)
    const signature = model?.types.signatures.get(name)
    const store = stores.get(name)
    function parameter(p: Parameter, type?: import('../jotscript/types').Type): JotSymbol {
      const typeLabel = type ? describe(type) : displayRef(p.type)
      return {
        kind: 'prop', name: p.name, span: p.at, detail: p.name + ': ' + typeLabel, typeLabel,
        ...(type ? { value: boundary(type) } : {}),
        ...(origin ? { origin: { ...origin, span: p.at } } : {}),
      }
    }
    if (store) {
      info.detail = '@' + store.declaration.scope + ' store ' + name
      const fields = new Map<string, Type>()
      info.members = store.declaration.members.map(member => {
        const token: JotSymbol = { kind: member.kind, name: member.name, detail: member.kind + ' ' + member.name, span: member.at }
        if (origin) token.origin = { ...origin, span: member.at }
        if (member.kind === 'action') {
          const method = store.model.types.signatures.get(member.name)!
          if (method.async) token.detail = 'async ' + token.detail
          token.members = member.params.map((p, i) => parameter(p, method.params[i]?.type))
          token.typeLabel = describe(method.result!)
          token.parameters = method.params.map(p => p.name + ': ' + describe(p.type))
          token.detail += '(' + token.parameters.join(', ') + ') -> ' + describe(method.result!)
        } else {
          const value = store.model.cells.get(member.name)!
          token.typeLabel = describe(value.type)
          token.value = boundary(value.type)
          token.detail += ': ' + describe(value.type)
          fields.set(member.name, token.value)
        }
        return token
      })
      info.value = { kind: 'record', fields }
    } else if (cell) {
      info.typeLabel = describe(cell.type)
      info.value = model?.declarations.props.get(name)?.type ?? boundary(cell.type)
      info.detail += ': ' + describe(cell.type)
    } else if (item.kind === 'fn' || item.kind === 'action') {
      if (item.async) info.detail = 'async ' + info.detail
      info.members = item.params.map((p, i) => parameter(p, signature?.params[i]?.type))
      info.parameters = info.members.map(p => p.detail)
      info.detail += '(' + info.parameters.join(', ') + ')'
      info.typeLabel = signature?.result ? describe(signature.result) : item.result ? displayRef(item.result) : undefined
      if (info.typeLabel) info.detail += ' -> ' + info.typeLabel
    } else if (item.kind === 'record') {
      const record = model?.types.records.get(item.name)
      info.members = item.fields.map(p => parameter(p, record?.fields.get(p.name)))
      if (record) info.value = boundary(record)
      info.detail = 'type ' + name + ' = { ' + info.members.map(f => f.detail).join(', ') + ' }'
    } else if ('type' in item && item.type) {
      info.typeLabel = displayRef(item.type)
      info.detail += ': ' + info.typeLabel
    }
    result.symbols.push(info)
  }
  const docs = new Map(linker.dependencies.map(d => [d.file, new DocSource(d.source, d.file.endsWith('.jots'))]))
  annotate(result.symbols, new DocSource(src.text, !file), docs, undefined, result.documentation)
  return result
}

/** Resolve a markup path using the same record, tuple and list types checked
 * by the compiler. Optional values must be narrowed before member access. */
export function memberType(type: Type | undefined, path: string[]): Type | undefined {
  for (const key of path) {
    if (type === 'String' && stringMetrics.includes(key)) type = 'Int'
    else if (!type || typeof type === 'string') return
    else if (type.kind === 'record') type = type.fields.get(key)
    else if (type.kind === 'tuple' && /^\d+$/.test(key)) type = type.items[Number(key)]
    else if (type.kind === 'list' && /^\d+$/.test(key)) type = type.item
    else if (type.kind === 'list' && key === 'length') type = 'Int'
    else return
  }
  return type
}

const stringMetrics = ['length', 'byteLength', 'codePoints', 'utf16Length']

export function members(type: Type): { name: string; type: string }[] {
  if (type === 'String') return stringMetrics.map(name => ({ name, type: 'Int' }))
  if (typeof type === 'string') return []
  if (type.kind === 'list') return [{ name: 'length', type: 'Int' }]
  if (type.kind === 'tuple') return type.items.map((value, i) => ({ name: String(i), type: typeName(value) }))
  if (type.kind === 'record') return [...type.fields].map(([name, value]) => ({ name, type: typeName(value) }))
  return []
}
