/** Types that can cross a document or action boundary. Unknown is internal inference state. */
export type Type =
  | 'Int' | 'Float' | 'Bool' | 'String' | 'Null' | 'Unknown'
  | { kind: 'optional'; item: Type }
  | { kind: 'list'; item: Type }
  | { kind: 'tuple'; items: Type[] }
  | { kind: 'record'; fields: ReadonlyMap<string, Type> }

export function typeName(t: Type): string {
  if (typeof t === 'string') return t
  switch (t.kind) {
    case 'optional': return typeName(t.item) + '?'
    case 'list': return typeName(t.item) + '[]'
    case 'tuple': return '(' + t.items.map(typeName).join(', ') + ')'
    case 'record': return '{ ' + [...t.fields].map(([k, v]) => k + ': ' + typeName(v)).join(', ') + ' }'
  }
}

export function accepts(expected: Type, actual: Type): boolean {
  if (expected === 'Unknown' || actual === 'Unknown' || expected === actual) return true
  if (typeof expected === 'string') return false
  if (expected.kind === 'optional') {
    return actual === 'Null' || accepts(expected.item, typeof actual !== 'string' && actual.kind === 'optional' ? actual.item : actual)
  }
  if (typeof actual === 'string') return false
  if (expected.kind === 'list' && actual.kind === 'list') return accepts(expected.item, actual.item)
  if (expected.kind === 'tuple' && actual.kind === 'tuple') {
    return expected.items.length === actual.items.length && expected.items.every((item, i) => accepts(item, actual.items[i]!))
  }
  if (expected.kind === 'record' && actual.kind === 'record') {
    for (const [key, type] of expected.fields) {
      const field = actual.fields.get(key)
      if (!field || !accepts(type, field)) return false
    }
    return true
  }
  return false
}

export function scalarType(value: unknown): Type {
  if (value === null) return 'Null'
  if (typeof value === 'boolean') return 'Bool'
  if (typeof value === 'string') return 'String'
  if (typeof value === 'number') return Number.isSafeInteger(value) ? 'Int' : 'Float'
  return 'Unknown'
}

/** A mismatch message includes the exact input path, even inside a nested list. */
export function mismatch(type: Type, value: unknown, path: string): string | undefined {
  if (type === 'Unknown') return
  if (typeof type === 'string') {
    if (type === 'Float' && typeof value === 'number' && Number.isFinite(value)) return
    if (type === scalarType(value)) return
  } else if (type.kind === 'optional') {
    if (value === null) return
    return mismatch(type.item, value, path)
  } else if (type.kind === 'record' && typeof value === 'object' && value !== null && !Array.isArray(value)) {
    for (const [name, field] of type.fields) {
      const key = path + '.' + name
      if (!Object.hasOwn(value, name)) return `Missing required field \`${key}\`.`
      const problem = mismatch(field, (value as Record<string, unknown>)[name], key)
      if (problem) return problem
    }
    return
  } else if ((type.kind === 'list' || type.kind === 'tuple') && Array.isArray(value)) {
    if (type.kind === 'tuple' && type.items.length !== value.length) return `\`${path}\` requires ${type.items.length} tuple entries.`
    for (let i = 0; i < value.length; i += 1) {
      const problem = mismatch(type.kind === 'list' ? type.item : type.items[i]!, value[i], path + '.' + i)
      if (problem) return problem
    }
    return
  }
  return `\`${path}\` must have type ${typeName(type)}.`
}

/** Validate external values before expansion. No getters, toJSON calls or JSON round-trip coercion. */
export function snapshot(value: unknown): unknown {
  const visiting = new Set<object>()
  function copy(v: unknown, path: string, depth: number): unknown {
    if (v === null || typeof v === 'string' || typeof v === 'boolean') return v
    if (typeof v === 'number' && Number.isFinite(v)) return v
    if (typeof v !== 'object') throw new Error(`\`${path}\` must be a JSON value.`)
    if (depth > 128 || visiting.has(v)) throw new Error(`\`${path}\` is cyclic or nested too deeply.`)
    const array = Array.isArray(v)
    const prototype = Object.getPrototypeOf(v)
    if (!array && prototype !== null && prototype !== Object.prototype) throw new Error(`\`${path}\` must be a plain record.`)
    visiting.add(v)
    const keys = Object.keys(v)
    if (array && (keys.length !== v.length || keys.some((key, i) => String(i) !== key))) {
      throw new Error(`\`${path}\` must be a dense list.`)
    }
    const entries = keys.map((key): [string, unknown] => {
      const property = Object.getOwnPropertyDescriptor(v, key)
      if (!property || !('value' in property)) throw new Error(`\`${path}.${key}\` must be a data property.`)
      return [key, copy(property.value, path + '.' + key, depth + 1)]
    })
    visiting.delete(v)
    return Object.freeze(array ? entries.map(([, x]) => x) : Object.fromEntries(entries))
  }
  return copy(value, 'data', 0)
}
