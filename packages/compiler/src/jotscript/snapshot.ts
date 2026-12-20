import type { ScriptModel } from './model'
import type { Type } from './types'

// Describe the writable data only. Spans, presentation, helpers and derived
// values can change independently of a previously saved preview.
type Shape = 'Int' | 'Float' | 'Bool' | 'String' | 'Unit'
  | { List: Shape } | { Option: Shape } | { Tuple: Shape[] }
  | { Record: string } | { Result: [Shape, Shape] }
type Fields = Record<string, Shape>
export interface SnapshotLayout { cells: Fields; records: Record<string, Fields> }

export function snapshotLayout(model: ScriptModel): SnapshotLayout {
  const records = new Map<string, Fields>()
  function shape(type: Type): Shape {
    if (typeof type === 'string') return type
    switch (type.kind) {
      case 'option': return { Option: shape(type.item) }
      case 'list': return { List: shape(type.item) }
      case 'tuple': return { Tuple: type.items.map(shape) }
      case 'result': return { Result: [shape(type.ok), shape(type.error)] }
      case 'record': {
        if (!records.has(type.name)) {
          records.set(type.name, {})
          records.set(type.name, Object.fromEntries([...type.fields].map(([key, item]) => [key, shape(item)])))
        }
        return { Record: type.name }
      }
    }
  }
  const cells = Object.fromEntries([...model.cells]
    .filter(([, cell]) => cell.writable)
    .map(([name, cell]) => [name, shape(cell.type)]))
  return { cells, records: Object.fromEntries(records) }
}
