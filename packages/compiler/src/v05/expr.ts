/**
 * Expressions inside `{…}`, `~ if (…)` and `~ for (…)` (RULEBOOK §17, D36).
 *
 * The 0.6 template profile adds numeric arithmetic and null defaults.
 * Both editions use a closed grammar. Neither evaluates host code.
 */
import type { Edition } from './source'

export type Scalar = string | number | boolean | null

export type Expr =
  | { kind: 'lit'; value: Scalar }
  | { kind: 'ref'; sigil: '&' | '$'; path: string[] }
  | { kind: 'not'; operand: Expr }
  | { kind: 'binary'; op: BinaryOp; left: Expr; right: Expr }
  | { kind: 'cond'; test: Expr; then: Expr; else: Expr }

export type BinaryOp = '&&' | '||' | '==' | '!=' | '<' | '<=' | '>' | '>=' | '??' | '+' | '-' | '*' | '/' | '%'

export type ParseResult = { ok: true; expr: Expr } | { ok: false; message: string; hint?: string }

/** A reference path: a name, then `.name` or `.0` segments. */
export const REF_PATH = /^[A-Za-z_]\w*(?:\.(?:[A-Za-z_]\w*|\d+))*$/

export function splitPath(path: string): string[] {
  return path.split('.')
}

/** Every reference in an expression, for scope checks. */
export function refsOf(e: Expr, out: Extract<Expr, { kind: 'ref' }>[] = []): Extract<Expr, { kind: 'ref' }>[] {
  switch (e.kind) {
    case 'ref':
      out.push(e)
      break
    case 'not':
      refsOf(e.operand, out)
      break
    case 'binary':
      refsOf(e.left, out)
      refsOf(e.right, out)
      break
    case 'cond':
      refsOf(e.test, out)
      refsOf(e.then, out)
      refsOf(e.else, out)
      break
    case 'lit':
      break
  }
  return out
}

type Token =
  | { t: 'op'; v: string }
  | { t: 'lit'; v: Scalar }
  | { t: 'ref'; sigil: '&' | '$'; path: string }
  | { t: 'end' }

class ExprError extends Error {
  constructor(
    message: string,
    readonly hint?: string,
  ) {
    super(message)
  }
}

function tokenize(src: string, edition: Edition): Token[] {
  const out: Token[] = []
  let i = 0
  while (i < src.length) {
    const c = src[i] as string
    if (c === ' ' || c === '\t' || c === '\n') {
      i += 1
      continue
    }
    const two = src.slice(i, i + 2)
    const three = src.slice(i, i + 3)
    if (three === '===' || three === '!==' || two === '=>') {
      throw new ExprError(`\`${two === '=>' ? two : three}\` is not an operator in JOTL.`, 'Use `==` and `!=`; comparisons are always strict.')
    }
    if (['&&', '||', '==', '!=', '<=', '>='].includes(two) || (edition === '0.6' && two === '??')) {
      out.push({ t: 'op', v: two })
      i += 2
      continue
    }
    if ('!<>?:()'.includes(c)) {
      out.push({ t: 'op', v: c })
      i += 1
      continue
    }
    if (c === '=') throw new ExprError('`=` is not an operator in JOTL.', 'Compare with `==`.')
    if ('+-*/%'.includes(c) && !(c === '-' && /\d/.test(src[i + 1] ?? '') && expectsOperand(out))) {
      if (edition === '0.6') {
        out.push({ t: 'op', v: c })
        i += 1
        continue
      }
      throw new ExprError(`Arithmetic (\`${c}\`) is not supported in expressions.`, 'Compute the value in the server’s data loader and reference it (D36).')
    }
    if (c === '"' || c === "'") {
      let value = ''
      let j = i + 1
      let closed = false
      while (j < src.length) {
        const d = src[j] as string
        if (d === c) {
          closed = true
          break
        }
        if (d === '\\' && j + 1 < src.length) {
          const n = src[j + 1] as string
          value += n === 'n' ? '\n' : n === 't' ? '\t' : n
          j += 2
          continue
        }
        value += d
        j += 1
      }
      if (!closed) throw new ExprError('The string is not closed.', `Add the closing ${c}.`)
      out.push({ t: 'lit', v: value })
      i = j + 1
      continue
    }
    const num = /^-?(?:\d+(?:\.\d+)?|\.\d+)/.exec(src.slice(i))
    if (num) {
      if (edition === '0.6' && !Number.isFinite(Number(num[0]))) throw new ExprError('Numeric literals must be finite.')
      out.push({ t: 'lit', v: Number(num[0]) })
      i += num[0].length
      continue
    }
    if (c === '&' || c === '$') {
      const m = /^[A-Za-z_]\w*(?:\.(?:[A-Za-z_]\w*|\d+))*/.exec(src.slice(i + 1))
      if (!m) throw new ExprError(`\`${c}\` must be followed by a name, as in \`${c}name\`.`)
      out.push({ t: 'ref', sigil: c, path: m[0] })
      i += 1 + m[0].length
      continue
    }
    if (c === '@') throw new ExprError('Actions cannot be used in expressions.', 'Actions go in `on.*` attributes.')
    const word = /^[A-Za-z_]\w*/.exec(src.slice(i))
    if (word) {
      const w = word[0]
      if (w === 'true' || w === 'false') out.push({ t: 'lit', v: w === 'true' })
      else if (w === 'null') out.push({ t: 'lit', v: null })
      else {
        const after = src.slice(i + w.length).trimStart()
        if (after.startsWith('(')) throw new ExprError(`Function calls (\`${w}(…)\`) are not supported in expressions.`, 'Format values in the server’s data loader (D36).')
        throw new ExprError(`\`${w}\` is not a reference.`, `Write \`&${w}\` for data or \`$${w}\` for a loop variable.`)
      }
      i += w.length
      continue
    }
    throw new ExprError(`Unexpected \`${c}\` in the expression.`)
  }
  out.push({ t: 'end' })
  return out
}

function expectsOperand(tokens: Token[]): boolean {
  const last = tokens[tokens.length - 1]
  return last === undefined || (last.t === 'op' && last.v !== ')')
}

/** Parses an expression's source (the text inside `{…}` or `(…)`). */
export function parseExpr(source: string, edition: Edition = '0.5'): ParseResult {
  try {
    if (source.trim() === '') return { ok: false, message: 'The expression is empty.' }
    const tokens = tokenize(source, edition)
    if (edition === '0.6' && tokens.length > 1025) throw new ExprError('Expression exceeds the limit of 1024 tokens.', 'Split the computation into smaller values.')
    const p = new ExprParser(tokens)
    const expr = p.ternary()
    p.expectEnd()
    return { ok: true, expr }
  } catch (e) {
    if (e instanceof ExprError) return e.hint ? { ok: false, message: e.message, hint: e.hint } : { ok: false, message: e.message }
    throw e
  }
}

class ExprParser {
  private i = 0
  constructor(private readonly tokens: Token[]) {}

  private peek(): Token {
    return this.tokens[this.i] as Token
  }

  private isOp(v: string): boolean {
    const t = this.peek()
    return t.t === 'op' && t.v === v
  }

  private take(v: string): void {
    if (!this.isOp(v)) throw new ExprError(`Expected \`${v}\`${this.describe()}.`)
    this.i += 1
  }

  private describe(): string {
    const t = this.peek()
    if (t.t === 'end') return ' at the end'
    if (t.t === 'op') return ` before \`${t.v}\``
    if (t.t === 'ref') return ` before \`${t.sigil}${t.path}\``
    return ` before \`${JSON.stringify(t.v)}\``
  }

  expectEnd(): void {
    if (this.peek().t !== 'end') throw new ExprError(`Unexpected ${this.describeToken()} in the expression.`, 'Join conditions with `&&` or `||`.')
  }

  private describeToken(): string {
    const t = this.peek()
    if (t.t === 'op') return `\`${t.v}\``
    if (t.t === 'ref') return `\`${t.sigil}${t.path}\``
    if (t.t === 'lit') return `\`${JSON.stringify(t.v)}\``
    return 'end'
  }

  ternary(): Expr {
    const test = this.coalesce()
    if (!this.isOp('?')) return test
    this.i += 1
    const then = this.ternary()
    this.take(':')
    const otherwise = this.ternary()
    return { kind: 'cond', test, then, else: otherwise }
  }

  private coalesce(): Expr {
    let left = this.or()
    while (this.isOp('??')) {
      this.i += 1
      left = { kind: 'binary', op: '??', left, right: this.or() }
    }
    return left
  }

  private or(): Expr {
    let left = this.and()
    while (this.isOp('||')) {
      this.i += 1
      left = { kind: 'binary', op: '||', left, right: this.and() }
    }
    return left
  }

  private and(): Expr {
    let left = this.compare()
    while (this.isOp('&&')) {
      this.i += 1
      left = { kind: 'binary', op: '&&', left, right: this.compare() }
    }
    return left
  }

  private compare(): Expr {
    const left = this.additive()
    const t = this.peek()
    if (t.t === 'op' && ['==', '!=', '<', '<=', '>', '>='].includes(t.v)) {
      this.i += 1
      const right = this.additive()
      const n = this.peek()
      if (n.t === 'op' && ['==', '!=', '<', '<=', '>', '>='].includes(n.v)) {
        throw new ExprError('Comparisons cannot be chained.', 'Join them with `&&`, as in `&a < &b && &b < &c`.')
      }
      return { kind: 'binary', op: t.v as BinaryOp, left, right }
    }
    return left
  }

  private additive(): Expr {
    let left = this.multiplicative()
    while (this.isOp('+') || this.isOp('-')) {
      const op = this.isOp('+') ? '+' : '-'
      this.i += 1
      left = { kind: 'binary', op, left, right: this.multiplicative() }
    }
    return left
  }

  private multiplicative(): Expr {
    let left = this.unary()
    while (this.isOp('*') || this.isOp('/') || this.isOp('%')) {
      const op = this.isOp('*') ? '*' : this.isOp('/') ? '/' : '%'
      this.i += 1
      left = { kind: 'binary', op, left, right: this.unary() }
    }
    return left
  }

  private unary(): Expr {
    if (this.isOp('-')) {
      this.i += 1
      return { kind: 'binary', op: '*', left: { kind: 'lit', value: -1 }, right: this.unary() }
    }
    if (this.isOp('!')) {
      this.i += 1
      return { kind: 'not', operand: this.unary() }
    }
    return this.primary()
  }

  private primary(): Expr {
    const t = this.peek()
    if (t.t === 'op' && t.v === '(') {
      this.i += 1
      const e = this.ternary()
      this.take(')')
      return e
    }
    if (t.t === 'lit') {
      this.i += 1
      return { kind: 'lit', value: t.v }
    }
    if (t.t === 'ref') {
      this.i += 1
      return { kind: 'ref', sigil: t.sigil, path: splitPath(t.path) }
    }
    throw new ExprError(t.t === 'end' ? 'The expression ends too early.' : `Unexpected ${this.describeToken()} in the expression.`)
  }
}

// ── evaluation ────────────────────────────────────────────────────────

/** What a reference resolves against: the data object and the loop variables in scope. */
export interface Scope {
  data: unknown
  locals: ReadonlyMap<string, unknown>
}

export type Lookup = { ok: true; value: unknown } | { ok: false; message: string; hint?: string }

/**
 * Reads `&a.b.0` or `$item.name`. Only own properties are visible; `length`
 * works on lists and strings. A missing key is an error (D33).
 */
export function lookup(scope: Scope, sigil: '&' | '$', path: readonly string[], edition: Edition = '0.5'): Lookup {
  const shown = `${sigil}${path.join('.')}`
  const [head, ...rest] = path as [string, ...string[]]
  let value: unknown
  if (sigil === '$') {
    if (!scope.locals.has(head)) return { ok: false, message: `\`$${head}\` is not a loop variable here.`, hint: edition === '0.6' ? 'Declare it with `~> for (&list as $name):`.' : 'Declare it with `~ for (&list as $name):`.' }
    value = scope.locals.get(head)
  } else {
    const r = step(scope.data, head, edition)
    if (!r.ok) return notFound(shown, head, scope.data, 'the data')
    value = r.value
  }
  let at = `${sigil}${head}`
  for (const seg of rest) {
    const r = step(value, seg, edition)
    if (!r.ok) return notFound(shown, seg, value, `\`${at}\``)
    value = r.value
    at += `.${seg}`
  }
  return { ok: true, value }
}

let segmenter: Intl.Segmenter | undefined

/** Count user-perceived characters without allocating an array of all segments. */
export function graphemeLength(text: string): number {
  segmenter ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  let count = 0
  for (const _ of segmenter.segment(text)) count += 1
  return count
}

function step(value: unknown, seg: string, edition: Edition): { ok: true; value: unknown } | { ok: false } {
  if (Array.isArray(value)) {
    if (seg === 'length') return { ok: true, value: value.length }
    if (/^\d+$/.test(seg)) {
      const i = Number(seg)
      return i < value.length ? { ok: true, value: value[i] } : { ok: false }
    }
    return { ok: false }
  }
  if (typeof value === 'string') {
    if (edition === '0.6') {
      if (seg === 'length') return { ok: true, value: graphemeLength(value) }
      if (seg === 'codePoints') return { ok: true, value: Array.from(value).length }
      if (seg === 'utf16Length') return { ok: true, value: value.length }
      if (seg === 'byteLength') return { ok: true, value: new TextEncoder().encode(value).length }
    }
    return seg === 'length' ? { ok: true, value: value.length } : { ok: false }
  }
  if (value !== null && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, seg)) {
    return { ok: true, value: (value as Record<string, unknown>)[seg] }
  }
  return { ok: false }
}

function notFound(shown: string, seg: string, container: unknown, where: string): Lookup {
  if (container === null || container === undefined) {
    return { ok: false, message: `\`${shown}\` cannot be read: ${where} is null.` }
  }
  if (Array.isArray(container)) {
    return { ok: false, message: `\`${shown}\` is not in the data: ${where} ${container.length === 0 ? 'is an empty list' : `has ${container.length} item${container.length === 1 ? '' : 's'}`}.`, hint: 'Lists take a number (`.0`) or `.length`.' }
  }
  if (typeof container !== 'object') {
    return { ok: false, message: `\`${shown}\` is not in the data: ${where} is ${typeof container === 'string' ? 'text' : `a ${typeof container}`}.` }
  }
  const keys = Object.keys(container as object)
  const guess = closestKey(seg, keys)
  return {
    ok: false,
    message: `\`${shown}\` is not in the data.`,
    hint: guess ? `Did you mean \`${guess}\`?` : keys.length ? `${capital(where)} has ${keys.slice(0, 8).map((k) => `\`${k}\``).join(', ')}${keys.length > 8 ? ', …' : ''}.` : `${capital(where)} is empty.`,
  }
}

function capital(s: string): string {
  return s.startsWith('`') ? s : s[0]!.toUpperCase() + s.slice(1)
}

function closestKey(name: string, keys: string[]): string | undefined {
  let best: string | undefined
  let bestD = Infinity
  for (const k of keys) {
    const d = distance(name.toLowerCase(), k.toLowerCase())
    if (d < bestD) {
      bestD = d
      best = k
    }
  }
  return best !== undefined && bestD <= Math.max(1, Math.floor(name.length / 3)) ? best : undefined
}

/** Edit distance where swapping two neighbouring letters counts as one edit. */
function distance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)))
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      const row = d[i] as number[]
      const up = d[i - 1] as number[]
      row[j] = Math.min((up[j] as number) + 1, (row[j - 1] as number) + 1, (up[j - 1] as number) + (a[i - 1] === b[j - 1] ? 0 : 1))
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        row[j] = Math.min(row[j] as number, ((d[i - 2] as number[])[j - 2] as number) + 1)
      }
    }
  }
  return (d[a.length] as number[])[b.length] as number
}

export type EvalResult = { ok: true; value: unknown } | { ok: false; message: string; hint?: string }

/** Truthiness (D36): false, null, 0, "" and an empty list are false. */
export function truthy(v: unknown): boolean {
  if (Array.isArray(v)) return v.length > 0
  return v !== false && v !== null && v !== undefined && v !== 0 && v !== ''
}

export function condition(value: unknown, edition: Edition): { ok: true; value: boolean } | Extract<EvalResult, { ok: false }> {
  if (edition === '0.5') return { ok: true, value: truthy(value) }
  return typeof value === 'boolean' ? { ok: true, value } : {
    ok: false, message: `A condition needs Bool. Received ${kindOf(value)}.`,
    hint: 'Compare explicitly, for example `&items.length > 0`. Use `??` to handle null.',
  }
}

function arithmetic(op: string, a: unknown, b: unknown): EvalResult {
  if (typeof a !== 'number' || typeof b !== 'number' || !Number.isFinite(a) || !Number.isFinite(b)) {
    return { ok: false, message: `The operator \`${op}\` requires two finite numbers.` }
  }
  if ((op === '/' || op === '%') && b === 0) return { ok: false, message: 'Division or remainder by zero.' }
  const value = op === '+' ? a + b : op === '-' ? a - b : op === '*' ? a * b : op === '/' ? a / b : a % b
  return Number.isFinite(value) ? { ok: true, value } : { ok: false, message: 'Arithmetic result is outside the finite numeric range.' }
}

export function evaluate(e: Expr, scope: Scope, edition: Edition = '0.5'): EvalResult {
  switch (e.kind) {
    case 'lit':
      return { ok: true, value: e.value }
    case 'ref':
      return lookup(scope, e.sigil, e.path, edition)
    case 'not': {
      const r = evaluate(e.operand, scope, edition)
      if (!r.ok) return r
      const c = condition(r.value, edition)
      return c.ok ? { ok: true, value: !c.value } : c
    }
    case 'cond': {
      const t = evaluate(e.test, scope, edition)
      if (!t.ok) return t
      const c = condition(t.value, edition)
      return c.ok ? evaluate(c.value ? e.then : e.else, scope, edition) : c
    }
    case 'binary': {
      const l = evaluate(e.left, scope, edition)
      if (!l.ok) return l
      if (e.op === '??') return l.value === null ? evaluate(e.right, scope, edition) : l
      if (e.op === '&&' || e.op === '||') {
        const c = condition(l.value, edition)
        if (!c.ok) return c
        if (e.op === '&&' ? !c.value : c.value) return l
        const r = evaluate(e.right, scope, edition)
        return r.ok && edition === '0.6' ? condition(r.value, edition) : r
      }
      const r = evaluate(e.right, scope, edition)
      if (!r.ok) return r
      switch (e.op) {
        case '+': case '-': case '*': case '/': case '%':
          return arithmetic(e.op, l.value, r.value)
        case '==':
          return { ok: true, value: same(l.value, r.value) }
        case '!=':
          return { ok: true, value: !same(l.value, r.value) }
        default: {
          const a = l.value
          const b = r.value
          const bothNumbers = typeof a === 'number' && typeof b === 'number'
          const bothStrings = typeof a === 'string' && typeof b === 'string'
          if (!bothNumbers && !bothStrings) {
            return { ok: false, message: `\`${e.op}\` compares two numbers or two texts, not ${kindOf(a)} and ${kindOf(b)}.`, hint: 'Give the data loader’s values the same kind (D36).' }
          }
          const x = a as number | string
          const y = b as number | string
          const v = e.op === '<' ? x < y : e.op === '<=' ? x <= y : e.op === '>' ? x > y : x >= y
          return { ok: true, value: v }
        }
      }
    }
  }
}

function same(a: unknown, b: unknown): boolean {
  if (a === undefined) a = null
  if (b === undefined) b = null
  return a === b
}

export function kindOf(v: unknown): string {
  if (v === null || v === undefined) return 'null'
  if (Array.isArray(v)) return 'a list'
  if (typeof v === 'object') return 'an object'
  if (typeof v === 'string') return 'text'
  return `a ${typeof v}`
}
