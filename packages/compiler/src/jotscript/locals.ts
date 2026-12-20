import type { Type } from './types'
import { quoted, rustType } from './types'

/**
 * One static invocation in a checked view. A repeated invocation owns
 * separate rows indexed by its complete, typed ancestor key path.
 * All values and actions come from the compiled view, never from the DOM.
 */
export class LocalSite {
  readonly receiver: string
  private readonly key: string
  private readonly slot: string
  private readonly name: string

  constructor(id: number, private readonly props: Map<string, Type>, private readonly actions: string[]) {
    this.receiver = 'component_' + id
    this.slot = 'site_' + id
    this.key = 'identity_' + id
    this.name = 'Local_' + id
  }

  private command(action: string) {
    return '#' + this.slot + '.' + action
  }

  link(name: string, args: string[]) {
    if (!this.actions.includes(name)) return { name, args }
    return { name: this.command(name), args: [`json!(${this.key})`, ...args] }
  }

  mount(keys: string[], inputs: Map<string, string>, body: string) {
    const values = [...this.props.keys()].map(name => inputs.get(name)!)
    const args = [`self.locals.${this.slot}.get(&${this.key})`, ...values].join(',')
    return `{
      let ${this.key} = Value::Array(vec![${keys.join(',')}]).to_string();
      let ${this.receiver} = ${this.name}::open(${args});
      let rendered = ${body};
      if next_locals.${this.slot}.insert(${this.key}, ${this.receiver}).is_some() {
          return Err(Fault::new("duplicate-key","Duplicate component identity."));
      }
      rendered
    }`
  }

  declaration(fields: string[], defaults: string[], methods: string[], dispatch: string) {
    const props = [...this.props].map(([name,type]) => `p_${name}: ${rustType(type)}`)
    const parameters = ['prior: Option<&Self>', ...props]
    const names = [...this.props.keys()].map(name => 'p_' + name)
    const refresh = names.map(name => `entry.${name} = ${name};`)
    return `#[derive(Clone,Debug,PartialEq)]
struct ${this.name} { ${props.map(p => p + ',').join(' ')} ${fields.join(' ')} }
impl ${this.name} {
    fn open(${parameters.join(',')}) -> Self {
        if let Some(prior) = prior {
            let mut entry = prior.clone();
            ${refresh.join(' ')}
            entry
        } else {
            Self { ${names.map(n => n + ',').join(' ')} ${defaults.join(' ')} }
        }
    }
    ${methods.join('\n')}
    fn send(&mut self, name: &str, args: &[Value]) -> Result<(), Fault> {
        ${dispatch}
    }
}`
  }

  field() {
    return `${this.slot}: std::collections::BTreeMap<String,${this.name}>,`
  }

  arms() {
    return this.actions.map(action => `${quoted(this.command(action))} => {
        let id: String = jotkit::arg(args,0)?;
        let entry = self.locals.${this.slot}.get_mut(&id).ok_or_else(|| Fault::unknown(name))?;
        entry.send(${quoted(action)},&args[1..])
    },`)
  }
}

// render_with remains read-only for inspection. The runtime calls render_frame
// on its candidate model. Keep exactly the owners visited by a successful frame.
export function localRender(body: string) {
  return {
    helper: `fn collect_locals(&self, reads: &mut jotkit::resource::Reads, next_locals: &mut Locals) -> Result<Value, Fault> {
        ${body}
    }`,
    inspect: 'self.collect_locals(reads, &mut Locals::default())',
    publish: `
    fn render_frame(&mut self, reads: &mut jotkit::resource::Reads) -> Result<Value, Fault> {
        let mut owners = Locals::default();
        let frame = self.collect_locals(reads, &mut owners)?;
        self.locals = owners;
        Ok(frame)
    }`,
  }
}
