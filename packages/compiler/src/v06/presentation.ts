import type { AttrNode } from '../v05/ast'
import type { DiagnosticBag } from '../v05/diagnostics'
import { type AttrSpec, closest, SPACE_TOKENS } from '../v05/vocab'

export const COLORS = ['primary', 'muted', 'accent', 'brand', 'onBrand', 'surface', 'canvas', 'success', 'warning', 'danger', 'line'] as const
const WEIGHTS = ['regular', 'medium', 'semibold', 'bold', 'heavy'] as const
const categories = ['colors', 'spacing', 'radius', 'typography'] as const
type Category = typeof categories[number]
type Policy = 'allow' | 'warn' | 'require'
export type StyleSettings = { tokens?: Partial<Record<Category, Policy>> }

type Property = AttrSpec & { category: Category }
const color = (doc: string): Property => ({ kind: 'string', values: COLORS, category: 'colors', doc })
const space = (doc: string): Property => ({ kind: 'space', values: SPACE_TOKENS, category: 'spacing', doc })
export const PRESENTATION: Record<string, Property> = {
  color: color('Foreground color. Use a theme token or a quoted #RRGGBB color.'),
  bg: color('Surface color. Use a theme token or a quoted #RRGGBB color.'),
  borderColor: color('Show a thin outline using this color.'),
  pad: space('Space inside the element.'),
  gap: space('Space between children.'),
  radius: { ...space('Corner radius.'), category: 'radius' },
  fontSize: { kind: 'space', values: SPACE_TOKENS.slice(1), category: 'typography', doc: 'Scalable text size.' },
  fontWeight: { kind: 'enum', values: WEIGHTS, category: 'typography', doc: 'Weight of the text.' },
}

export function validateSettings(value: unknown): StyleSettings {
  const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
  if (value === undefined) return {}
  if (!object(value) || Object.keys(value).some(k => k !== 'tokens')) {
    throw new Error('Use a style object containing token policies under style.tokens.')
  }
  if (value.tokens === undefined) return {}
  if (!object(value.tokens)) throw new Error('Expected an object at style.tokens.')
  for (const [category, policy] of Object.entries(value.tokens)) {
    if (!categories.some(c => category === c)) throw new Error(`Unknown style.tokens category "${category}". Choose ${categories.join(', ')}.`)
    if (policy !== 'allow' && policy !== 'warn' && policy !== 'require') {
      throw new Error(`Set style.tokens.${category} to "allow", "warn" or "require".`)
    }
  }
  return value as StyleSettings
}

export type Declarations = Map<string, AttrNode>
export function merge(...layers: (Declarations | undefined)[]): Declarations {
  const result: Declarations = new Map()
  for (const layer of layers) layer?.forEach((a, id) => result.set(id, a))
  return result
}

export class Presentation {
  constructor(readonly breakpoints: Record<string, number>, private settings: StyleSettings = {}) {}

  width(bp: NonNullable<AttrNode['breakpoint']>): number | undefined {
    const px = /^(\d+)px$/.exec(bp.raw)
    if (px && Number.isSafeInteger(Number(px[1]))) return Number(px[1])
    if (Object.hasOwn(this.breakpoints, bp.raw)) return this.breakpoints[bp.raw]
  }

  /** Check whole lists before merging. A later class cannot hide an invalid declaration. */
  declarations(attrs: AttrNode[], bag: DiagnosticBag): Declarations {
    const result: Declarations = new Map()
    for (const a of attrs) {
      if (!Object.hasOwn(PRESENTATION, a.key)) {
        const suggestion = closest(a.key, Object.keys(PRESENTATION))
        bag.error('unknown-style-property', `\`${a.key}\` is not a presentation property.`, a.keySpan,
          suggestion ? `Did you mean \`${suggestion}\`?` : 'Keep content, bindings and events on the element.')
        continue
      }
      const width = a.breakpoint && this.width(a.breakpoint)
      if (a.breakpoint && width === undefined) {
        bag.error('unknown-breakpoint', `Unknown breakpoint \`${a.breakpoint.raw}\`.`, a.breakpoint.span)
        continue
      }
      const id = a.key + '^' + (width ?? 'base')
      if (result.has(id)) bag.error('duplicate-attribute', `Two declarations set \`${a.key}\` at the same width.`, a.keySpan)
      if (this.valid(a, bag)) result.set(id, a)
    }
    return result
  }

  private valid(a: AttrNode, bag: DiagnosticBag): boolean {
    const spec = PRESENTATION[a.key]!
    const lit = a.value
    if (lit.type === 'invalid') return false // lexer diagnostic
    const name = lit.type === 'string' || lit.type === 'ident' ? lit.value : undefined
    if (name && spec.values!.includes(name)) return true
    const length = lit.type === 'length' ? lit.px : lit.type === 'number' && lit.value === 0 ? 0 : -1
    const literal = spec.category === 'colors' ? lit.type === 'string' && /^#[0-9a-fA-F]{6}$/.test(lit.value)
      : spec.kind === 'space' && Number.isFinite(length) && (a.key === 'fontSize' ? length > 0 : length >= 0)
    if (!literal) {
      const suggestion = name && closest(name, spec.values!)
      const custom = spec.category === 'colors' ? ' or a quoted #RRGGBB color'
        : spec.kind === 'space' ? ' or a length such as 12px' : ''
      bag.error('invalid-style-value', `Invalid \`${a.key}\` value.`, a.valueSpan, suggestion
        ? `Did you mean \`${suggestion}\`?` : `Use ${spec.values!.join(', ')}${custom}.`)
      return false
    }
    const policy = this.settings.tokens?.[spec.category] ?? 'allow'
    if (policy !== 'allow') {
      bag[policy === 'warn' ? 'warning' : 'error']('style-token',
        `Use a registered ${spec.category} token for \`${a.key}\`.`, a.valueSpan, `Choose ${spec.values!.join(', ')}.`)
    }
    return true
  }
}
