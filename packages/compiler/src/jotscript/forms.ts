import type { ElementNode } from '../v05/ast'
import type { DiagnosticBag, Span } from '../v05/diagnostics'
import type { IRNode, IRValue } from '../v05/ir'
import { prepare } from '../v06/validate'
import type { ScriptModel } from './model'
import { isIdentifier } from './syntax'
import { type RecordType, type Type, type Term, describe, problem, requireType } from './types'

type Mapping = { value: string; label: string }
type FieldKind = 'Int' | 'Float' | 'String' | 'Bool' | 'number'
type Resolve = (value: IRValue) => Term | undefined

/** Forms can call a zero-parameter action, or pass a typed snapshot after explicit arguments. */
export class FormContract {
  private record?: RecordType
  private seen = new Set<string>()
  private dynamic = false

  constructor(readonly groups: string, model: ScriptModel, node: IRNode, readonly at: Span) {
    const submit = node.on?.submit
    if (!submit) return
    const params = model.types.signatures.get(submit.action)?.params
    const payload = params?.[submit.args?.length ?? 0]?.type
    if (payload && typeof payload !== 'string' && payload.kind === 'record') this.record = payload
  }

  include(name: IRValue | undefined, kind: FieldKind, disabled: boolean, at: Span) {
    if (!this.record || name === undefined || disabled) return
    if (typeof name !== 'string') { this.dynamic = true; return }
    const many = name.endsWith('[]')
    const key = many ? name.slice(0, -2) : name
    this.seen.add(key)
    const field = this.record.fields.get(key)
    if (!field) problem(at, `Submitted field ${key} is missing from ${this.record.name}.`)
    const type = unwrap(field)
    if (many) {
      if (typeof type === 'string' || type.kind !== 'list') problem(at, `The collection ${key} needs a list type.`)
      checkType(kind, type.item, at)
    } else checkType(kind, type, at)
  }

  finish() {
    if (!this.record || this.dynamic) return
    for (const [key, type] of this.record.fields) {
      if (!this.seen.has(key) && !(typeof type !== 'string' && type.kind === 'option')) {
        problem(this.at, `${this.record.name} expects a field named ${key} that this form never submits.`)
      }
    }
  }
}

function unwrap(t: Type): Type {
  return typeof t !== 'string' && t.kind === 'option' ? t.item : t
}

function checkType(kind: FieldKind, type: Type, at: Span) {
  const actual = unwrap(type)
  if (actual === kind || kind === 'number' && (actual === 'Int' || actual === 'Float')) return
  problem(at, `This field produces ${kind}, which is incompatible with ${describe(type)}.`)
}

/** Translate data option records into the stable {value,label} control representation. */
export class Editors {
  private mappings = new WeakMap<ElementNode, Mapping>()

  constructor(private model: ScriptModel, private bag: DiagnosticBag, private features: Set<string>) {}

  prepare(el: ElementNode) {
    const key = el.attrs.find(a => a.key === 'option.value')?.value
    const label = el.attrs.find(a => a.key === 'option.label')?.value
    if (key?.type === 'ident' && label?.type === 'ident') this.mappings.set(el, { value: key.value, label: label.value })
    prepare(el, this.bag)
  }

  mapping(el: ElementNode) { return this.mappings.get(el) }

  private options(el: ElementNode, options: IRValue | undefined, read: Resolve, at: Span): { kind: FieldKind; code?: string } {
    if (options === undefined || Array.isArray(options)) return { kind: 'String' }
    const source = read(options)
    if (!source || typeof source.type === 'string' || source.type.kind !== 'list') problem(at, 'Options require a list.')
    const item = source.type.item
    const names = this.mappings.get(el)
    if (item === 'String' && !names) return { kind: 'String' }
    if (typeof item === 'string' || item.kind !== 'record') problem(at, 'Use strings or option records.')
    const row = { type: item, code: 'entry' }
    const value = this.model.field(row, names?.value ?? 'value', at)
    const label = this.model.field(row, names?.label ?? 'label', at)
    if (value.type !== 'String' && value.type !== 'Int') problem(at, 'An option value must be String or Int.')
    requireType(at, 'String', label.type)
    const code = `Value::Array((${source.code}).into_iter().map(|entry| json!({"value":${value.code},"label":${label.code}})).collect())`
    return { kind: value.type, code }
  }

  /** Check the value, live cell, validator, change events and submission against one field type. */
  inspect(el: ElementNode, node: IRNode, form: FormContract | undefined, read: Resolve): string | undefined {
    const attrs = node.attrs ?? {}
    const at = (name: string) => el.attrs.find(a => a.key === name)?.valueSpan ?? el.tagSpan
    const type = attrs.type ?? 'text'
    if (typeof type !== 'string') problem(at('type'), 'A compiled editor needs a fixed field type.')
    const choices = type === 'select' || type === 'radio' ? this.options(el, attrs.options, read, at('options')) : undefined
    const kind: FieldKind = choices?.kind ?? (type === 'checkbox' ? 'Bool' : type === 'number' ? 'number' : 'String')
    if (attrs.pattern !== undefined) this.features.add('patterns')
    if (typeof attrs.bind === 'string') {
      const cell = this.model.cells.get(attrs.bind)
      if (cell) checkType(kind, cell.type, at('bind'))
    }
    if (attrs.value !== undefined) {
      const term = read(attrs.value)
      if (term) checkType(kind, term.type, at('value'))
      if (choices && typeof attrs.value !== 'object' && typeof attrs.value !== (kind === 'Int' ? 'number' : 'string')) {
        problem(at('value'), 'The initial selection needs the same type as the option values.')
      }
    }
    if (attrs.validateWith !== undefined && attrs.validate === undefined) {
      problem(at('validateWith'), 'Specify the validator with validate.')
    }
    if (attrs.validate !== undefined) {
      const name = attrs.validate
      if (typeof name !== 'string') problem(at('validate'), 'Choose a statically linked function name.')
      const context = attrs.validateWith
      let input: string | undefined
      if (context !== undefined) {
        if (!context || typeof context !== 'object' || Array.isArray(context) ||
            context.sigil !== '&' || typeof context.ref !== 'string' || !isIdentifier(context.ref)) {
          problem(at('validateWith'), 'Pass one screen value with validateWith=&name. A derived record can group several inputs.')
        }
        input = context.ref
      }
      const binding = this.model.useValidator(name, at('validate'), input, at('validateWith'))
      checkType(kind, binding.type, at('validate'))
      // The validated key is static. Do not copy context data into the UI.
      attrs.validate = binding.key
      delete attrs.validateWith
    }
    for (const key of ['input', 'change']) {
      const event = node.on?.[key]
      if (!event) continue
      const payload = this.model.types.signatures.get(event.action)?.params[event.args?.length ?? 0]
      if (payload) checkType(kind, payload.type, at('on.' + key))
    }
    form?.include(attrs.name, kind, attrs.disabled === true, at('name'))
    return choices?.code
  }
}
