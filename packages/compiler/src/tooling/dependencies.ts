/** Build the reviewer from resolved script identities. Never execute a loader, a
 * store action or a project-supplied program to discover its dependencies. */
import type { ScriptModel } from '../jotscript/model'
import type { ScriptLinker } from '../jotscript/modules'
import { parseDisplay, type Declaration, type StoreDecl } from '../jotscript/syntax'
import { type Type, describe, equal } from '../jotscript/types'
import type { Literal } from '../v05/ast'
import type { Span } from '../v05/diagnostics'

export interface ServiceUse {
  operation: string
  effect: 'read' | 'write'
  lifetime: StoreDecl['scope']
  resource: string
}

export interface Dependency {
  name: string
  kind: Declaration['kind']
  location: Span & { file: string }
  service?: ServiceUse
}

interface Definition {
  model: ScriptModel
  declaration: Declaration
  info: Dependency
  writes: string[]
  body: string
}
export type Trace = Map<string, Pick<Definition,'body' | 'info'>>

const basename = (path: string) => path.split(/[/\\]/).pop()!

// Compare semantic service shapes without generated compiler prefixes, source
// positions or incidental JSON object ordering. Types are checked and acyclic.
function shape(type: Type): unknown {
  if (typeof type === 'string') return type
  switch (type.kind) {
    case 'list': case 'option': return [type.kind, shape(type.item)]
    case 'tuple': return ['tuple', type.items.map(shape)]
    case 'result': return ['result', shape(type.ok), shape(type.error)]
    case 'record': return ['record',type.name,[...type.fields.keys()].sort().map(k => [k,shape(type.fields.get(k)!)])]
  }
}

/** Copy just names and sites to the public report. Strings in the bodies
 * and literal arguments remain private and are never used as identities. */
export class ScriptDependencies {
  private symbols = new Map<ScriptModel, Map<string, Definition>>()
  private originals = new Map<Declaration, Definition>()
  readonly services: ServiceUse[] = []
  private readErrors = new Map<ServiceUse,Type>()

  constructor(private root: ScriptModel, file: string, linker: ScriptLinker) {
    this.register(root, file)
    for (const module of linker.linkedModels()) this.register(module.model, module.file)
    for (const store of linker.stores.values()) this.register(store.model, store.file, store.declaration)
  }

  private register(model: ScriptModel, file: string, store?: StoreDecl) {
    const symbols = new Map<string, Definition>()
    this.symbols.set(model, symbols)
    for (const d of model.items) {
      if (d.kind === 'store' || d.kind === 'record') continue
      const info: Dependency = { name: store ? store.name + '.' + d.name : d.name, kind: d.kind,
        location: { file: basename(file), ...d.at } }
      const effect = model.operations.get(d.name)
      let contract: unknown
      const writes = new Set<string>()
      if (effect) {
        const { service, operation, resource } = effect
        const spec = service.operations.get(operation)!
        info.service = { operation: service.module + '.' + operation, effect: spec.effect, lifetime: service.lifetime, resource }
        this.services.push(info.service)
        if (spec.effect === 'read') this.readErrors.set(info.service,spec.result.error)
        contract = [info.service, spec.params.map(shape), shape(spec.result)]
        if (spec.effect === 'write') writes.add(resource)
      }
      const body = JSON.stringify([d, store?.scope, contract], (key, value) => {
        if (key === 'at') return undefined
        if (value?.kind === 'assign') writes.add(store ? store.name + '.' + value.name : value.name)
        return value
      })
      const definition = { model, declaration: d, info, writes: [...writes].sort(), body }
      symbols.set(d.name, definition)
      this.originals.set(d, definition)
    }
  }

  private resolve(model: ScriptModel, reference: string) {
    const [name, field] = reference.split('.')
    const local = this.symbols.get(model)?.get(name!)
    if (local) return local
    const external = model.imports.get(name!)
    if (!external || external.kind === 'service' || external.kind === 'wire') return
    if (external.kind === 'store') return field ? this.symbols.get(external.model)?.get(field) : undefined
    return this.originals.get(external.declaration)
  }

  /** Resource errors use the same module-local type identities as catch. */
  readFailures(inputs: string[]) {
    if (!this.readErrors.size || !inputs.length) return []
    const result = []
    for (const {info} of this.trace('',inputs).dependencies.values()) {
      if (!info.service) continue
      const type = this.readErrors.get(info.service)
      if (!type) continue
      const name = describe(type)
      const matches = (caught: string) => {
        if (typeof type === 'string') return type === caught
        const record = this.root.types.records.get(caught)
        return !!record && equal(record,type)
      }
      result.push({resource:info.service.resource,name,matches})
    }
    return result
  }

  trace(target: string, inputs: string[]) {
    const action = this.resolve(this.root, target)
    const dependencies: Trace = new Map()
    const seen = new Set<Definition>()
    const queue: { item: Definition; path: string }[] = []
    const visit = (item: Definition | undefined, path: string) => {
      if (!item || seen.has(item)) return
      seen.add(item)
      queue.push({ item, path })
    }
    visit(action, '@')
    for (const ref of [...new Set(inputs)].sort()) visit(this.resolve(this.root, ref), '&' + ref)
    for (const { item, path } of queue) {
      if (item !== action) dependencies.set(path, { body: item.body, info: item.info })
      // Two modules may both have a private helper with the same spelling.
      // Follow the checked declaration, retaining a deterministic route to it.
      for (const ref of item.model.dependencyNames(item.declaration.name).sort()) {
        visit(this.resolve(item.model, ref), path + '/' + ref)
      }
    }
    return { action, dependencies }
  }
}

export function changedDependencies(before?: Trace, after?: Trace): Dependency[] {
  const changes: Dependency[] = []
  if (before && after) for (const [route, current] of after) {
    const prior = before.get(route)
    if (prior && prior.body !== current.body) changes.push(current.info)
  }
  return changes
}

/** Markup can call a pure helper and can read &store.member. A row ($)
 * and a field on a local record must not invent an edge to a screen name. */
export function displayInputs(value: Literal): string[] {
  if (value.type === 'ref') return value.sigil === '&' ? [value.path] : []
  if (value.type !== 'expr') return []
  const found = new Set<string>()
  const at = { line: 1, column: 1, endLine: 1, endColumn: 1 }
  const tree = parseDisplay(value.source, at)
  JSON.stringify(tree, (_, item) => {
    if (item?.kind === 'name' && item.sigil === '&') found.add(item.name)
    if (item?.kind === 'member' && item.object.kind === 'name' && item.object.sigil === '&') {
      found.add(item.object.name + '.' + item.field)
    }
    if (item?.kind === 'call' && item.fn.kind === 'name') found.add(item.fn.name)
    return item
  })
  return [...found]
}
