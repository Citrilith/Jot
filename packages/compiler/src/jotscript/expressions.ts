import type { Span } from '../v05/diagnostics'
import type { Block, Expression, Named } from './syntax'
import { type Term, type Type, type Store, Types, copy, describe, equal, optional, problem, quoted, requireType, rustType } from './types'

export type Env = {
  vars: Map<string, Term>
  scope: 'initial' | 'derive' | 'fn' | 'action' | 'callback' | 'display'
  returns?: Type
  /** Initializers, including their nested callbacks, have no access to self. */
  initializing?: boolean
  pure?: boolean
  reads?: ReadBindings
  retry?: string
  /** Typed ancestor keys used by stateful component instances. */
  ownerKeys?: string[]
  /** Preserve bubbling when an enclosing boundary owns the loading design. */
  customLoading?: boolean
  /** Code generation on either side of a checked async suspension. */
  stage?: 'launch' | 'resume'
  changed?: Set<string>
}

export function local(env: Env, name: Named, type: Type, code = 'p_' + name.name): void {
  if (env.vars.has(name.name)) problem(name.at, `Duplicate binding \`${name.name}\`.`)
  env.vars.set(name.name, { type, code })
}

export function arity(at: Span, name: string, n: number, want: number): void {
  if (n !== want) problem(at, `${name} expects ${want} arguments. Received ${n}.`)
}

export function coerce(term: Term, expected: Type | undefined, at: Span): Term {
  if (!expected || equal(expected, term.type)) return term
  if (typeof expected !== 'string' && expected.kind === 'option' && equal(expected.item, term.type)) {
    return { type: expected, code: `Some(${term.code})` }
  }
  requireType(at, expected, term.type)
  return term
}

export function readPlace(type: Type, code: string): Term {
  if (type === 'String') return { type, code: copy(type, code), borrowed: `(${code}).as_str()` }
  return { type, code: copy(type, code) }
}

/** A render unit collects all its direct reads before deciding whether it
 * has enough values to continue. A dependent loader only runs on success. */
export class ReadBindings {
  private bindings = new Map<string, string>()
  private serial = 0
  private conditional = false
  // A loop can evaluate the same read many times. Cache its first actual
  // evaluation for this render unit, without moving it ahead of an empty loop.
  private cached = new Map<string,string>()
  constructor(private prefix: string, private optional = false, private parent?: ReadBindings,
    private iteration = false) {}
  get used() { return this.bindings.size > 0 || this.conditional }

  private get root(): ReadBindings { return this.parent?.root ?? this }

  branch(iteration = false): ReadBindings {
    return new ReadBindings(this.prefix + '_branch' + this.serial++, this.optional, this, this.iteration || iteration)
  }

  // A skipped fallback, conditional arm or Boolean operand must never start a
  // request. If its active arm suspends, leave this node or derived getter.
  inline(term: Term): Term {
    if (!this.bindings.size || !this.parent) return term
    for (let branch: ReadBindings | undefined = this.parent; branch; branch = branch.parent) {
      branch.conditional = true
    }
    const stop = `break 'read_${this.root.prefix}${this.optional ? ' None' : ''};`
    return { type: term.type, code: `{ ${this.guard(term.code, stop)} }` }
  }

  capture(method: string, type: Type): Term {
    if (!this.bindings.has(method)) this.bindings.set(method, this.prefix + '_' + this.bindings.size)
    const name = this.bindings.get(method)!
    if (!this.iteration) return readPlace(type, name)
    const root = this.root
    if (!root.cached.has(method)) root.cached.set(method, root.prefix + '_cache' + root.cached.size)
    return readPlace(type, '(*' + name + ')')
  }

  guard(body: string, otherwise = ''): string {
    if (this.bindings.size) {
      const vars = [...this.bindings.values()].map(name => 'Some(' + name + ')').join(',')
      const calls = [...this.bindings.keys()].map(path => {
        const read = path + '(reads, boundary)'
        return this.iteration ? `${this.root.cached.get(path)}.get_or_init(|| ${read})` : read
      }).join(',')
      body = `if let (${vars},) = (${calls},) { ${body} }${otherwise ? ' else { ' + otherwise + ' }' : ''}`
    }
    if (this.parent || !this.conditional) return body
    const declarations = [...this.cached.values()].map(id => `let ${id} = std::cell::OnceCell::new();`)
    return `'read_${this.prefix}: { ${declarations.join(' ')} ${body} }`
  }
}

function reactive(env: Env, method: string, type: Type, at: Span): Term {
  if (!env.reads) problem(at, 'Read a resource in markup, a derive or a loader. Pass the ready value to an action explicitly.')
  return env.reads.capture(method, type)
}

const grouped = (term: Term) => term.grouped ? term.code : `(${term.code})`

export function binary(op: string, left: Term, right: Term, at: Span): Term {
  const { type, code: x } = left
  const y = right.code
  requireType(at, type, right.type)
  const comparison = (): Term => ({ type: 'Bool', grouped: true, code: `(${grouped(left)} ${op} ${grouped(right)})` })
  if (type === 'String' && ['==', '!=', '<', '>', '<=', '>='].includes(op)) {
    const a = left.borrowed ?? `(${x}).as_str()`
    const b = right.borrowed ?? `(${y}).as_str()`
    return { type: 'Bool', grouped: true, code: `(${a} ${op} ${b})` }
  }
  if (['==', '!='].includes(op)) return comparison()
  if (op === '&&' || op === '||') {
    requireType(at, 'Bool', type)
    return comparison()
  }
  if (['<', '>', '<=', '>='].includes(op)) {
    if (type !== 'Int' && type !== 'Float' && type !== 'String') problem(at, 'Only numbers and strings support ordering.')
    return comparison()
  }
  if (type === 'String' && op === '+') return { type, code: `((${x}) + &(${y}))` }
  if (type === 'Int') {
    const operation = op === '+' ? 'wrapping_add' : op === '-' ? 'wrapping_sub' : op === '*' ? 'wrapping_mul' : undefined
    if (!operation) problem(at, 'Integer division needs explicit error handling.', 'Use div(a, b) with try or catch.')
    return { type, code: `(${x}).${operation}(${y})` }
  }
  if (type === 'Float' && ['+', '-', '*', '/'].includes(op)) return { type, code: `((${x}) ${op} (${y}))` }
  return problem(at, `Operator \`${op}\` cannot be applied to ${describe(type)}.`)
}

/** Generate typed Rust expressions. Actions and writes are statements, never display expressions. */
export abstract class Expressions {
  readonly cells = new Map<string, Term & { writable: boolean; at: Span; shared?: boolean; reactive?: boolean }>()
  readonly stores = new Map<string, Store>()
  protected receiver = 'self'
  constructor(readonly types: Types, private readonly sharedOwner = 'Self') {}
  abstract block(statements: Block, env: Env, at: Span, expected?: Type, returning?: boolean): Term
  protected abstract reference(name: string, at: Span): void

  expression(e: Expression, env: Env, expected?: Type): Term {
    const value = this.infer(e, env, expected)
    return coerce(value, expected, e.at)
  }

  private infer(e: Expression, env: Env, hint?: Type): Term {
    const { at } = e
    const compile = (expr: Expression, type?: Type) => this.expression(expr, env, type)
    switch (e.kind) {
      case 'number': {
        const n = Number(e.source)
        if (!Number.isFinite(n)) problem(at, 'Numeric literals must be finite.')
        if (/[.eE]/.test(e.source)) return { type: 'Float', code: e.source + '_f64' }
        if (n > 2147483647 || n < -2147483648) problem(at, 'Int values must fit in 32 bits.')
        return { type: 'Int', code: n + '_i32' }
      }
      case 'string': return { type: 'String', code: `String::from(${quoted(e.value)})`, borrowed: quoted(e.value) }
      case 'bool': return { type: 'Bool', code: String(e.value) }
      case 'null': {
        if (!hint || typeof hint === 'string' || hint.kind !== 'option') problem(at, 'Give null a nullable type such as String?.')
        return { type: hint, code: `None::<${rustType(hint.item)}>` }
      }
      case 'name': {
        const local = env.vars.get(e.name)
        if (local && e.sigil !== '&') return readPlace(local.type, local.code)
        if (e.sigil === '$') problem(at, `Unknown row binding \`$${e.name}\`.`)
        if (this.stores.has(e.name)) problem(at, 'Read a named store member instead of passing the entire store.')
        const cell = this.cells.get(e.name)
        if (!cell) problem(at, `Unknown value \`${e.name}\`.`)
        this.reference(e.name, at)
        if (!cell.shared && (env.initializing || env.scope === 'initial')) problem(at, 'State initializers must be self-contained.')
        if (env.scope === 'display' && e.sigil !== '&') problem(at, `Use \`&${e.name}\` for a value in markup.`)
        if (cell.reactive) return reactive(env, cell.code, cell.type, at)
        return cell.writable ? readPlace(cell.type, cell.code) : { type: cell.type, code: cell.code, borrowed: cell.borrowed }
      }
      case 'unary': {
        if (e.op === 'await') problem(at, 'Await a service in an async store action or await its result in an async screen action.')
        if (e.op === '-' && e.value.kind === 'number' && e.value.source === '2147483648') return { type: 'Int', code: 'i32::MIN' }
        const v = compile(e.value)
        if (e.op === 'try') {
          if (typeof v.type === 'string' || v.type.kind !== 'result') problem(at, 'try requires a Result.')
          const result = env.returns
          if (!result || typeof result === 'string' || result.kind !== 'result') problem(at, 'try requires a function or action returning Result.')
          requireType(at, result.error, v.type.error)
          return { type: v.type.ok, code: `(${v.code})?` }
        }
        if (e.op === '!') {
          requireType(at, 'Bool', v.type)
          return { type: 'Bool', code: `!(${v.code})` }
        }
        if (v.type === 'Int') return { type: 'Int', code: `(${v.code}).wrapping_neg()` }
        if (v.type === 'Float') return { type: 'Float', code: `-(${v.code})` }
        return problem(at, 'Negation requires a number.')
      }
      case 'binary': {
        const left = compile(e.left)
        const lazy = (expected?: Type, vars = env.vars) => {
          const reads = env.reads?.branch()
          const right = this.expression(e.right, { ...env, vars, reads }, expected)
          return reads?.inline(right) ?? right
        }
        if (e.op === '??' || e.op === 'catch') {
          const t = left.type
          const success = typeof t === 'string' ? undefined : e.op === '??' && t.kind === 'option' ? t.item
            : e.op === 'catch' && t.kind === 'result' ? t.ok : undefined
          if (!success) problem(at, e.op === '??' ? 'Use ?? with a nullable value.' : 'Use catch with a Result.')
          let fallback = '_'
          let vars = env.vars
          if (e.binding && e.binding.name !== '_' && typeof t !== 'string' && t.kind === 'result') {
            const variable = e.binding
            if (this.cells.has(variable.name) || this.stores.has(variable.name)) {
              problem(variable.at, 'A catch binding cannot shadow a cell or store.')
            }
            vars = new Map(env.vars)
            local({ ...env, vars },variable,t.error)
            fallback = `Err(p_${variable.name})`
          }
          const right = lazy(success,vars)
          const good = e.op === '??' ? 'Some' : 'Ok'
          return { type: success, code: `(match ${left.code} { ${good}(got) => got, ${fallback} => { ${right.code} } })` }
        }
        const right = e.op === '&&' || e.op === '||' ? lazy('Bool')
          : compile(e.right, e.right.kind === 'null' ? left.type : undefined)
        return binary(e.op, left, right, at)
      }
      case 'list': {
        let item = hint && typeof hint !== 'string' && hint.kind === 'list' ? hint.item : undefined
        const entries: string[] = []
        for (const x of e.items) {
          const v = compile(x, item)
          item ??= v.type
          entries.push(v.code)
        }
        if (!item) problem(at, 'An empty list needs an element type.', 'For example, state scores: Int[] = [].')
        return { type: { kind: 'list', item }, code: `vec![${entries.join(',')}]` }
      }
      case 'tuple': {
        if (!e.items.length) return { type: 'Unit', code: '()' }
        if (e.items.length > 12) problem(at, 'Use a record for values with more than 12 entries.')
        const items = e.items.map((v, i) => compile(v, hint && typeof hint !== 'string' && hint.kind === 'tuple' ? hint.items[i] : undefined))
        return { type: { kind: 'tuple', items: items.map(x => x.type) }, code: `(${items.map(x => x.code).join(',')})` }
      }
      case 'record': {
        const base = e.base ? compile(e.base) : undefined
        const record = base?.type ?? hint
        if (!record || typeof record === 'string' || record.kind !== 'record') problem(at, 'This record needs a type annotation or a base record.')
        const entries: string[] = []
        const seen = new Set<string>()
        for (const field of e.fields) {
          const type = record.fields.get(field.name)
          if (!type || seen.has(field.name)) problem(field.at, `Unknown or duplicate field \`${field.name}\` in ${record.name}.`)
          seen.add(field.name)
          entries.push(`v_${field.name}: ${compile(field.value, type).code}`)
        }
        if (base) entries.push('..' + base.code)
        else for (const [name, type] of record.fields) {
          if (seen.has(name)) continue
          if (typeof type === 'string' || type.kind !== 'option') problem(at, `Missing field \`${name}\` in ${record.name}.`)
          entries.push(`v_${name}: None`)
        }
        return { type: record, code: `${rustType(record)} { ${entries.join(',')} }` }
      }
      case 'member': {
        const store = this.storeRef(e.object, env)
        if (store) {
          if (e.optional) problem(at, 'A mounted store is always present.')
          const member = store.model.cells.get(e.field)
          if (!member || member.shared) problem(at, `Unknown store value \`${store.declaration.name}.${e.field}\`.`)
          this.reference(store.declaration.name + '.' + e.field, at)
          const owner = 'self.store_' + store.declaration.name
          if (member.reactive) return reactive(env, owner + '.get_' + e.field, member.type, at)
          if (member.writable) return readPlace(member.type, owner + '.v_' + e.field)
          return { type: member.type, code: owner + '.get_' + e.field + '()' }
        }
        const parent = compile(e.object)
        if (!e.optional) return this.field(parent, e.field, at)
        if (typeof parent.type === 'string' || parent.type.kind !== 'option') problem(at, 'Optional access requires a nullable value.')
        const field = this.field({ type: parent.type.item, code: 'inner' }, e.field, at)
        const op = typeof field.type !== 'string' && field.type.kind === 'option' ? 'and_then' : 'map'
        return { type: optional(field.type), code: `(${parent.code}).${op}(|inner| ${field.code})` }
      }
      case 'call':
        if (e.fn.kind === 'name') return this.call(e.fn.name, e.args, env, e.fn.at, hint)
        if (e.fn.kind === 'member' && !e.fn.optional) {
          const store = this.storeRef(e.fn.object, env)
          if (store) return this.storeCall(store, e.fn.field, e.args, env, at)
          return this.method(compile(e.fn.object), e.fn.field, e.args, env, at, hint)
        }
        return problem(at, 'Call a named function or collection operation.')
      case 'lambda': return problem(at, 'Use a callback with a collection operation.')
      case 'block': return this.block(e.body, { ...env, vars: new Map(env.vars) }, at, hint)
      case 'if': {
        const test = compile(e.test, 'Bool')
        const arm = (body: Block, expected?: Type) => {
          const reads = env.reads?.branch()
          const term = this.block(body, { ...env, vars: new Map(env.vars), reads }, at, expected)
          return reads?.inline(term) ?? term
        }
        const yes = arm(e.then, e.otherwise ? hint : 'Unit')
        const no = e.otherwise ? arm(e.otherwise, yes.type) : undefined
        return { type: yes.type, code: `if ${test.code} { ${yes.code} }${no ? ' else { ' + no.code + ' }' : ''}` }
      }
    }
  }

  private storeRef(e: Expression, env: Env) {
    if (e.kind !== 'name' || e.sigil === '$' || !e.sigil && env.vars.has(e.name)) return
    const store = this.stores.get(e.name)
    if (!store) return
    if (env.scope === 'display' && !e.sigil) problem(e.at, `Use \`&${e.name}\` in markup.`)
    if (env.scope === 'initial' || env.initializing) problem(e.at, 'State initializers cannot depend on a store.')
    if (env.scope === 'fn' || env.pure) problem(e.at, 'Pass the store value to a pure function as an argument.')
    return store
  }

  private storeCall(store: Store, member: string, args: Expression[], env: Env, at: Span): Term {
    const name = store.declaration.name + '.' + member
    const fn = this.types.signatures.get(name)
    if (!fn?.result || fn.kind !== 'action') problem(at, `Unknown store action \`${name}\`.`)
    if (fn.async) problem(at, 'Await this store action in an async action or attach it directly to a control.')
    if (env.scope !== 'action') problem(at, 'Only an action can call a store action.')
    this.reference(name, at)
    arity(at, name, args.length, fn.params.length)
    // Evaluate arguments before borrowing the store so reads observe any earlier writes.
    const bindings = fn.params.map((p, i) => `let input_arg_${i} = ${this.expression(args[i]!, env, p.type).code};`)
    const inputs = fn.params.map((_, i) => 'input_arg_' + i).join(',')
    return { type: fn.result, code: `{ ${bindings.join(' ')} self.store_${store.declaration.name}.act_${member}(${inputs}) }` }
  }

  field(parent: Term, name: string, at: Span): Term {
    const { type, code } = parent
    if (type === 'String') {
      const units: Record<string, string> = {
        length: `jotkit::length(&(${code}))`,
        codePoints: `((${code}).chars().count() as i32)`,
        byteLength: `((${code}).len() as i32)`,
        utf16Length: `((${code}).encode_utf16().count() as i32)`,
      }
      if (Object.hasOwn(units, name)) return { type: 'Int', code: units[name]! }
    } else if (typeof type !== 'string') {
      if (type.kind === 'list' && name === 'length') return { type: 'Int', code: `((${code}).len() as i32)` }
      if (type.kind === 'tuple' && /^\d+$/.test(name) && type.items[Number(name)]) return { type: type.items[Number(name)]!, code: `(${code}).${Number(name)}` }
      if (type.kind === 'record' && type.fields.has(name)) return { type: type.fields.get(name)!, code: `(${code}).v_${name}` }
    }
    return problem(at, `${describe(type)} has no field \`${name}\`.`)
  }

  private call(name: string, args: Expression[], env: Env, at: Span, hint?: Type): Term {
    const arg = (i: number, type?: Type) => this.expression(args[i]!, env, type)
    if (name === 'toString') {
      arity(at, name, args.length, 1)
      const v = arg(0)
      if (typeof v.type !== 'string' || v.type === 'Unit') problem(at, 'toString requires a scalar.')
      return { type: 'String', code: `(${v.code}).to_string()` }
    }
    if (name === 'Some') {
      arity(at, name, args.length, 1)
      const v = arg(0)
      return { type: { kind: 'option', item: v.type }, code: `Some(${v.code})` }
    }
    if (name === 'Ok' || name === 'Err') {
      arity(at, name, args.length, 1)
      if (!hint || typeof hint === 'string' || hint.kind !== 'result') problem(at, 'Ok and Err require a known Result type.')
      const value = arg(0, name === 'Ok' ? hint.ok : hint.error)
      return { type: hint, code: `${name}(${value.code})` }
    }
    if (name === 'div' || name === 'rem') {
      arity(at, name, args.length, 2)
      const op = name === 'div' ? 'checked_div' : 'checked_rem'
      return { type: { kind: 'result', ok: 'Int', error: 'String' },
        code: `(${arg(0, 'Int').code}).${op}(${arg(1, 'Int').code}).ok_or_else(|| String::from("Invalid integer division"))` }
    }
    const fn = this.types.signatures.get(name)
    if (!fn) problem(at, `Unknown function \`${name}\`.`)
    if (fn.kind === 'action') problem(at, 'An action cannot be used as a pure expression.')
    this.reference(name, at)
    if (!fn.result) problem(at, `Declare a return type on \`${name}\` before calling it here.`)
    if (!fn.shared && (env.initializing || env.scope === 'initial')) problem(at, 'State initializers cannot call a model method.')
    arity(at, name, args.length, fn.params.length)
    const values = fn.params.map((p, i) => arg(i, p.type).code)
    const target = fn.shared ? this.sharedOwner + '::' + fn.shared : this.receiver + '.fn_' + name
    return { type: fn.result, code: `${target}(${values.join(',')})` }
  }

  private method(value: Term, name: string, args: Expression[], env: Env, at: Span, hint?: Type): Term {
    const list = value.type
    if (list === 'String') {
      const text = `(${value.code})`
      const arg = (i: number) => this.expression(args[i]!, env, 'String').code
      if (name === 'trim' || name === 'toUpperCase' || name === 'toLowerCase') {
        arity(at, name, args.length, 0)
        const op = name === 'trim' ? 'trim().to_owned()' : name === 'toUpperCase' ? 'to_uppercase()' : 'to_lowercase()'
        return { type: 'String', code: `${text}.${op}` }
      }
      if (name === 'contains' || name === 'startsWith' || name === 'endsWith') {
        arity(at, name, args.length, 1)
        const op = name === 'contains' ? 'contains' : name === 'startsWith' ? 'starts_with' : 'ends_with'
        return { type: 'Bool', code: `${text}.${op}((${arg(0)}).as_str())` }
      }
      if (name === 'replaceAll') {
        arity(at, name, args.length, 2)
        return { type: 'String', code: `${text}.replace((${arg(0)}).as_str(), &(${arg(1)}))` }
      }
      if (name === 'split') {
        arity(at, name, args.length, 1)
        return { type: { kind: 'list', item: 'String' }, code: `${text}.split((${arg(0)}).as_str()).map(str::to_owned).collect::<Vec<_>>()` }
      }
    }
    if (typeof list === 'string' || list.kind !== 'list') problem(at, `${describe(list)} does not support \`${name}()\`.`)
    const arg = (i: number, type?: Type) => this.expression(args[i]!, env, type)
    const seq = `(${value.code})`
    if (name === 'get' || name === 'last') {
      arity(at, name, args.length, name === 'get' ? 1 : 0)
      const method = name === 'get' ? `get((${arg(0, 'Int').code}) as usize)` : 'last()'
      return { type: { kind: 'option', item: list.item }, code: `${seq}.${method}.cloned()` }
    }
    if (name === 'reverse') {
      arity(at, name, args.length, 0)
      return { type: list, code: `${seq}.into_iter().rev().collect::<Vec<_>>()` }
    }
    if (name === 'join') {
      arity(at, name, args.length, 1)
      requireType(at, 'String', list.item)
      return { type: 'String', code: `${seq}.join(&(${arg(0, 'String').code}))` }
    }
    if (name === 'append') {
      arity(at, name, args.length, 1)
      return { type: list, code: `{ let mut xs = ${seq}; xs.push(${arg(0, list.item).code}); xs }` }
    }
    if (name === 'take' || name === 'skip') {
      arity(at, name, args.length, 1)
      return { type: list, code: `${seq}.into_iter().${name}((${arg(0, 'Int').code}).max(0) as usize).collect::<Vec<_>>()` }
    }
    if (!['map', 'filter', 'reduce', 'some', 'every'].includes(name)) problem(at, `Unknown list operation \`${name}\`.`)
    const reduce = name === 'reduce'
    arity(at, name, args.length, reduce ? 2 : 1)
    const f = args[0]!
    if (f.kind !== 'lambda') problem(at, `${name} expects a callback.`)
    const initial = reduce ? arg(1) : undefined
    const params: Type[] = initial ? [initial.type, list.item] : [list.item]
    const indexed = name === 'map' && f.parameters.length === 2
    if (indexed) params.push('Int')
    arity(f.at, 'Callback', f.parameters.length, params.length)
    const inner: Env = {
      scope: 'callback', vars: new Map(env.vars), reads: env.reads?.branch(true),
      initializing: env.initializing || env.scope === 'initial',
      pure: env.pure || env.scope === 'fn',
    }
    const names = f.parameters.map((param, i) => {
      const id = 'p_' + param.name
      const source = name === 'filter' ? '(*' + id + ')' : indexed && i === 1 ? '(' + id + ' as i32)' : id
      local(inner, param, params[i]!, source)
      return id
    })
    const mapType = hint && typeof hint !== 'string' && hint.kind === 'list' ? hint.item : undefined
    const output = this.expression(f.body, inner, name === 'map' ? mapType : initial?.type ?? 'Bool')
    const bindings = indexed ? `(${names[1]}, ${names[0]})` : names.join(',')
    const iter = seq + '.into_iter()' + (indexed ? '.enumerate()' : '')
    if (inner.reads?.used) {
      // A pending read must leave the enclosing render unit. Rust closures
      // cannot break out of that unit, so use a loop for reactive callbacks.
      const evaluate = inner.reads.inline(output).code
      const loop = (type: Type, start: string, pattern: string, step: string): Term => ({
        type, code: `{ let items = ${iter}; let mut result = ${start};
          for ${pattern} in items { ${step} } result }`,
      })
      if (initial) return loop(initial.type, initial.code, names[1]!, `let ${names[0]} = result; result = ${evaluate};`)
      if (name === 'map') return loop({kind:'list',item:output.type}, 'Vec::new()', bindings, `result.push(${evaluate});`)
      if (name === 'filter') return loop(list, 'Vec::new()', 'item',
        `let ${bindings} = &item; if ${evaluate} { result.push(item); }`)
      const every = name === 'every'
      return loop('Bool', String(every), bindings, `if (${evaluate}) != ${every} { result = ${!every}; break; }`)
    }
    const callback = `|${bindings}| { ${output.code} }`
    if (initial) return { type: initial.type, code: `${iter}.fold(${initial.code}, ${callback})` }
    if (name === 'some' || name === 'every') return { type: 'Bool', code: `${iter}.${name === 'some' ? 'any' : 'all'}(${callback})` }
    return { type: name === 'map' ? { kind: 'list', item: output.type } : list,
      code: `${iter}.${name}(${callback}).collect::<Vec<_>>()` }
  }
}
