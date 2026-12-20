import { SourceText } from '../v05/source'
import type { Span } from '../v05/diagnostics'
import { type RecordDecl, type TypeRef, ScriptError, isIdentifier, parseType } from './syntax'
import type { Imports, Service } from './types'
import { ScriptModel } from './model'
import { inputRecords } from './inputs'
import type { ModuleSource } from './modules'

/** Only explicitly mapped, project-local JSON files are service contracts. */
export function servicePaths(value: unknown): Map<string, string> {
  if (value === undefined) return new Map()
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('services must map module names to JSON paths.')
  const entries = new Map<string, string>()
  for (const [name,path] of Object.entries(value)) {
    if (!/^app\/[A-Za-z_]\w*$/.test(name) || typeof path !== 'string' || !/^\.\/.+\.json$/.test(path)
        || /[\\\x00-\x1f?#:]/.test(path) || path.split('/').includes('..')) {
      throw new Error('Map each service from app/name to a relative JSON path inside the project.')
    }
    entries.set(name, path)
  }
  return entries
}

/** Service contracts are data, not source. Parse the type strings through the
 * same type parser as .jots and never interpolate JSON into executable source. */
export function serviceModule(input: ModuleSource, specifier: string, prefix: string) {
  const { source, file } = input
  const text = new SourceText(source, '0.6')
  function at(name: string): Span { return text.span(Math.max(0, source.indexOf(JSON.stringify(name)))) }
  function fail(name: string, message: string): never { throw new ScriptError(at(name), message, 'service-contract') }
  function record(value: unknown, label: string) {
    if (!value || Array.isArray(value) || typeof value !== 'object') fail(label, 'Expected a named object in the service contract.')
    return value as Record<string, unknown>
  }
  function identifier(value: unknown, label: string) {
    if (typeof value !== 'string' || !isIdentifier(value)) fail(label, 'Expected a valid JotScript name.')
    return value
  }
  function type(raw: unknown, name: string): TypeRef {
    if (typeof raw !== 'string') fail(name, 'A service type must be a JotScript type string.')
    return parseType(raw, at(name))
  }
  let json: unknown
  try { json = JSON.parse(source.replace(/^\uFEFF/, '')) }
  catch { fail('module', 'Invalid JSON service contract.') }
  const contract = record(json, 'module')
  if (contract.module !== specifier) fail('module', 'The service module must match its manifest entry.')
  const service = identifier(contract.service, 'service')
  const lifetime = contract.lifetime
  if (lifetime !== 'app' && lifetime !== 'session' && lifetime !== 'screen') {
    fail('lifetime', 'Use app, session or screen as the service lifetime.')
  }
  const items: RecordDecl[] = []
  function declareRecord(name: string, fields: unknown): TypeRef {
    const pos = at(name)
    const params = Object.entries(record(fields, name)).map(([key, raw]) => ({
      name: identifier(key, key), at: at(key), type: type(raw, key),
    }))
    items.push({ name, kind: 'record', at: pos, fields: params })
    return { name, at: pos, args: [] }
  }
  for (const [key, fields] of Object.entries(record(contract.types, 'types'))) {
    declareRecord(identifier(key,key), fields)
  }
  const visible = items.slice()
  const methods = Object.entries(record(contract.operations, 'operations')).map(([key,raw]) => {
    const name = identifier(key, key)
    const { effect, params, returns, async } = record(raw, key)
    if (async !== true || (effect !== 'read' && effect !== 'write') || !Array.isArray(params)) {
      fail(name, 'An async service operation needs a read or write effect and a parameter list.')
    }
    const args = params.map((v: unknown, index: number) => typeof v === 'string'
      ? type(v, name) : declareRecord('ServiceParam_' + name + '_' + index, v))
    return { name, effect: effect as 'read' | 'write', args, returns: type(returns, name) }
  })
  // Object property order carries no meaning in JSON. Resolve acyclic record
  // references before asking the ordinary source-ordered type checker to link.
  const byName = new Map(items.map(d => [d.name,d]))
  if (byName.size !== items.length) fail('types', 'A type name is also used for a generated parameter record.')
  const ordered: RecordDecl[] = []
  const visiting = new Set<string>()
  function visit(ref: TypeRef) {
    ref.args.forEach(visit)
    const declaration = byName.get(ref.name)
    if (!declaration) return
    if (visiting.has(ref.name)) fail(ref.name, 'Recursive service records are unsupported. Reference the related ID instead.')
    visiting.add(ref.name)
    for (const field of declaration.fields) visit(field.type)
    visiting.delete(ref.name)
    byName.delete(ref.name)
    ordered.push(declaration)
  }
  for (const d of items) visit({ name:d.name, at:d.at, args:[] })
  const model = new ScriptModel(ordered, new Map(), { module: prefix })
  const exports: Imports = new Map()
  for (const declaration of visible) {
    const { name } = declaration
    if (name === service) fail(name, 'The service and its record types need distinct names.')
    exports.set(name, { kind: 'record', file, declaration, type: model.types.records.get(name)! })
  }
  const operations: Service['operations'] = new Map()
  for (const method of methods) {
    const { name, effect } = method
    const params = method.args.map(arg => model.types.resolve(arg))
    const result = model.types.resolve(method.returns)
    if (typeof result === 'string' || result.kind !== 'result') fail(name, 'Return Result<Value, Error> from a service operation.')
    inputRecords({ at: at(name), fields: new Map([...params,result.ok,result.error].map((t,i)=>[String(i),t])) })
    operations.set(name, { effect, params, result })
  }
  exports.set(service, { kind: 'service', module: specifier, file, lifetime, operations,
    declaration: { kind: 'service', name: service, at: at('service') } })
  return { model, exports }
}
