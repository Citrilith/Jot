import type { Expression } from './syntax'
import { arity, type Env } from './expressions'
import type { ScriptModel } from './model'
import { problem, quoted, requireType, type RecordType, type Term, type Type } from './types'

type Binding = { field: string; read: boolean; id?: 'Int' | 'String'; draft?: RecordType }
const effects = new Set(['draft','enqueue','discard','leave'])
const strings: Type = { kind:'list', item:'String' }
const optionalText: Type = { kind:'option', item:'String' }

/** Bind each declared resource once. Addressing a resource never demands its value. */
export class WireBindings {
  private targets = new Map<string, Binding>()
  commands = false

  private target(model: ScriptModel, target: Expression, env: Env): [string, Binding] {
    if (target.kind !== 'member' || target.optional || target.object.kind !== 'name' || target.object.sigil ||
        env.vars.has(target.object.name)) problem(target.at, 'Name the destination as store.resource.')
    const store = model.stores.get(target.object.name)?.declaration
    if (store?.scope !== 'session' || !store.members.some(m => m.kind === 'resource' && m.name === target.field)) {
      problem(target.at, 'JotWire needs a declared @session store resource.')
    }
    const name = target.object.name + '.' + target.field
    const binding = this.targets.get(name) ?? { field:'wire_' + this.targets.size, read:false }
    this.targets.set(name,binding)
    return [name,binding]
  }

  private checkId(shape: Binding, arg: Expression, type?: Type) {
    if (type !== 'Int' && type !== 'String') problem(arg.at, 'A JotWire id must be Int or String.')
    if (shape.id) requireType(arg.at, shape.id, type)
    shape.id = type
  }

  call(model: ScriptModel, e: Expression, env: Env, root: boolean, statement: boolean): Term | undefined {
    if (e.kind !== 'call' || e.fn.kind !== 'member' || e.fn.object.kind !== 'name' ||
        model.imports.get(e.fn.object.name)?.kind !== 'wire') return
    const {field:op,object} = e.fn
    const effect = effects.has(op)
    if (statement && !effect) return
    if (object.sigil || e.fn.optional || env.vars.has(object.name)) problem(e.at, 'Call the imported wire binding directly.')
    const count = (n: number) => arity(e.at, 'wire.' + op, e.args.length, n)
    const arg = (n: number, expected?: Type) => model.expression(e.args[n]!,env,expected)

    // Pure three-way review can also be used in functions and shared modules.
    if (op === 'conflicts' || op === 'resolve') {
      count(op === 'conflicts' ? 3 : 5)
      const base = arg(0)
      if (typeof base.type === 'string' || base.type.kind !== 'record') problem(e.args[0]!.at, 'Compare three records of the same type.')
      const values = [base,arg(1,base.type),arg(2,base.type)]
      if (op === 'resolve') values.push(arg(3,strings),arg(4,strings))
      const args = values.map(v => '&(' + v.code + ')').join(',')
      return { type: op === 'conflicts' ? strings : {kind:'option',item:base.type}, code:`jotkit::wire_${op}(${args})` }
    }
    if (effect && (!statement || !root || env.scope !== 'action' || env.stage)) {
      problem(e.at, 'Use JotWire in a synchronous screen action as a statement.')
    }
    if (!root || env.initializing || env.pure || ['fn','initial','display'].includes(env.scope)) {
      problem(e.at, 'Read JotWire status in a screen derive or action.')
    }
    if (!effect && !['status','connected','pendingCount','pending','queued','blocked','confirming','error'].includes(op)) {
      problem(e.fn.at, 'Unknown JotWire operation. Use wire.draft, wire.enqueue, wire.discard, wire.leave or a status query.')
    }
    const byId = ['pending','queued','blocked','confirming'].includes(op) || (op === 'error' && e.args.length === 2)
    count(effect ? (op === 'leave' ? 1 : 2) : byId ? 2 : 1)
    const [resource,shape] = this.target(model,e.args[0]!,env)
    if (!effect) {
      shape.read = true
      const state = 'self.' + shape.field
      if (byId) {
        const id = arg(1,shape.id)
        this.checkId(shape,e.args[1]!,id.type)
        const method = op === 'error' ? 'reason' : op
        return { type:op === 'error' ? optionalText : 'Bool', code:`${state}.${method}(&json!(${id.code}))` }
      }
      const type = op === 'status' ? 'String' : op === 'pendingCount' ? 'Int' : op === 'error' ? optionalText : 'Bool'
      return { type, code:`${state}.${op === 'pendingCount' ? 'pending_count' : op}()` }
    }
    this.commands = true
    const fields = `"action":${quoted(op)},"resource":${quoted(resource)}`
    if (op === 'leave') return { type:'Unit', code:`self.pending_wire.push(json!({${fields}}));` }
    const discard = op === 'discard'
    const payload = arg(1,discard ? shape.id : shape.draft)
    if (discard) this.checkId(shape,e.args[1]!,payload.type)
    else {
      if (typeof payload.type === 'string' || payload.type.kind !== 'record') problem(e.args[1]!.at, 'Pass a draft record with an id field.')
      shape.draft = payload.type
      this.checkId(shape,e.args[1]!,payload.type.fields.get('id'))
    }
    return {type:'Unit',code:`{ let payload = ${payload.code}; self.pending_wire.push(json!({${fields},"${discard ? 'id' : 'draft'}":payload})); }`}
  }

  emit(fields: string[], defaults: string[], retain: string[]): string {
    const arms = []
    for (const [resource,{field,read,id}] of this.targets) {
      if (!read) continue
      fields.push(`#[serde(skip)] ${field}: jotkit::WireStatus,`)
      defaults.push(`${field}: Default::default(),`)
      retain.push(`if mount != jotkit::Mount::Identity { self.${field} = old.${field}.clone(); }`)
      const guard = id ? `status.check_ids("${id}")?; ` : ''
      arms.push(`${quoted(resource)} => { ${guard}self.${field} = status; Ok(()) },`)
    }
    if (!arms.length) return ''
    return `
    fn replace_wire_status(&mut self, resource: &str, status: jotkit::WireStatus) -> Result<(), Fault> {
        match resource {
            ${arms.join('\n            ')}
            _ => Err(Fault::new("unknown-wire-resource", resource)),
        }
    }`
  }
}
