import type { AttrNode, ElementNode, Literal } from '../v05/ast'
import type { Span } from '../v05/diagnostics'
import type { IRValue } from '../v05/ir'
import type { ScriptModel } from './model'
import { type Env, arity, coerce } from './expressions'
import { type Expression, parseDisplay } from './syntax'
import { type Term, type Type, copy, problem, quoted, rustType } from './types'
import { type Component, type Fields, type Handler, type RenderContext } from './components'

function value(literal: Literal, at: Span): IRValue {
  switch (literal.type) {
    case 'ref': return { sigil: literal.sigil, ref: literal.path }
    case 'expr': return { expr: literal.source }
    case 'boolean': case 'number': case 'ident': case 'string': return literal.value
    default: return problem(at, 'Pass a typed value or reference as a component input.')
  }
}

export function term(model: ScriptModel, env: Env, input: IRValue, at: Span, expected?: Type): Term {
  let expr: Expression
  if (typeof input === 'number') expr = { kind: 'number', at, source: String(input) }
  else if (typeof input === 'string') expr = { kind: 'string', at, value: input }
  else if (typeof input === 'boolean') expr = { kind: 'bool', at, value: input }
  else if (input === null) expr = { kind: 'null', at }
  else if (!Array.isArray(input) && typeof input.ref === 'string' && (input.sigil === '$' || input.sigil === '&')) {
    expr = parseDisplay(input.sigil + input.ref, at)
  } else if (!Array.isArray(input) && typeof input.expr === 'string') expr = parseDisplay(input.expr, at)
  else return problem(at, 'Expected a component argument.')
  return model.expression(expr, env, expected)
}

export function emit(handler: Handler, args: IRValue[], model: ScriptModel, env: Env, at: Span) {
  const params = [...handler.parameters.values()]
  arity(at, 'Event', args.length, params.length)
  return handler.emit(args.map((v, i) => term(model, env, v, at, params[i])))
}

/** Link each output to a parent action once at compile time. Generated argument bindings
 * are evaluated inside the emitting child row. Captures still refer to the parent row. */
function subscribe(model: ScriptModel, env: Env, context: RenderContext, parameters: Fields, attr: AttrNode): Handler {
  const action = attr.value
  const at = attr.valueSpan
  if (action.type !== 'action') problem(at, 'Subscribe to an event with an action.')
  const forwarded = context.events?.get(action.name)
  const method = model.types.signatures.get(action.name)
  if (!forwarded && method?.kind !== 'action') problem(at, 'A component event needs a declared parent action or event.')
  const target = forwarded ? [...forwarded.parameters.values()] : method!.params.map(p => p.type)
  arity(at, '@' + action.name, action.args.length, target.length)
  const payload = new Map<string, Term>()
  for (const [name, type] of parameters) payload.set(name, { type, code: 'event_' + context.sequence.next++ })
  const captures = action.args.map((arg, index) => {
    if (arg.type === 'ref' && arg.sigil === '$' && (arg.path === 'event' || arg.path.startsWith('event.'))) {
      const [, name, ...tail] = arg.path.split('.')
      const input = name && payload.get(name)
      if (!input) problem(at, `Unknown event argument \`$${arg.path}\`.`)
      const slot = { type: input.type, code: copy(input.type, input.code) }
      return coerce(tail.reduce((object, field) => model.field(object, field, at), slot), target[index], at)
    }
    return term(model, env, value(arg, at), at, target[index])
  })
  return {
    parameters,
    emit(args) {
      const bound = [...payload.values()].map((slot, i) => `let ${slot.code}: ${rustType(slot.type)} = ${args[i]!.code};`)
      let output: string | undefined
      if (forwarded) output = forwarded.emit(captures)
      else {
        if (method?.async) context.sequence.asyncEvents.add(action.name)
        const link = model.link(action.name, captures.map(t => `json!(${t.code})`))
        const list = link.args.join(',')
        const argumentsEntry = list ? `, ("args", Value::Array(vec![${list}]))` : ''
        output = `jotkit::object([("action",json!(${quoted(link.name)}))${argumentsEntry}])`
      }
      return output && `{ ${bound.join(' ')} ${output} }`
    },
  }
}

export function instantiate(component: Component, node: ElementNode, model: ScriptModel, env: Env,
                            context: RenderContext, inheritedKey?: Term) {
  const props = new Map<string, string>()
  const events = new Map<string, Handler>()
  const variables: string[] = []
  let key = inheritedKey
  if (node.flavor === 'inline' || node.content.length || node.children.some(n => n.kind !== 'blank') || node.variants.length) {
    problem(node.span, 'Use an empty component invocation. Components in this preview do not accept children or variants.')
  }
  for (const attr of node.attrs) {
    const at = attr.valueSpan
    if (attr.breakpoint) problem(at, 'A component input cannot change by breakpoint.')
    if (attr.ns === 'on') {
      const fields = component.events.get(attr.name)
      if (!fields) problem(attr.keySpan, `Unknown event \`${attr.name}\` on ${node.tag}.`)
      if (events.has(attr.name)) problem(attr.keySpan, 'This event already has a listener.')
      events.set(attr.name, subscribe(model, env, context, fields, attr))
    } else if (attr.key === 'key') {
      if (key) problem(at, 'This component already has a key.')
      key = term(model, env, value(attr.value, at), at)
      if (key.type !== 'Int' && key.type !== 'String') problem(at, 'A component key must be Int or String.')
    } else {
      const type = component.props.get(attr.key)
      if (!type) problem(attr.keySpan, `Unknown input \`${attr.key}\` on ${node.tag}.`)
      if (props.has(attr.key)) problem(attr.keySpan, 'This input is already set.')
      const v = term(model, env, value(attr.value, at), at, type)
      const slot = 'input_' + context.sequence.next++
      variables.push(`let ${slot}: ${rustType(type)} = ${v.code};`)
      props.set(attr.key, slot)
    }
  }
  for (const [name, type] of component.props) {
    if (props.has(name)) continue
    if (typeof type !== 'object' || type.kind !== 'option') problem(node.tagSpan, `Missing input \`${name}\` on ${node.tag}.`)
    props.set(name, `None::<${rustType(type.item)}>`)
  }
  for (const [name, parameters] of component.events) {
    if (!events.has(name)) events.set(name, { parameters, emit: () => undefined })
  }
  return { variables, props, events, key }
}
