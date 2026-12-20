/** Lower an async store write and its UI caller to two short, transactional
 * model calls. The service runs after the first frame commits. The runtime
 * chooses the continuation, never the host or a field in the response. */
import type { Callable, Expression, Named, StoreDecl } from './syntax'
import { type Env, type Expressions, arity, local } from './expressions'
import { type Imports, type Type, type Signature, problem, quoted, requireType, rustType } from './types'

function target(call: Expression) {
  if (call.kind !== 'call' || call.fn.kind !== 'member' || call.fn.optional ||
      call.fn.object.kind !== 'name' || call.fn.object.sigil) {
    problem(call.at, 'Await a named service or store method.')
  }
  return { owner:call.fn.object, name:call.fn.field, args:call.args, at:call.at }
}

function bind(model: Expressions, env: Env, name: Named, type: Type) {
  if (model.cells.has(name.name) || model.stores.has(name.name)) problem(name.at, 'This binding shadows a cell or store.')
  if (name.name !== '_') local(env, name, type)
}

const result = 'Result<Option<jotkit::resource::Mutation>, Fault>'

/** A full-record write has one statically known owner and one success path.
 * Transforms may prepare service arguments but cannot forge a confirmed value. */
export function storeWrite(model: Expressions, store: StoreDecl, imports: Imports, method: Callable,
  signature: Signature, parameters: string[], env: Env) {
  const { body, at } = method
  const i = body.findIndex(s => s.kind === 'let' && s.value.kind === 'unary' && s.value.op === 'try'
    && s.value.value.kind === 'unary' && s.value.value.op === 'await')
  const step = body[i]
  if (!step || step.kind !== 'let' || step.names.length !== 1 || step.names[0]!.name === '_' ||
      step.value.kind !== 'unary' || step.value.value.kind !== 'unary') {
    problem(at, 'Bind the service response with let updated = try await service.method(...).')
  }
  const before = body.slice(0,i)
  if (before.some(s=>s.kind !== 'let')) problem(at, 'Prepare the write with local bindings before awaiting the service.')
  const prepare: Env = { ...env, scope:'fn', returns:undefined }
  const prep = model.block(before,prepare,at,'Unit').code
  const call = target(step.value.value.value)
  const service = imports.get(call.owner.name)
  if (service?.kind !== 'service' || env.vars.has(call.owner.name)) problem(call.owner.at, 'Import the write service from the project manifest.')
  if (service.lifetime !== store.scope) problem(call.owner.at, 'The service and its store need the same lifetime.')
  const operation = service.operations.get(call.name)
  if (!operation || operation.effect !== 'write') problem(call.at, 'Await a declared write operation in this action.')
  arity(call.at, call.name, call.args.length, operation.params.length)
  const args = call.args.map((arg,j) => model.expression(arg, prepare, operation.params[j]).code)
  const { ok, error } = operation.result
  requireType(at,operation.result,signature.result!)
  if (step.type) requireType(step.at,ok,model.types.resolve(step.type))
  const updated = step.names[0]!
  bind(model,env,updated,ok)
  const set = body[i+1]
  if (!set || set.kind !== 'expr') problem(at, 'Apply the service response with resource.set(updated).')
  const change = target(set.value)
  const slot = store.members.find(m=>m.name === change.owner.name)
  if (slot?.kind !== 'resource' || env.vars.has(change.owner.name) || change.name !== 'set') {
    problem(set.at, 'Only this store can set its own declared resource.')
  }
  requireType(slot.at,model.types.resolve(slot.type),operation.result)
  function unchanged(e?: Expression) { return e?.kind === 'name' && !e.sigil && e.name === updated.name }
  if (change.args.length !== 1 || !unchanged(change.args[0])) {
    problem(set.at, 'Set the resource to the complete, unchanged service response.')
  }
  const last = body[i+2]
  const value = last?.kind === 'return' || (last?.kind === 'expr' && !last.discard) ? last.value : undefined
  const explicit = value?.kind === 'call' && value.fn.kind === 'name' && value.fn.name === 'Ok' && !value.fn.sigil
    && value.args.length === 1 && unchanged(value.args[0])
  if (body.length !== i+3 || !(unchanged(value) || explicit)) {
    problem(last?.at ?? at, 'Return the confirmed record as the last value of this store action.')
  }
  const resource = quoted(store.name + '.' + slot.name)
  const path = quoted(service.module + '.' + call.name)
  const code = `fn plan_${method.name}(&self, ${parameters.join(',')}) -> jotkit::resource::Mutation {
        ${prep}
        jotkit::resource::Mutation::replace::<${rustType(ok)},${rustType(error)}>(${resource}, ${path}, json!([${args.join(',')}]))
    }`
  return { code, service, operation: call.name, resource: store.name + '.' + slot.name }
}

export function launchArm(name: string, signature: Signature, receiver = 'self') {
  const args = signature.params.map((_,i)=>`jotkit::arg(args,${i})?`).join(',')
  const plan = receiver === 'self' ? `self.launch_${name}(${args})`
    : `Ok(Some(${receiver}.plan_${name.split('.')[1]}(${args})))`
  return `${quoted(name)} if args.len() == ${signature.params.length} => ${plan},`
}

export function screenWrite(model: Expressions, method: Callable, signature: Signature, parameters: string[], env: Env) {
  const { body, at, name } = method
  if (signature.result !== 'Unit') problem(at, 'A screen save must handle its error and complete with Unit.')
  const i = body.findIndex(s=>s.kind === 'let' && s.value.kind === 'binary' && s.value.op === 'catch'
    && s.value.left.kind === 'unary' && s.value.left.op === 'await')
  const step = body[i]
  if (!step || step.kind !== 'let' || step.names.length !== 1 || step.value.kind !== 'binary'
    || step.value.left.kind !== 'unary') {
    problem(at, 'Bind one awaited store action and handle its result with catch.')
  }
  const call = target(step.value.left.value)
  const store = model.stores.get(call.owner.name)
  const action = store?.model.types.signatures.get(call.name)
  if (!action?.async || !action.result || typeof action.result === 'string' || action.result.kind !== 'result') {
    problem(call.at, 'Await a declared async store action.')
  }
  arity(call.at,call.name,call.args.length,action.params.length)
  const changed = new Set<string>()
  const launch: Env = {...env, stage:'launch', changed}
  const beforeAwait = body.slice(0,i)
  if (beforeAwait.at(-1)?.kind === 'return') problem(step.at, 'This statement is unreachable after return.')
  const pre = model.block(beforeAwait,launch,at,'Unit').code
  const args = call.args.map((arg,j) =>
    `let input_${j} = ${model.expression(arg,launch,action.params[j]!.type).code};`)
  const inputs = args.map((_,j)=>'input_'+j).join(',')
  const save: string[] = []
  const restore: string[] = []
  for (const v of env.vars.values()) {
    restore.push(`let ${v.code}: ${rustType(v.type)} = jotkit::arg(held,${save.length})?;`)
    save.push(v.code)
  }
  // A transport exception has no value of the application's error type.
  // Restore only cells staged by this action that still have its value.
  const before: string[] = []
  const uncertain: string[] = []
  for (const key of changed) {
    const cell = model.cells.get(key)!
    const ty = rustType(cell.type)
    before.push(`let previous_${key} = ${cell.code}.clone();`)
    const j = save.length
    save.push('previous_'+key,cell.code)
    uncertain.push(`if ${cell.code} == jotkit::arg::<${ty}>(held,${j+1})? {
              ${cell.code} = jotkit::arg::<${ty}>(held,${j})?;
          }`)
  }
  const { ok, error } = action.result
  const onError: Env = { ...env, vars:new Map(env.vars), stage:'resume' }
  const issue = step.value.binding
  if (issue) bind(model,onError,issue,error)
  const fallback = model.expression(step.value.right,onError,ok)
  const unpack = issue && issue.name !== '_' ? `let p_${issue.name}: ${rustType(error)} = jotkit::decode(failure)?;` : ''
  const updated = step.names[0]!
  if (step.type) requireType(step.at, ok, model.types.resolve(step.type))
  bind(model,env,updated,ok)
  const post = model.block(body.slice(i+1),{...env,stage:'resume'},at,'Unit').code
  const start = `fn launch_${name}(&mut self, ${parameters.join(',')}) -> ${result} {
        ${before.join('\n')}
        ${pre.endsWith(';') || !pre ? pre : pre + ';'}
        ${args.join('\n')}
        let change = self.store_${call.owner.name}.plan_${call.name}(${inputs});
        Ok(Some(change.then(${quoted(name)},json!([${save.join(',')}]))))
    }`
  const continuation = `${quoted(name)} => {
        let held = locals.as_array().ok_or_else(|| Fault::unknown(name))?;
        ${restore.join('\n')}
        let p_${updated.name}: ${rustType(ok)} = match reply {
            jotkit::resource::WriteReply::Confirmed(value) => jotkit::decode(value)?,
            jotkit::resource::WriteReply::Rejected(failure) => { ${unpack} ${fallback.code} },
            jotkit::resource::WriteReply::Uncertain | jotkit::resource::WriteReply::Superseded => { ${uncertain.join('\n')} return Ok(()); },
        };
        { ${post} }
        Ok(())
    },`
  return { start, continuation, target:call.owner.name + '.' + call.name }
}

export function asyncDispatch(starts: string[], continuations: string[], guard: string) {
  if (!starts.length) return ''
  const resume = continuations.length ? `fn resume(&mut self, name:&str, locals:&Value, reply:jotkit::resource::WriteReply) -> Result<(),Fault> {
        match name { ${continuations.join('\n')} _ => Err(Fault::unknown(name)) }
    }` : ''
  return `fn launch(&mut self, name:&str, args:&[Value]) -> ${result} {
        ${guard}match name {
          ${starts.join('\n')}
          _ => self.call(name,args).map(|_| None),
        }
    }
    ${resume}`
}
