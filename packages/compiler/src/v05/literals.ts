import type { Literal } from './ast'
import { readString } from './source'

const NUMBER = /^-?(?:\d+(?:\.\d+)?|\.\d+)$/
const LENGTH = /^(-?(?:\d+(?:\.\d+)?|\.\d+))(px|rem)$/
const DURATION = /^((?:\d+(?:\.\d+)?|\.\d+))(ms|s)$/
const REF = /^([&$])([A-Za-z_]\w*(?:\.(?:[A-Za-z_]\w*|\d+))*)$/
const ACTION = /^@([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)(?:\(([\s\S]*)\))?$/
const IDENT = /^[A-Za-z_][\w-]*$/

export const REM_PX = 16

/** Classifies an unquoted attribute token (RULEBOOK §12.3). */
export function classifyToken(raw: string): Literal {
  if (raw === 'true' || raw === 'false') return { type: 'boolean', value: raw === 'true' }
  if (NUMBER.test(raw)) return { type: 'number', value: Number(raw), raw }
  let m = LENGTH.exec(raw)
  if (m) {
    const n = Number(m[1])
    return { type: 'length', px: m[2] === 'rem' ? n * REM_PX : n, raw }
  }
  m = DURATION.exec(raw)
  if (m) {
    const n = Number(m[1])
    return { type: 'duration', ms: m[2] === 's' ? n * 1000 : n, raw }
  }
  if (raw.startsWith('@')) return parseAction(raw)
  if (raw.startsWith('{')) {
    if (raw.endsWith('}')) return { type: 'expr', source: raw.slice(1, -1).trim() }
    return { type: 'invalid', raw, reason: 'The expression is not closed with `}`.' }
  }
  m = REF.exec(raw)
  if (m) return { type: 'ref', sigil: m[1] as '&' | '$', path: m[2] as string }
  const arrow = raw.indexOf('->')
  if (arrow > 0) {
    const from = classifyToken(raw.slice(0, arrow))
    const to = classifyToken(raw.slice(arrow + 2))
    const ok = (l: Literal) => l.type === 'number' || l.type === 'length'
    if (ok(from) && ok(to)) return { type: 'range', from, to, raw }
    return { type: 'invalid', raw, reason: 'Both ends of a range must be numbers or lengths, as in `2->4` or `250px->400px`.' }
  }
  if (IDENT.test(raw)) return { type: 'ident', value: raw }
  return { type: 'invalid', raw, reason: 'Unquoted values may only be numbers, lengths, durations, ranges, words or references.' }
}

export function parseAction(raw: string): Literal {
  const m = ACTION.exec(raw)
  if (!m) return { type: 'invalid', raw, reason: 'An action is `@name` or `@name(arguments)`.' }
  const name = m[1] as string
  if (m[2] === undefined) return { type: 'action', name, args: [], raw }
  const args: Literal[] = []
  for (const part of splitArgs(m[2])) {
    const lit = parseArg(part)
    if (lit.type === 'invalid') return { type: 'invalid', raw, reason: `Argument \`${part}\`: ${lit.reason}` }
    args.push(lit)
  }
  return { type: 'action', name, args, raw }
}

function parseArg(part: string): Literal {
  if (part === '') return { type: 'invalid', raw: part, reason: 'Empty argument.' }
  const q = part[0]
  if (q === '"' || q === "'") {
    const r = readString(part, 0, part.length)
    if (r.closed && r.end === part.length) return { type: 'string', value: r.value }
    return { type: 'invalid', raw: part, reason: 'The string is not closed.' }
  }
  const lit = classifyToken(part)
  if (lit.type === 'action') return { type: 'invalid', raw: part, reason: 'Actions cannot be arguments.' }
  return lit
}

/** Splits `a, "b, c", (d)` at top-level commas. Empty input gives no parts. */
export function splitArgs(inner: string): string[] {
  if (inner.trim() === '') return []
  const parts: string[] = []
  let depth = 0
  let start = 0
  let i = 0
  while (i < inner.length) {
    const c = inner[i]
    if (c === '"' || c === "'") {
      i = readString(inner, i, inner.length).end
      continue
    }
    if (c === '(' || c === '{' || c === '[') depth += 1
    else if (c === ')' || c === '}' || c === ']') depth -= 1
    else if (c === ',' && depth === 0) {
      parts.push(inner.slice(start, i).trim())
      start = i + 1
    }
    i += 1
  }
  parts.push(inner.slice(start).trim())
  return parts
}

/** Source form of a literal, for messages and for showing unresolved references (D22). */
export function literalSource(l: Literal): string {
  switch (l.type) {
    case 'string':
      return JSON.stringify(l.value)
    case 'ident':
      return l.value
    case 'number':
    case 'length':
    case 'duration':
    case 'range':
    case 'action':
    case 'invalid':
      return l.raw
    case 'boolean':
      return String(l.value)
    case 'ref':
      return l.sigil + l.path
    case 'expr':
      return `{${l.source}}`
    case 'json':
      return JSON.stringify(l.value)
  }
}
