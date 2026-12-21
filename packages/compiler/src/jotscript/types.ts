import type { Span } from '../v05/diagnostics'
import type { Type as BoundaryType } from '../v06/types'
import type { ScriptModel } from './model'
import { type Declaration, type Named, type Parameter, type StoreDecl, type TypeRef, ScriptError } from './syntax'

export type RecordType = { kind: 'record'; name: string; fields: Map<string, Type>; module?: string }
export type Type = 'Int' | 'Float' | 'Bool' | 'String' | 'Unit'
  | { kind: 'option'; item: Type }
  | { kind: 'list'; item: Type }
  | { kind: 'tuple'; items: Type[] }
  | { kind: 'result'; ok: Type; error: Type }
  | RecordType

/** A read-only string comparison can borrow directly from a stable local or cell. */
export type Term = { type: Type; code: string; borrowed?: string; grouped?: true }
export type Signature = {
  kind: 'fn' | 'action'
  async?: boolean
  params: { name: string; type: Type }[]
  result?: Type
  /** Compiler-owned associated method on the generated Screen for a pure shared function. */
  shared?: string
}
export type Store = { file: string; kind: 'store'; declaration: StoreDecl; model: ScriptModel }
export type Service = {
  kind: 'service'
  file: string
  declaration: Named & { kind: 'service' }
  module: string
  lifetime: StoreDecl['scope']
  operations: Map<string, { effect: 'read' | 'write'; params: Type[]; result: Extract<Type, { kind: 'result' }> }>
}
export type External = Service | { kind: 'wire' } | ({ file: string; declaration: Declaration } & (
  | { kind: 'record'; type: RecordType }
  | { kind: 'fn'; signature: Signature }
  | { kind: 'let'; term: Term }
  | Store
))
export type Imports = Map<string, External>

export function describe(t: Type): string {
  if (typeof t === 'string') return t
  switch (t.kind) {
    case 'record': return t.name
    case 'list': return describe(t.item) + '[]'
    case 'option': return describe(t.item) + '?'
    case 'tuple': return '(' + t.items.map(describe).join(', ') + ')'
    case 'result': return `Result<${describe(t.ok)}, ${describe(t.error)}>`
  }
}

/** Records have module-local identity. Composite types compare their type parameters. */
export function equal(a: Type, b: Type): boolean {
  if (a === b) return true
  if (typeof a === 'string' || typeof b === 'string' || a.kind !== b.kind) return false
  if (a.kind === 'list' && b.kind === 'list' || a.kind === 'option' && b.kind === 'option') return equal(a.item, b.item)
  if (a.kind === 'tuple' && b.kind === 'tuple') return a.items.length === b.items.length && a.items.every((x, i) => equal(x, b.items[i]!))
  if (a.kind === 'result' && b.kind === 'result') return equal(a.ok, b.ok) && equal(a.error, b.error)
  return false
}

export function problem(at: Span, message: string, hint?: string): never {
  throw new ScriptError(at, message, 'script-type', hint)
}

export function requireType(at: Span, expected: Type, got: Type): void {
  if (equal(expected, got)) return
  const want = describe(expected)
  const found = describe(got)
  if (want === found) problem(at, `The two ${want} types refer to different declarations.`, 'Import the same record definition in both files.')
  problem(at, `Expected ${want}. Received ${found}.`)
}

export function optional(item: Type): Type {
  return typeof item !== 'string' && item.kind === 'option' ? item : { kind: 'option', item }
}

export function rustType(t: Type): string {
  if (typeof t === 'string') return { Int: 'i32', Float: 'f64', Bool: 'bool', String: 'String', Unit: '()' }[t]
  switch (t.kind) {
    case 'list': return `Vec<${rustType(t.item)}>`
    case 'option': return `Option<${rustType(t.item)}>`
    case 'tuple': return `(${t.items.map(rustType).join(',')})`
    case 'result': return `Result<${rustType(t.ok)},${rustType(t.error)}>`
    case 'record': return (t.module ?? '') + 'Record_' + t.name
  }
}

export function copy(t: Type, value: string): string {
  return typeof t === 'string' && t !== 'String' ? value : `(${value}).clone()`
}

export function quoted(text: string): string {
  // Never interpolate source as Rust. Translate JSON escapes to Rust's Unicode syntax.
  let result = '"'
  for (const c of text) {
    if (c === '"' || c === '\\') result += '\\' + c
    else if (c.codePointAt(0)! < 32 || c === '\u007f') result += '\\u{' + c.codePointAt(0)!.toString(16) + '}'
    else result += c
  }
  return result + '"'
}

export function boundary(t: Type): BoundaryType {
  if (typeof t === 'string') return t === 'Unit' ? 'Null' : t
  switch (t.kind) {
    case 'list': return { kind: 'list', item: boundary(t.item) }
    case 'option': return { kind: 'optional', item: boundary(t.item) }
    case 'tuple': return { kind: 'tuple', items: t.items.map(boundary) }
    case 'record': return { kind: 'record', fields: new Map([...t.fields].map(([k, v]) => [k, boundary(v)])) }
    case 'result': return 'Unknown'
  }
}

const scalars = new Set(['Int', 'Float', 'Bool', 'String', 'Unit'])
const names = new Set([...scalars, 'Tuple', 'List', 'Option', 'Result', 'Validation', 'Err', 'Ok', 'Some', 'toString', 'div', 'rem', '_'])

export class Types {
  readonly records = new Map<string, RecordType>()
  readonly signatures = new Map<string, Signature>()

  readonly ownRecords: RecordType[] = []

  constructor(items: Declaration[], imports: Imports = new Map(), module?: string) {
    const seen = new Set(names)
    for (const [name, external] of imports) {
      seen.add(name)
      if (external.kind === 'record') this.records.set(name, external.type)
      if (external.kind === 'fn') this.signatures.set(name, external.signature)
      if (external.kind === 'store') {
        for (const [action, signature] of external.model.types.signatures) {
          if (signature.kind === 'action') this.signatures.set(name + '.' + action, signature)
        }
      }
    }
    for (const d of items) {
      if (seen.has(d.name)) problem(d.at, `The name \`${d.name}\` is already in use.`)
      seen.add(d.name)
      if (d.kind === 'record') {
        const fields = new Map(this.params(d.fields).map(p => [p.name, p.type]))
        const type: RecordType = { kind: 'record', name: d.name, fields, module }
        this.records.set(d.name, type)
        this.ownRecords.push(type)
      }
    }
    for (const d of items) {
      if (d.kind !== 'action' && d.kind !== 'fn') continue
      const params = this.params(d.params)
      const result = d.result ? this.resolve(d.result) : d.kind === 'action' ? 'Unit' : undefined
      this.signatures.set(d.name, { kind: d.kind, async:d.async, params, result, shared: module && module + 'fn_' + d.name })
    }
  }

  private params(args: Parameter[]) {
    return args.map(p => ({ name: p.name, type: this.resolve(p.type) }))
  }

  resolve(t: TypeRef): Type {
    const args = t.args.map(x => this.resolve(x))
    if (args.length === 0) {
      if (scalars.has(t.name)) return t.name as Type
      if (t.name === 'Validation') return { kind: 'result', ok: 'Unit', error: 'String' }
      const record = this.records.get(t.name)
      if (record) return record
    }
    if (t.name === 'List' && args.length === 1) return { kind: 'list', item: args[0]! }
    if (t.name === 'Option' && args.length === 1) return optional(args[0]!)
    if (t.name === 'Tuple' && args.length >= 2 && args.length <= 12) return { kind: 'tuple', items: args }
    if (t.name === 'Result' && args.length === 2) return { kind: 'result', ok: args[0]!, error: args[1]! }
    return problem(t.at, `Unknown or incomplete type \`${t.name}\`.`)
  }
}
