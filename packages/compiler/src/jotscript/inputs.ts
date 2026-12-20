import type { Span } from '../v05/diagnostics'
import { type RecordType, type Type, problem, quoted, rustType } from './types'

export interface HostInputs {
  at: Span
  fields: ReadonlyMap<string, Type>
}

/** Only plain data crosses the host boundary. Collect each record once, including
 * records reached through tuples, lists or nullable fields. */
export function inputRecords(inputs: HostInputs): Set<RecordType> {
  const records = new Set<RecordType>()
  function visit(t: Type) {
    if (typeof t === 'string') {
      if (t === 'Unit') problem(inputs.at, 'Host props require data. Unit has no value.')
      return
    }
    switch (t.kind) {
      case 'result': problem(inputs.at, 'Handle errors before passing a value into a screen.')
      case 'record':
        if (records.has(t)) return
        records.add(t)
        t.fields.forEach(visit)
        break
      case 'tuple': t.items.forEach(visit); break
      default: visit(t.item)
    }
  }
  inputs.fields.forEach(visit)
  return records
}

// Serde can deserialize structs from positional arrays. Host records must be
// objects even when nested in other types. Delegate scalar and key checks to Serde.
export function shape(t: Type, value: string): string | undefined {
  if (typeof t === 'string') return
  switch (t.kind) {
    case 'record': return `${rustType(t)}::input_shape(&${value})`
    case 'option': {
      const child = shape(t.item, value)
      return child && `(${value}.is_null() || ${child})`
    }
    case 'list': {
      const child = shape(t.item, '(*item)')
      return child && `${value}.as_array().is_some_and(|items| items.iter().all(|item| ${child}))`
    }
    case 'tuple': return t.items.map((type, i) => shape(type, `${value}[${i}]`)).filter(Boolean).join(' && ') || undefined
  }
}

export function objectGuard(name: string, fields: ReadonlyMap<string, Type>): string {
  const guards = [...fields].map(([key, type]) => shape(type, `value[${quoted(key)}]`)).filter(Boolean)
  return `impl ${name} {
    fn input_shape(value: &Value) -> bool {
        ${['value.is_object()', ...guards].join(' &&\n        ')}
    }
}`
}

export function inputRust(inputs: HostInputs): string {
  const fields = [...inputs.fields].map(([key, type]) => `#[serde(rename=${quoted(key)})] v_${key}: ${rustType(type)},`)
  return `#[derive(Debug,Clone,Default,PartialEq,jotkit::serde::Deserialize)]
#[serde(crate="jotkit::serde",deny_unknown_fields)]
struct ScreenInputs { ${fields.join('\n')} }
${objectGuard('ScreenInputs', inputs.fields)}`
}

export const inputMethods = `fn waiting_for_props(&self) -> bool { !self.inputs_ready }
    fn replace_props(&mut self, values: Value) -> Result<(), Fault> {
        if !ScreenInputs::input_shape(&values) {
            return Err(Fault::new("type-mismatch", "Pass named objects for screen props and records."));
        }
        self.inputs = std::sync::Arc::new(jotkit::decode(values)?);
        self.inputs_ready = true;
        Ok(())
    }`
