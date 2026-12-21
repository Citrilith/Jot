import { LocalSite, localRender } from './locals'
import type { Span } from '../v05/diagnostics'
import { asyncDispatch, launchArm, screenWrite, storeWrite } from './async'
import type { Declarations } from '../v06/declarations'
import { ScriptError } from './syntax'
import type { Block, Callable, Cell, Declaration, Expression, Named, ResourceDecl, StoreDecl } from './syntax'
import { type Env, Expressions, ReadBindings, arity, binary, coerce, local, readPlace } from './expressions'
import { type Term, type Type, type Imports, type Store, type Service, type RecordType, Types, boundary, copy, equal, problem, quoted, requireType, rustType } from './types'
import { type HostInputs, inputMethods, inputRecords, inputRust, objectGuard, shape } from './inputs'

const UNIT: Term = { type: 'Unit', code: '()' }
const SERIALIZABLE = '#[derive(Debug,Clone,PartialEq,jotkit::serde::Serialize,jotkit::serde::Deserialize)]\n#[serde(crate="jotkit::serde",deny_unknown_fields)]'

// Only primitive literal defaults have exactly the same value as Rust's Default.
// In particular, an explicitly present zero in a nullable field is Some(0).
function defaultLiteral(type: Type, value: Expression): boolean {
  if (typeof type !== 'string') {
    return type.kind === 'option' && value.kind === 'null' ||
      type.kind === 'list' && value.kind === 'list' && !value.items.length
  }
  if (type === 'String') return value.kind === 'string' && value.value === ''
  if (type === 'Bool') return value.kind === 'bool' && !value.value
  return (type === 'Int' || type === 'Float') && value.kind === 'number' && Number(value.source) === 0
}

interface ModelOptions {
  module?: string
  inStore?: StoreDecl
  types?: Types
  inputs?: HostInputs
  local?: { id: number; props: Map<string, Type>; at: Span }
}

/** Checked script and its native methods. Rust identifiers always have compiler-owned prefixes. */
export class ScriptModel extends Expressions {
  readonly site?: LocalSite
  private inputTypes?: ReturnType<typeof inputRecords>
  private replyTypes = new Set<RecordType>()
  private fields: string[] = []
  private defaults: string[] = []
  private deriveDefault = true
  private methods: string[] = []
  private commands: string[] = []
  private wireTargets = new Map<string, { id?: Type; draft?: RecordType }>()
  private writePlans = new Map<string, string>()
  private saves = new Map<string, ReturnType<typeof screenWrite>>()
  private bindings: string[] = []
  private validators = new Map<string, { name:string; context?:string }>()
  private references = new Map<string, Map<string, Span>>()
  private current?: Map<string, Span>
  /** Resolved service operations. A write's destination is not a read of that resource. */
  readonly operations = new Map<string, { service: Service; operation: string; resource: string }>()
  readonly declarations: Declarations = { props: new Map(), actions: new Map() }

  constructor(readonly items: Declaration[], readonly imports: Imports = new Map(), private readonly options: ModelOptions = {}) {
    super(options.types ?? new Types(items, imports, options.module), options.inStore || options.local ? 'Screen' : 'Self')
    const { inputs, local } = options
    if (local) {
      for (const [name, type] of local.props) {
        this.cells.set(name, { ...readPlace(type, 'self.p_' + name), at: local.at, writable:false })
        this.declarations.props.set(name, { type:boundary(type), span:local.at })
      }
    }
    if (inputs) {
      this.inputTypes = inputRecords(inputs)
      for (const [name, type] of inputs.fields) {
        this.cells.set(name, { ...readPlace(type, 'self.inputs.v_' + name), at: inputs.at, writable: false })
        this.declarations.props.set(name, { type: boundary(type), span: inputs.at })
      }
    }
    for (const [name, symbol] of imports) {
      if (symbol.kind === 'store') {
        this.stores.set(name, symbol)
        const fields = new Map<string, ReturnType<typeof boundary>>()
        for (const member of symbol.declaration.members) {
          if (member.kind === 'action') {
            const action = name + '.' + member.name
            this.declarations.actions.set(action, symbol.model.declarations.actions.get(member.name)!)
          } else fields.set(member.name, boundary(symbol.model.cells.get(member.name)!.type))
        }
        this.declarations.props.set(name, { type: { kind: 'record', fields }, span: symbol.declaration.at })
        continue
      }
      if (symbol.kind !== 'let') continue
      const at = symbol.declaration.at
      this.cells.set(name, { ...symbol.term, at, writable: false, shared: true })
      this.declarations.props.set(name, { type: boundary(symbol.term.type), span: at })
    }
    for (const d of items) {
      this.current = new Map()
      this.references.set(d.name, this.current)
      if (d.kind === 'state' || d.kind === 'derive' || d.kind === 'let') this.cell(d)
      else if (d.kind === 'resource') this.resource(d, imports)
      else if (d.kind === 'fn' || d.kind === 'action') this.methodBody(d, imports)
    }
    this.current = undefined
    this.checkDependencies()
    this.checkPureReads(items)
    if (local) {
      this.site = new LocalSite(local.id, local.props, [...this.declarations.actions.keys()])
      // Methods above use their Rust receiver. Markup below runs in Screen
      // and must refer to this exact lexical instance, including callbacks.
      this.receiver = this.site.receiver
      for (const [name, cell] of this.cells) {
        if (cell.shared) continue
        if (local.props.has(name)) Object.assign(cell, readPlace(cell.type, this.receiver + '.p_' + name))
        else if (cell.code.startsWith('self.')) cell.code = this.receiver + cell.code.slice(4)
      }
    }
  }

  link(name: string, args: string[]) {
    return this.site?.link(name, args) ?? { name, args }
  }

  protected reference(name: string, at: Span) {
    if (!this.current?.has(name)) this.current?.set(name, at)
  }

  /** Same lexical resolution used by the compiler, before any Rust lowering. */
  dependencyNames(name: string) {
    return [...(this.references.get(name)?.keys() ?? [])]
  }

  // Include nested callbacks and conditionals. A local constant cannot
  // smuggle a reactive input into a pure function. Check cycles first so
  // a cycle keeps the diagnostic for the declaration that introduced it.
  private checkPureReads(items: Declaration[]) {
    const constants = new Set(items.filter(d => d.kind === 'let').map(d => d.name))
    for (const d of items) {
      if (d.kind !== 'fn' && d.kind !== 'let') continue
      for (const [name, at] of this.references.get(d.name) ?? []) {
        const cell = this.cells.get(name)
        if (!cell || cell.shared || constants.has(name)) continue
        const hint = d.kind === 'fn' ? 'Pass the value as a parameter.' : 'Use derive for a value that changes with the screen.'
        const message = d.kind === 'fn' ? `Pure function \`${d.name}\` cannot read \`${name}\` from the screen.`
          : `Constant \`${d.name}\` depends on the screen value \`${name}\`.`
        throw new ScriptError(at, message, 'effect-in-pure-context', hint)
      }
    }
  }

  /** Getter calls can close a cycle through a forward-declared function. Track the actual
   * resolved names so fields, method names and lexical locals cannot manufacture edges. */
  private checkDependencies() {
    for (const [key, cell] of this.cells) {
      if (cell.writable || !this.references.has(key)) continue
      const pending = [...this.references.get(key)!.keys()]
      const seen = new Set<string>()
      while (pending.length) {
        const name = pending.pop()!
        if (name === key) problem(cell.at, `The value \`${name}\` depends on itself.`)
        if (seen.has(name)) continue
        seen.add(name)
        for (const ref of this.references.get(name)?.keys() ?? []) pending.push(ref)
      }
    }
  }

  private resource(d: ResourceDecl, imports: Imports) {
    const store = this.options.inStore
    if (!store) problem(d.at, 'Declare resources inside their owning store.')
    const service = imports.get(d.service.name)
    if (!service || service.kind !== 'service') problem(d.service.at, 'Import a service declared in jotkit.jd or jotkit.json.')
    if (service.lifetime !== store.scope) problem(d.service.at, 'The service and its store need the same lifetime.')
    const operation = service.operations.get(d.method.name)
    if (!operation) problem(d.method.at, 'Unknown service operation.')
    if (operation.effect !== 'read') problem(d.method.at, 'A resource loader can only call a read operation.')
    requireType(d.type.at, operation.result, this.types.resolve(d.type))
    arity(d.method.at, d.method.name, d.args.length, operation.params.length)
    const { ok, error } = operation.result
    const checks = inputRecords({ at: d.at, fields: new Map([['value',ok],['error',error]]) })
    for (const record of checks) this.replyTypes.add(record)
    const reads = new ReadBindings('param', true)
    const env: Env = { vars: new Map(), scope: 'derive', reads }
    const args = d.args.map((arg,i) => this.expression(arg,env,operation.params[i]).code)
    const name = store.name + '.' + d.name
    this.operations.set(d.name, { service, operation: d.method.name, resource: name })
    const method = service.module + '.' + d.method.name
    const scope = store.scope[0]!.toUpperCase() + store.scope.slice(1)
    const guard = (t: Type) => '|value| ' + (shape(t, '(*value)') ?? 'true')
    const values = `json!([${args.join(',')}])`
    // Reading a prerequisite for its argument does not refresh the child.
    // Only bubble when there is no usable key to run this loader with.
    const params = reads.used ? `let mut prerequisites = jotkit::resource::Boundary::default();
        let args = { let boundary = &mut prerequisites; ${reads.guard('Some(' + values + ')', 'None')} };
        let Some(args) = args else { boundary.bubble(prerequisites); return None; };` : `let args = ${values};`
    const load = `${params}
        let spec = jotkit::resource::Loader::new(${quoted(name)}, ${quoted(method)}, args, jotkit::resource::Lifetime::${scope})
            .shapes(${guard(ok)}, ${guard(error)});
        reads.read::<${rustType(ok)}, ${rustType(error)}>(boundary, spec)`
    this.reaction(d, ok, load)
  }

  private reaction(d: Named, type: Type, body: string) {
    this.cells.set(d.name, { type, writable: false, reactive: true, code: 'self.get_' + d.name, at: d.at })
    this.declarations.props.set(d.name, { type: boundary(type), span: d.at })
    this.methods.push(`fn get_${d.name}(&self, reads: &mut jotkit::resource::Reads, boundary: &mut jotkit::resource::Boundary) -> Option<${rustType(type)}> {
        ${body}
    }`)
  }

  private cell(cell: Cell) {
    const writable = cell.kind === 'state'
    const reads = cell.kind === 'derive' ? new ReadBindings('source', true) : undefined
    const init = this.expression(cell.value, { vars: new Map(), scope: writable ? 'initial' : cell.kind === 'let' ? 'fn' : 'derive', reads },
      cell.type && this.types.resolve(cell.type))
    const { type, code } = init
    if (type === 'Unit' || (typeof type !== 'string' && type.kind === 'result')) {
      problem(cell.at, 'A cell needs a value. Handle the error before storing the result.')
    }
    if (reads?.used) return this.reaction(cell, type, reads.guard(`Some(${code})`, 'None'))
    const name = cell.name
    const getter = (this.options.module ?? '') + 'get_' + name
    const access = writable ? 'self.v_' + name : (this.options.module ? 'Screen::' : 'self.') + getter + '()'
    this.cells.set(name, { type, writable, code: access, at: cell.at, shared: !!this.options.module })
    this.declarations.props.set(name, { type: boundary(type), span: cell.at })
    if (writable) {
      const label = this.options.inStore || this.options.local ? '' : `#[serde(rename=${quoted(name)})] `
      this.fields.push(`${label}v_${name}: ${rustType(type)},`)
      this.deriveDefault &&= defaultLiteral(type, cell.value)
      this.defaults.push(`v_${name}: ${code},`)
      this.bindings.push(`${quoted(name)} => { self.v_${name} = jotkit::decode(value)?; Ok(()) },`)
    } else this.methods.push(`fn ${getter}(${this.options.module ? '' : '&self'}) -> ${rustType(type)} { ${code} }`)
  }

  private methodBody(method: Callable, imports: Imports) {
    const fn = this.types.signatures.get(method.name)!
    const env: Env = { scope: method.kind, vars: new Map(), returns: fn.result }
    const params = fn.params.map(({ name, type }, i) => {
      const param = method.params[i]!
      if (imports.get(name)?.kind === 'wire') problem(param.at, 'A parameter cannot shadow the wire import.')
      if (this.cells.has(name) || this.stores.has(name)) problem(param.at, `Parameter \`${name}\` shadows a cell.`)
      local(env, param, type)
      return `p_${name}: ${rustType(type)}`
    })
    if (method.async) {
      if (this.options.inStore) {
        const { code, ...operation } = storeWrite(this, this.options.inStore, imports, method, fn, params, env)
        this.operations.set(method.name, operation)
        this.writePlans.set(method.name, code)
      } else {
        const plan = screenWrite(this, method, fn, params, env)
        this.reference(plan.target, method.at)
        this.saves.set(method.name, plan)
      }
      this.declarations.actions.set(method.name, fn.params.map(p => boundary(p.type)))
      return
    }
    const body = this.block(method.body, env, method.at, fn.result, true)
    fn.result ??= body.type
    const sig = fn.result === 'Unit' ? '' : ' -> ' + rustType(fn.result)
    const action = method.kind === 'action'
    const receiver = action ? '&mut self' : '&self'
    const parameters = (fn.shared ? params : [receiver, ...params]).join(',')
    const symbol = fn.shared ?? (action ? 'act_' : 'fn_') + method.name
    this.methods.push(`fn ${symbol}(${parameters})${sig} {\n${body.code}\n}`)
    if (!action) return
    const result = fn.result
    const fallible = typeof result !== 'string' && result.kind === 'result'
    if (result !== 'Unit' && !(fallible && result.ok === 'Unit')) {
      problem(method.at, 'A UI action must complete with Unit or Result<Unit, E>.')
    }
    this.declarations.actions.set(method.name, fn.params.map(p => boundary(p.type)))
    const args = fn.params.map((_, i) => `jotkit::arg(args,${i})?`).join(',')
    const call = `self.act_${method.name}(${args})`
    this.commands.push(`${quoted(method.name)} if args.len() == ${params.length} => {
        ${fallible ? call + '.map_err(Fault::application)' : call + '; Ok(())'}
      },`)
  }

  useValidator(name: string, at: Span, input?: string, site = at) {
    const fn = this.types.signatures.get(name)
    if (!fn || fn.kind !== 'fn' || !fn.result || typeof fn.result === 'string' ||
        fn.result.kind !== 'result' || fn.result.ok !== 'Unit') {
      problem(at, 'A validator must be a pure function returning Validation or Result<Unit, E>.')
    }
    if (fn.params.length !== (input ? 2 : 1)) {
      problem(input ? site : at, input ? 'A validator with validateWith takes the field value and one extra input.'
        : 'A validator takes one field value. Use validateWith to pass a second input.')
    }
    const key = input ? name + '@' + input : name
    const context = input ? this.expression({kind:'name', sigil:'&', name:input, at:site},
      {scope:'derive', vars:new Map()}, fn.params[1]!.type).code : undefined
    this.validators.set(key,{name,context})
    return { key, type:fn.params[0]!.type }
  }

  /** Implicit success applies only at return sites. An explicit Result never receives a second wrapper. */
  private returned(e: Expression | undefined, env: Env, at: Span): Term {
    const target = env.returns
    if (!target || typeof target === 'string' || target.kind !== 'result') {
      return e ? this.expression(e, env, target) : coerce(UNIT, target, at)
    }
    if (e?.kind === 'if' && e.otherwise) {
      const test = this.expression(e.test, env, 'Bool')
      const branch = (body: Block) => this.block(body, { ...env, vars: new Map(env.vars) }, e.at, target, true)
      return { type: target, code: `if ${test.code} { ${branch(e.then).code} } else { ${branch(e.otherwise).code} }` }
    }
    const explicit = e?.kind === 'call' && e.fn.kind === 'name' && (e.fn.name === 'Ok' || e.fn.name === 'Err')
    const hinted = e && ['null', 'list', 'record', 'tuple'].includes(e.kind)
    const term = e ? this.expression(e, env, explicit ? target : hinted ? target.ok : undefined) : UNIT
    if (equal(target, term.type)) return term
    if (typeof term.type !== 'string' && term.type.kind === 'result') {
      problem(at, 'Incompatible Result at a return site. Use an explicit Ok to nest results.')
    }
    const success = coerce(term, target.ok, at)
    return { type: target, code: `Ok(${success.code})` }
  }

  /** The first argument names a destination. Never demand its value while offline. */
  private wireStatement(e: Expression, env: Env): string | undefined {
    if (e.kind !== 'call' || e.fn.kind !== 'member' || e.fn.object.kind !== 'name' ||
        this.imports.get(e.fn.object.name)?.kind !== 'wire') return
    if (env.scope !== 'action' || env.stage || this.options.local || this.options.inStore || this.options.module) {
      problem(e.at, 'Use JotWire in a synchronous screen action.')
    }
    const op = e.fn.field
    if (e.fn.optional || e.fn.object.sigil || !['draft','enqueue','discard','leave'].includes(op)) {
      problem(e.fn.at, 'Use wire.draft, wire.enqueue, wire.discard or wire.leave.')
    }
    arity(e.at, 'wire.' + op, e.args.length, op === 'leave' ? 1 : 2)
    const target = e.args[0]!
    if (target.kind !== 'member' || target.optional || target.object.kind !== 'name' || target.object.sigil) {
      problem(target.at, 'Name the destination as store.resource.')
    }
    const store = this.stores.get(target.object.name)?.declaration
    if (store?.scope !== 'session' || !store.members.some(m => m.kind === 'resource' && m.name === target.field)) {
      problem(target.at, 'JotWire needs a declared @session store resource.')
    }
    const resource = target.object.name + '.' + target.field
    const shape = this.wireTargets.get(resource) ?? {}
    this.wireTargets.set(resource, shape)
    const fields = `"action":${quoted(op)},"resource":${quoted(resource)}`
    if (op === 'leave') return `self.pending_wire.push(json!({${fields}}));`
    const value = e.args[1]!
    const discard = op === 'discard'
    const payload = this.expression(value, env, discard ? shape.id : shape.draft)
    let id: Type | undefined = payload.type
    if (!discard) {
      if (typeof payload.type === 'string' || payload.type.kind !== 'record') problem(value.at, 'Pass a draft record with an id field.')
      if (shape.draft) requireType(value.at, shape.draft, payload.type)
      shape.draft = payload.type
      id = payload.type.fields.get('id')
    }
    if (id !== 'Int' && id !== 'String') problem(value.at, 'A JotWire id must be Int or String.')
    if (shape.id) requireType(value.at, shape.id, id)
    shape.id = id
    return `{ let payload = ${payload.code}; self.pending_wire.push(json!({${fields},"${discard ? 'id' : 'draft'}":payload})); }`
  }

  block(statements: Block, env: Env, at: Span, expected?: Type, returning = false): Term {
    const lines: string[] = []
    let type: Type = 'Unit'
    let completed = false
    for (const [i, s] of statements.entries()) {
      const last = i === statements.length - 1
      switch (s.kind) {
        case 'let': {
          const annotation = s.type && this.types.resolve(s.type)
          const v = this.expression(s.value, env, annotation)
          const tuple = typeof v.type !== 'string' && v.type.kind === 'tuple' ? v.type.items : undefined
          if (s.names.length !== 1 && (!tuple || tuple.length !== s.names.length)) problem(s.at, 'Destructuring requires a tuple of the same length.')
          const bind = (n: Named, j: number) => {
            if (n.name === '_') {
              if (typeof v.type !== 'string' && v.type.kind === 'result') throw new ScriptError(n.at, 'Handle this Result before discarding its value.', 'unhandled-result')
              return '_'
            }
            if (this.imports.get(n.name)?.kind === 'wire') problem(n.at, 'A local binding cannot shadow the wire import.')
            if (this.cells.has(n.name) || this.stores.has(n.name)) problem(n.at, `A local binding cannot shadow the cell \`${n.name}\`.`)
            local(env, n, s.names.length === 1 ? v.type : tuple![j]!)
            return 'p_' + n.name
          }
          const names = s.names.map(bind)
          const binding = names.length === 1 ? names[0] : `(${names.join(',')})`
          lines.push(`let ${binding} = ${v.code};`)
          break
        }
        case 'assign': {
          if (env.scope !== 'action') problem(s.at, 'Only an action may update state.')
          const cell = this.cells.get(s.name)
          if (cell && !cell.writable) throw new ScriptError(s.at, `\`${s.name}\` is not writable.`, 'readonly-target', 'Write its source state in an action.')
          if (!cell?.writable || env.vars.has(s.name)) problem(s.at, `\`${s.name}\` is not writable state.`)
          env.changed?.add(s.name)
          const before = { type: cell.type, code: copy(cell.type, cell.code) }
          const value = this.expression(s.value, env, cell.type)
          const next = s.op === '=' ? value : binary(s.op[0]!, before, value, s.at)
          lines.push(`${cell.code} = ${next.code};`)
          break
        }
        case 'return': {
          if (!env.returns) problem(s.at, 'An early return needs a declared return type.')
          if (!last) problem(statements[i + 1]!.at, 'This statement is unreachable after return.')
          const result = this.returned(s.value, env, s.at)
          if (env.stage) {
            const exit = env.stage === 'launch' ? 'Ok(None)' : 'Ok(())'
            lines.push(result.code === '()' ? `return ${exit};` : `${result.code}; return ${exit};`)
          } else lines.push(`return ${result.code};`)
          type = expected ?? result.type
          completed = true
          break
        }
        case 'expr': {
          const wire = this.wireStatement(s.value, env)
          if (wire) { lines.push(wire); break }
          if (last && !s.discard) {
            const value = returning ? this.returned(s.value, env, s.at) : this.expression(s.value, env, expected)
            lines.push(value.code)
            type = value.type
            completed = true
          } else {
            const value = this.expression(s.value, env)
            if (typeof value.type !== 'string' && value.type.kind === 'result') throw new ScriptError(s.at, 'This Result must be handled.', 'unhandled-result')
            if (value.type !== 'Unit') problem(s.at, 'Use this value in a binding or as the final expression.')
            lines.push(value.code + ';')
          }
          break
        }
      }
    }
    if (!completed) {
      const end = returning ? this.returned(undefined, env, at) : coerce(UNIT, expected, at)
      if (end.type !== 'Unit') lines.push(end.code)
      type = end.type
    }
    if (expected) requireType(at, expected, type)
    return { type, code: lines.join('\n') }
  }

  private dispatch(arms: string[]) {
    return arms.length ? `match name { ${arms.join('\n')} _ => Err(Fault::unknown(name)) }` : 'Err(Fault::unknown(name))'
  }

  /** A store is owned by this root, never a process global. Its fields are intentionally
   * absent from screen snapshots. The runtime preserves live owners when restoring state. */
  private storeRust(name: string, used: ReadonlySet<string>) {
    const plans = [...this.writePlans].filter(([key]) => used.has(name + '.' + key)).map(([,code])=>code)
    return `#[derive(Debug,Clone,PartialEq${this.deriveDefault ? ',Default' : ''})]
struct Store_${name} { ${this.fields.join('\n')} }
${this.deriveDefault ? '' : `impl Default for Store_${name} {
    fn default() -> Self { Self { ${this.defaults.join('\n')} } }
}`}
impl Store_${name} {
    ${[...this.methods, ...plans].join('\n')}
    fn send(&mut self, name: &str, args: &[Value]) -> Result<(), Fault> {
        ${this.dispatch(this.commands)}
    }
}`
  }

  /** Emit the application only. App-specific Rust services are linked by the build host. */
  rust(render: string, schema: string, imports: ScriptModel[] = [], stores: ReadonlyMap<string, Store> = new Map(),
       resources = false, events: ReadonlySet<string> = new Set(), locals: ScriptModel[] = []): string {
    const units = [...imports, this]
    const owners: string[] = []
    const fields = [...this.fields]
    const defaults = [...this.defaults]
    const commands = [...this.commands]
    if (this.wireTargets.size) {
      fields.push('#[serde(skip)] pending_wire: Vec<Value>,')
      defaults.push('pending_wire: Vec::new(),')
    }
    if (locals.length) {
      fields.push('#[serde(skip)] locals: Locals,')
      defaults.push('locals: Locals::default(),')
      const slots = []
      for (const instance of locals) {
        const site = instance.site!
        owners.push(site.declaration(instance.fields, instance.defaults, instance.methods, instance.dispatch(instance.commands)))
        slots.push(site.field())
        commands.push(...site.arms())
      }
      owners.push(`#[derive(Clone,Debug,Default,PartialEq)]\nstruct Locals { ${slots.join('\n')} }`)
    }
    // Check every declaration but only emit the async handlers that a
    // mounted control can start, plus their private store operations.
    const required = new Set(events)
    const launches: string[] = []
    const continuations: string[] = []
    const starts: string[] = []
    for (const [name,save] of this.saves) {
      if (!events.has(name)) continue
      required.add(save.target)
      starts.push(save.start)
      launches.push(launchArm(name, this.types.signatures.get(name)!))
      continuations.push(save.continuation)
    }
    const retain: string[] = []
    let requiresSession = false
    const { inputs } = this.options
    const guard = inputs ? 'if !self.inputs_ready { return Err(Fault::new("props-required","Supply the screen inputs first.")); }\n        ' : ''
    if (inputs) {
      owners.push(inputRust(inputs))
      // Host data can be large. Share the immutable payload across transactional copies.
      fields.push('#[serde(skip)] inputs: std::sync::Arc<ScreenInputs>,', '#[serde(skip)] inputs_ready: bool,')
      defaults.push('inputs: Default::default(),', 'inputs_ready: false,')
      retain.push('if mount == jotkit::Mount::Restore { self.inputs = old.inputs.clone(); self.inputs_ready = old.inputs_ready; }')
    }
    for (const [name, store] of stores) {
      owners.push(store.model.storeRust(name, required))
      fields.push(`#[serde(skip)] store_${name}: Store_${name},`)
      defaults.push(`store_${name}: Store_${name}::default(),`)
      for (const action of store.model.declarations.actions.keys()) {
        const method = store.model.types.signatures.get(action)!
        if (method.async) {
          const path = name + '.' + action
          if (events.has(path)) launches.push(launchArm(path, method, 'self.store_' + name))
        } else commands.push(`${quoted(name + '.' + action)} => self.store_${name}.send(${quoted(action)},args),`)
      }
      const carry = `self.store_${name} = old.store_${name}.clone();`
      switch (store.declaration.scope) {
        case 'app': retain.push(carry); break
        case 'session':
          requiresSession = true
          retain.push(`if mount != jotkit::Mount::Identity { ${carry} }`)
          break
        case 'screen': retain.push(`if mount == jotkit::Mount::Restore { ${carry} }`); break
      }
    }
    const lifecycle = retain.length ? `fn retain(&mut self, old: &Self, mount: jotkit::Mount) {
        ${retain.join('\n        ')}
    }` : ''
    const guards = new Set([...stores.values()].flatMap(store => [...store.model.replyTypes]))
    const records = units.flatMap(unit => unit.types.ownRecords).map(record => {
      const fields = [...record.fields].map(([name, type]) => `#[serde(rename=${quoted(name)})] v_${name}: ${rustType(type)},`)
      const host = this.inputTypes?.has(record)
      const name = rustType(record)
      return `${SERIALIZABLE}\n${host ? '#[derive(Default)]\n' : ''}struct ${name} { ${fields.join('\n')} }${host || guards.has(record) ? '\n' + objectGuard(name, record.fields) : ''}`
    })
    const checks = [...this.validators].map(([key,{name,context}]) => {
      const shared = this.types.signatures.get(name)?.shared
      const call = shared ? 'Self::' + shared : 'self.fn_' + name
      const extra = context ? ', ' + context : ''
      return `${quoted(key)} => ${call}(jotkit::decode(value)?${extra}).map_err(|e| Fault::new("custom",json!(e))),`
    })
    const body = (inputs ? 'if !self.inputs_ready { return Ok(json!({"jotl":"0.6","children":[{"tag":"text","content":["Waiting for data."]}]})); }\n        ' : '') + render
    const localView = locals.length ? localRender(body) : undefined
    if (localView) starts.push(localView.helper)
    return `// Generated from a checked JotScript module and a Jot document.
#![allow(non_snake_case, non_camel_case_types, unused_parens, unused_braces, unused_variables, unused_mut, dead_code, unused_imports)]
use jotkit::{Fault, Model, Value, json};
${records.join('\n')}
${owners.join('\n')}
${SERIALIZABLE}
${this.deriveDefault ? '#[derive(Default)]\n' : ''}pub struct Screen { ${fields.join('\n')} }

${this.deriveDefault ? '' : `impl Default for Screen {
    fn default() -> Self { Self { ${defaults.join('\n')} } }
}`}
impl Screen {
    ${units.flatMap(unit => unit.methods).concat(starts).join('\n')}
}
impl Model for Screen {
    const SCHEMA: &'static str = ${quoted(schema)};${requiresSession ? '\n    const REQUIRES_SESSION: bool = true;' : ''}
    ${lifecycle}${inputs ? '\n    ' + inputMethods : ''}${this.wireTargets.size ? '\n    fn take_wire(&mut self) -> Vec<Value> { std::mem::take(&mut self.pending_wire) }' : ''}
    fn call(&mut self, name: &str, args: &[Value]) -> Result<(), Fault> {
        ${guard}${this.dispatch(commands)}
    }
    ${asyncDispatch(launches, continuations, guard)}
    fn bind(&mut self, name: &str, value: Value) -> Result<(), Fault> {
        ${guard}${this.dispatch(this.bindings)}
    }
    fn validate_field(&self, name: &str, value: Value) -> Result<(), Fault> {
        ${guard}${this.dispatch(checks)}
    }
    fn render(&self) -> Result<Value, Fault> {${resources || localView ? `
        self.render_with(&mut jotkit::resource::Reads::default())
    }
    fn render_with(&self, reads: &mut jotkit::resource::Reads) -> Result<Value, Fault> {` : ''}
        ${localView?.inspect ?? body}
    }${localView?.publish ?? ''}
}
`
  }
}
