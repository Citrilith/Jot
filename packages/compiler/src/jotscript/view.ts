import type { BlockChild, BoundaryArm, ControlNode, ElementNode, ForNode, IfNode, JotFile } from '../v05/ast'
import { DiagnosticBag, type Span } from '../v05/diagnostics'
import type { Expr } from '../v05/expr'
import { type IRAction, type IRNode, buildDocument, literalValue } from '../v05/ir'
import { ARIA_ATTRS, TAGS, GLOBAL_ATTRS, BUILTIN_ACTIONS } from '../v06/vocab'
import { check } from '../v06/check'
import { checkForms } from '../v06/forms'
import { choices, validate } from '../v06/validate'
import { Editors, FormContract } from './forms'
import { type Env, ReadBindings, local } from './expressions'
import { type ScriptModel } from './model'
import { type Expression, isIdentifier, parseDisplay, ScriptError } from './syntax'
import { type Term, type Type, problem, quoted, rustType } from './types'
import { type Component, type RenderContext, componentModel } from './components'
import { emit, instantiate, term } from './calls'
import { Transfers } from './transfers'
import { checkSlots } from './slots'
import { skeleton } from './skeleton'

type Boundary = { arm: BoundaryArm; children: IRNode[] }[]
type Control = { boundary: Boundary } | { loop: ForNode; children: IRNode[] }
  | { branches: { branch: IfNode['branches'][number]; children: IRNode[] }[] }

// Children and attributes are already Values. Convert only raw Rust literals.
const scalar = (code: string) => '(' + code + ').into()'
const object = (entries: [string, string][]) =>
  `jotkit::object([${entries.map(([k, v]) => '(' + quoted(k) + ', ' + v + ')').join(',')}])`
const array = (items: string[]) => `Value::Array(vec![${items.join(',')}])`

/** Convert the shared parser's control expressions to the typed local expression tree. */
function condition(e: Expr, at: Span): Expression {
  switch (e.kind) {
    case 'ref': return parseDisplay(e.sigil + e.path.join('.'), at)
    case 'lit': {
      if (typeof e.value === 'number') return { kind: 'number', source: String(e.value), at }
      if (typeof e.value === 'boolean') return { kind: 'bool', value: e.value, at }
      if (typeof e.value === 'string') return { kind: 'string', value: e.value, at }
      return { kind: 'null', at }
    }
    case 'not': return { kind: 'unary', op: '!', value: condition(e.operand, at), at }
    case 'binary': return { kind: 'binary', op: e.op, left: condition(e.left, at), right: condition(e.right, at), at }
    case 'cond': return {
      kind: 'if', at, test: condition(e.test, at),
      then: [{ kind: 'expr', value: condition(e.then, at), at, discard: false }],
      otherwise: [{ kind: 'expr', value: condition(e.else, at), at, discard: false }],
    }
  }
}

/**
 * Local markup uses the same vocabulary and IR normalization as a template. Synthetic control
 * nodes live only in this builder. A delivered document contains values and event descriptions.
 */
export class View {
  private controls = new WeakMap<IRNode, Control>()
  private origins = new WeakMap<IRNode, ElementNode>()
  private components = new WeakMap<IRNode, Component>()
  private transfers: Transfers
  private sources = new WeakMap<IRNode, string>()
  private targets = new WeakMap<IRAction, string>()
  private editors: Editors
  private form?: FormContract

  constructor(private model: ScriptModel, private bag: DiagnosticBag, private fallback: Span,
              private features: Set<string>, private context: RenderContext) {
    this.transfers = this.context.transfers ?? new Transfers()
    this.editors = new Editors(model, bag, features)
  }

  private prepare(file: JotFile) {
    const { model, bag } = this
    const { breakpoints, src, styles, views, filename, parts, events } = this.context
    file = styles.apply(file, src, bag, { views, filename, parts, child: !!events })
    check(file, model.declarations, bag, true, 'local')
    checkSlots(file, bag)
    checkForms(file, bag, field => {
      if (!this.context.events) this.editors.prepare(field)
    })
    for (const m of file.meta) for (const a of m.attrs) {
      if (a.value.type === 'ref' || a.value.type === 'expr') bag.error('local-meta', 'Local metadata must be static.', a.valueSpan)
    }
    const body = buildDocument(file, bag, breakpoints, 'template', {
      tags: TAGS, globals: GLOBAL_ATTRS, aria: ARIA_ATTRS, builtins: BUILTIN_ACTIONS,
      control: (n, build) => this.control(n, build),
      component: (n, parent, allowed) => {
        if (!n.tag) return
        const component = this.context.views.get(n.tag)
        if (!component) return
        if (allowed) problem(n.tagSpan, `Use a built-in child inside \`${parent}\`.`)
        const marker: IRNode = { tag: n.tag }
        if (n.attrs.some(a => a.key === 'key')) marker.attrs = { key: true }
        this.components.set(marker, component)
        this.origins.set(marker, n)
        return marker
      },
      options: (value, span) => choices(value, span, bag),
      binding(a) {
        const name = a.value.type === 'ref' && a.value.sigil === '&' ? a.value.path : ''
        if (!model.cells.get(name)?.writable) {
          bag.error('invalid-binding', 'A binding needs a writable state name.', a.valueSpan)
          return
        }
        return name
      },
      checkNode: (el, node) => {
        this.origins.set(node, el)
        const pieces = styles.pieces(el)
        if (pieces) node.parts = pieces
        if (this.context.events && (node.tag === 'form' || node.tag === 'field')) {
          bag.error('component-form', 'Keep forms and fields on the screen in this component preview.', el.tagSpan)
        }
        validate(el, node, true, bag)
        for (const a of el.attrs) {
          if (a.ns !== 'data' || (a.value.type !== 'ref' && a.value.type !== 'expr')) continue
          if ((node.tag !== 'flex' && node.tag !== 'section') || typeof node.attrs?.part !== 'string') {
            bag.error('local-data', 'Dynamic data needs a named flex or section part.', a.valueSpan)
          }
        }
      },
    })
    return body
  }

  compile(file: JotFile, capture?: (document: unknown) => void): string | null {
    const body = this.prepare(file)
    if (this.bag.hasErrors()) return null
    const env: Env = { vars: new Map(), scope: 'display' }
    const entries: [string, string][] = [['jotl', scalar('"0.6"')]]
    for (const [k, v] of Object.entries(body)) {
      entries.push([k, k === 'children' ? this.children(body.children, env) : this.value(v, env, this.fallback)])
    }
    if (capture) capture({ ...body, jotl: '0.6', children: this.preview(body.children) })
    const frame = this.located(object(entries), this.fallback)
    if (this.context.sequence.resources) {
      return `let mut root = jotkit::resource::Boundary::default();
        let boundary = &mut root;
        let view = ${frame};
        Ok(root.finish(view))`
    }
    return `Ok(${frame})`
  }

  private located(code: string, spot: Span): string {
    const { diagnosticFile, filename } = this.context
    if (!diagnosticFile) return code
    const basename = (filename ?? diagnosticFile).split(/[/\\]/).pop()!
    const file = /^[A-Za-z0-9_ .-]{1,128}\.jot$/.test(basename) ? basename : 'screen.jot'
    // The browser model and public markup contain no filenames or coordinates.
    return `{ let site_node = ${code};
      #[cfg(not(target_arch = "wasm32"))]
      let site_node = {
        let mut marked = site_node;
        marked["_jot_position"] = json!({"file":${quoted(file)},"line":${spot.line},"column":${spot.column}});
        marked
      };
      site_node }`
  }

  private slot = 0
  /** Reuse the checked tree. Only control flow and expressions need to remain executable. */
  private preview(nodes: IRNode[]): unknown[] {
    return nodes.map(n => {
      const control = this.controls.get(n)
      if (control) {
        if ('boundary' in control) throw new ScriptError(control.boundary[0]!.arm.span, 'Resource boundaries need a compiled local host.', 'preview-boundary')
        if ('branches' in control) return {
          $if: control.branches.map(({ branch, children }) => ({
            test: branch.cond ? condition(branch.cond, branch.span) : undefined, children: this.preview(children),
          })),
        }
        const { loop, children } = control
        return { $for: condition(loop.list, loop.span), item: loop.item, index: loop.index, children: this.preview(children) }
      }
      const el = this.origins.get(n)
      const at = el?.tagSpan ?? this.fallback
      if (n.tag === 'image' || n.tag === 'link' || n.tag === 'video' || n.tag === 'audio') {
        throw new ScriptError(at, 'The offline playground does not open links or load media. Use a local project.', 'preview-media')
      }
      if (n.attrs?.pattern !== undefined) throw new ScriptError(at, 'Use a local build for pattern validation.', 'preview-pattern')
      if (n.attrs?.name && (typeof n.attrs.name !== 'string' || n.attrs.name.endsWith('[]'))) {
        throw new ScriptError(at, 'Use a local build for dynamic names and form collections.', 'preview-collection')
      }
      const lower = (v: unknown): unknown => {
        if (Array.isArray(v)) return v.map(lower)
        if (!v || typeof v !== 'object') return v
        if ('ref' in v && typeof v.ref === 'string' && 'sigil' in v && (v.sigil === '&' || v.sigil === '$')) {
          return { $expr: parseDisplay(v.sigil + v.ref, at) }
        }
        if ('expr' in v && typeof v.expr === 'string') return { $expr: parseDisplay(v.expr, at) }
        return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, lower(x)]))
      }
      const { children, content, on, ...rest } = n
      const node: Record<string, unknown> = { _slot: this.slot++, ...lower(rest) as object }
      for (const attr of el?.attrs ?? []) {
        if (attr.ns === 'data' && (attr.value.type === 'ref' || attr.value.type === 'expr')) {
          node.data = { ...node.data as object, [attr.name]:lower(literalValue(attr.value)) }
        }
      }
      if (this.sources.has(n)) {
        const attrs = node.attrs as Record<string, unknown>
        node._drag = { kind:this.sources.get(n), value:attrs.drag }
        delete attrs.drag
      }
      if (el && n.tag === 'field') node.$mapping = this.editors.mapping(el)
      if (on) node.on = Object.fromEntries(Object.entries(on).map(([event, a]) => {
        if (Object.hasOwn(BUILTIN_ACTIONS, a.action) && !a.action.startsWith('form.')) {
          throw new ScriptError(at, 'Use a local project for actions that need a host adapter.', 'preview-host')
        }
        const signature = this.model.types.signatures.get(a.action)
        const payload = signature && ['submit', 'input', 'change'].includes(event)
          ? signature.params.length === (a.args?.length ?? 0) + 1 : undefined
        return [event, { action: a.action, args: lower(a.args), payload, kind:this.targets.get(a) }]
      }))
      if (children) node.children = this.preview(children)
      if (content) node.content = content.map(v => typeof v !== 'string' && 'tag' in v ? this.preview([v])[0] : lower(v))
      return node
    })
  }

  private control(n: ControlNode, build: (children: BlockChild[]) => IRNode[]): IRNode {
    const marker: IRNode = { tag: '$control' }
    if (n.kind === 'for') this.controls.set(marker, { loop: n, children: build(n.children) })
    else if (n.kind === 'boundary') {
      this.context.sequence.resources = true
      this.controls.set(marker, { boundary: n.branches.map(arm => ({ arm, children: build(arm.children) })) })
    } else this.controls.set(marker, { branches: n.branches.map(branch => ({ branch, children: build(branch.children) })) })
    return marker
  }

  private dynamic(v: unknown, env: Env, at: Span, expected?: Type): Term | undefined {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return
    if ('ref' in v && typeof v.ref === 'string' && 'sigil' in v && (v.sigil === '&' || v.sigil === '$')) {
      return this.model.expression(parseDisplay(v.sigil + v.ref, at), env, expected)
    }
    if ('expr' in v && typeof v.expr === 'string') return this.model.expression(parseDisplay(v.expr, at), env, expected)
  }

  private value(v: unknown, env: Env, at: Span, expected?: Type): string {
    const term = this.dynamic(v, env, at, expected)
    if (term) return `json!(${term.code})`
    if (Array.isArray(v)) return array(v.map(x => this.value(x, env, at)))
    if (v && typeof v === 'object') return object(Object.entries(v).map(([key, x]) => [key, this.value(x, env, at)]))
    if (typeof v === 'string') return `json!(${quoted(v)})`
    if (v === null) return 'Value::Null'
    if (typeof v === 'boolean') return `json!(${v})`
    if (typeof v === 'number' && Number.isFinite(v)) {
      if (expected === 'Int' && (!Number.isInteger(v) || v > 2147483647 || v < -2147483648)) problem(at, 'Int arguments must fit in 32 bits.')
      if (Number.isInteger(v) && !Number.isSafeInteger(v)) problem(at, 'This integer cannot be encoded without losing precision.')
      return `json!(${v}${Number.isInteger(v) ? '_i64' : '_f64'})`
    }
    return problem(at, 'Unsupported local value.')
  }

  private action(a: IRAction, env: Env, at: Span, event: string): string | undefined {
    if (a.action === 'resource.retry' || a.action === 'retry' && !this.model.declarations.actions.has('retry')) {
      if (!env.retry || event !== 'press' || a.args?.length) problem(at, 'Use @retry on a press inside a boundary catch.')
      return env.retry + '.retry()'
    }
    const handler = this.context.events?.get(a.action)
    if (handler) {
      if (event !== 'press') problem(at, 'Component events currently emit from on.press.')
      return emit(handler, a.args ?? [], this.model, env, at)
    }
    const signature = this.model.types.signatures.get(a.action)
    if (signature?.async) this.context.sequence.asyncEvents.add(a.action)
    if (signature?.async && event !== 'press' && event !== 'submit') {
      problem(at, 'Use an async action on a press or form submit.')
    }
    const link = this.model.link(a.action, (a.args ?? []).map((x, i) => this.value(x, env, at, signature?.params[i]?.type)))
    const entries: [string, string][] = [['action', scalar(quoted(link.name))]]
    if (event === 'drop') {
      if (signature?.kind !== 'action' || signature.params.length !== (a.args?.length ?? 0) + 1) {
        problem(at, 'A drop needs a local action. Leave its final parameter for the dragged value.')
      }
      const kind = this.transfers.add(false, signature.params.at(-1)!.type, at, this.context.filename)
      entries.push(['kind', scalar(quoted(kind))])
      this.targets.set(a, kind)
    }
    if (signature && ['submit', 'change', 'input'].includes(event)) {
      entries.push(['payload', scalar(String(signature.params.length === (a.args?.length ?? 0) + 1))])
    }
    if (a.args || link.args.length) entries.push(['args', array(link.args)])
    return object(entries)
  }

  private attributes(n: IRNode, env: Env, at: Span, extraKey?: Term): string {
    const attrs = n.attrs ?? {}
    const entries: [string, string][] = []
    const el = this.origins.get(n)
    const options = n.tag === 'field' && el ? this.editors.inspect(el, n, this.form, v => this.dynamic(v, env, at)) : undefined
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'drag') continue
      if (k === 'options' && options) {
        entries.push([k, options])
        continue
      }
      if (k === 'bind') {
        if (typeof v !== 'string' || attrs.value !== undefined) problem(at, 'Use a writable binding or an initial value, choosing one.')
        const cell = this.model.cells.get(v)!
        entries.push(['value', `json!(${cell.code})`])
      }
      const expected = ['disabled', 'required', 'readonly', 'persist', 'open', 'multiple', 'selected'].includes(k) ? 'Bool'
        : n.tag === 'pagination' && (k === 'value' || k === 'pages') ? 'Int' : undefined
      entries.push([k, this.value(v, env, at, expected)])
    }
    if (extraKey && attrs.key === undefined) entries.push(['key', `json!(${extraKey.code})`])
    return object(entries)
  }

  private mount(component: Component, element: ElementNode, env: Env, key?: Term): string {
    if (++this.context.sequence.mounts > 2048) problem(element.tagSpan, 'There are too many component instantiations.')
    const call = instantiate(component, element, this.model, env, this.context, key)
    const model = componentModel(component, call.props, this.context.sequence.mounts)
    if (model.site) this.context.sequence.locals.push(model)
    const bag = new DiagnosticBag(component.filename)
    const child = new View(model, bag, component.at, this.features, {
      ...this.context, filename: component.filename, views: component.children, events: call.events,
      src: component.src, parts: this.context.styles.parts(element),
    })
    try {
      component.checked = true
      const frame = child.prepare(component.file)
      if (bag.hasErrors()) return 'Value::Null'
      const body = child.node(frame.children[0]!, { vars: new Map(), scope: 'display', reads: env.reads,
        ownerKeys:env.ownerKeys, customLoading:env.customLoading }, call.key, true)
      const ancestors = env.ownerKeys ?? []
      const path = call.key ? [...ancestors, `json!(${call.key.code})`] : ancestors
      const mounted = model.site ? model.site.mount(path, call.props, body) : body
      return `{ ${call.variables.join(' ')} ${mounted} }`
    } catch (error) {
      if (error instanceof ScriptError) error.file ??= component.filename
      throw error
    } finally { this.bag.items.push(...bag.items) }
  }

  private node(n: IRNode, env: Env, extraKey?: Term, scope = false): string {
    const el = this.origins.get(n)
    const component = this.components.get(n)
    if (component) return this.mount(component, el!, env, extraKey)
    const at = el?.tagSpan ?? this.fallback
    const outer = this.form
    if (n.tag === 'form') this.form = new FormContract('groups_' + this.context.sequence.next++, this.model, n, at)
    // Static identities separate mutually exclusive branches. The runtime strips these internal slots.
    const entries: [string, string][] = [['tag', scalar(quoted(n.tag))], ['_slot', scalar(String(this.context.sequence.next++))]]
    if (scope) entries.push(['_scope', scalar('true')])
    if (n.variant) entries.push(['variant', scalar(quoted(n.variant))])
    if (n.attrs?.drag !== undefined) {
      const spot = el?.attrs.find(a => a.key === 'drag')?.valueSpan ?? at
      const value = term(this.model, env, n.attrs.drag, spot)
      const kind = this.transfers.add(true, value.type, spot, this.context.filename)
      this.sources.set(n, kind)
      entries.push(['_drag', object([['kind', scalar(quoted(kind))], ['value', `json!(${value.code})`]])])
    }
    if (n.attrs || extraKey || n.tag === 'field') entries.push(['attrs', this.attributes(n, env, at, extraKey)])
    for (const key of ['responsive', 'parts'] as const) {
      if (n[key]) entries.push([key, this.value(n[key], env, at)])
    }
    if (n.aria) entries.push(['aria', object(Object.entries(n.aria).map(([key,v]) => {
      const spec = ARIA_ATTRS[key]
      const spot = el?.attrs.find(a=>a.key === 'aria.'+key)?.valueSpan ?? at
      const expect = spec?.kind === 'boolean' ? 'Bool' : spec?.kind === 'string' ? 'String' : undefined
      return [key,this.value(v,env,spot,expect)]
    }))])
    // The template pass defers references. Resolve host properties in the
    // lexical scope of this node, including the current keyed loop item.
    const data: [string, string][] = Object.entries(n.data ?? {}).map(([key, v]) => [key,this.value(v,env,at)])
    for (const attr of el?.attrs ?? []) {
      if (attr.ns !== 'data' || (attr.value.type !== 'ref' && attr.value.type !== 'expr')) continue
      const value = this.dynamic(literalValue(attr.value),env,attr.valueSpan)
      if (!value || typeof value.type !== 'string' || value.type === 'Unit') {
        throw new ScriptError(attr.valueSpan, 'A host property must be a String, Bool, Int or Float.', 'local-data')
      }
      data.push([attr.name, `json!(${value.code})`])
    }
    if (data.length) entries.push(['data',object(data)])
    if (n.tag === 'pagination' && n.on?.change) {
      const action = n.on.change
      const sig = this.model.types.signatures.get(action.action)
      if (sig?.kind !== 'action' || sig.params.length !== (action.args?.length ?? 0) + 1 || sig.params.at(-1)?.type !== 'Int') {
        problem(at, 'The final parameter of a pagination action must be the new Int page number.')
      }
    }
    if (n.on) {
      const handlers: [string, string][] = []
      for (const [event, action] of Object.entries(n.on)) {
        const spot = el?.attrs.find(a => a.key === 'on.' + event)?.valueSpan ?? at
        const handler = this.action(action, env, spot, event)
        if (handler) handlers.push([event, handler])
      }
      if (handlers.length) entries.push(['on', object(handlers)])
    }
    if (n.children) {
      // A child can sit inside a keyed wrapper instead of owning the row.
      // Retain each key as a JSON scalar, so 1 and "1" differ, and keep
      // ancestors when descending into nested lists.
      const key = n.attrs?.key !== undefined ? this.value(n.attrs.key, env, at) : extraKey && `json!(${extraKey.code})`
      const nested = key ? { ...env, ownerKeys:[...env.ownerKeys ?? [], key] } : env
      entries.push(['children', this.children(n.children, nested)])
    }
    if (n.content) entries.push(['content', array(n.content.map(s => {
      if (typeof s === 'string') return `json!(${quoted(s)})`
      if ('tag' in s) return this.node(s, env)
      if ('action' in s) return problem(at, 'Use a button.link for an inline action.')
      return `json!(jotkit::text(${this.value(s, env, at)})?)`
    }))])
    // Synthesized wrappers (for example a text paragraph inside a link)
    // inherit the nearest authored parent's position in the sidecar.
    const code = el ? this.located(object(entries), at) : object(entries)
    if (n.tag === 'form') {
      const contract = this.form!
      contract.finish()
      this.form = outer
      const groups = contract.groups
      return `{ let mut ${groups}: Vec<String> = Vec::new();
        let mut form = ${code};
        if !${groups}.is_empty() && form["attrs"]["disabled"] != true {
          form["attrs"]["collections"] = json!(${groups});
        }
        form }`
    }
    if (n.tag === 'field' && outer && n.attrs?.name !== undefined) {
      const groups = outer.groups
      return `{ let field = ${code};
        if field["attrs"]["disabled"] != true {
          if let Some(name) = field["attrs"]["name"].as_str().and_then(|s|s.strip_suffix("[]")) {
            if !${groups}.iter().any(|s|s == name) { ${groups}.push(name.to_owned()); }
          }
        }
        field }`
    }
    return code
  }

  /** An active loop with zero items still owns its collection, even though it emits no rows. */
  private emptyGroups(nodes: IRNode[], env: Env): string {
    if (!this.form) return ''
    const groups = this.form.groups
    return nodes.map(n => {
      if (this.controls.has(n) || n.tag === 'form') return ''
      if (n.tag !== 'field') return this.emptyGroups(n.children ?? [], env)
      const name = n.attrs?.name
      if (typeof name !== 'string' || !name.endsWith('[]') || n.attrs?.disabled === true) return ''
      const active = n.attrs?.disabled
      const at = this.origins.get(n)?.tagSpan ?? this.fallback
      const independent = active && typeof active === 'object' && !Array.isArray(active) &&
        (active.sigil === '&' || typeof active.expr === 'string' && !active.expr.includes('$'))
      const condition = independent ? `!(${this.dynamic(active, env, at, 'Bool')!.code}) && ` : ''
      const key = quoted(name.slice(0, -2))
      return `if ${condition}!${groups}.iter().any(|s|s == ${key}) { ${groups}.push(String::from(${key})); }`
    }).join('\n')
  }

  private children(nodes: IRNode[], env: Env): string {
    if (!this.context.sequence.resources && !nodes.some(node => this.controls.has(node))) return array(nodes.map(n => this.node(n, env)))
    const into = 'nodes_' + this.context.sequence.next++
    return `{ let mut ${into}: Vec<Value> = Vec::new(); ${this.push(nodes, env, into)} Value::Array(${into}) }`
  }

  private boundary(arms: Boundary, env: Env, into: string, row?: Term): string {
    const id = this.context.sequence.next++
    const state = 'status_' + id
    const items = 'content_' + id
    const customLoading = env.customLoading || arms.some(({arm}) => arm.kind === 'loading')
    const inner = this.push(arms[0]!.children, { ...env, customLoading }, items, row)
    const bubble = `boundary.bubble(${state});`
    let loading = bubble
    if (this.context.skeletons && !customLoading) {
      const layout = skeleton(arms[0]!.children, node => {
        const control = this.controls.get(node)
        if (!control || 'branches' in control) return
        if ('loop' in control) return { children: control.children, repeat: true }
        return { children: control.boundary[0]!.children }
      })
      loading = `${into}.push(${this.value(layout, env, arms[0]!.arm.span)});`
    }
    let refreshing = bubble
    const handlers: string[] = []
    for (const { arm, children } of arms.slice(1)) {
      if (arm.kind === 'loading') loading = this.push(children, env, into, row)
      if (arm.kind === 'refreshing') refreshing = this.push(children, env, into, row)
      if (arm.kind !== 'catch') continue
      if (!isIdentifier(arm.name)) problem(arm.span, 'Choose an error binding name.')
      const type = this.model.types.resolve({ name: arm.type, at: arm.span, args: [] })
      if (type === 'Unit' || typeof type === 'object' && type.kind === 'result') problem(arm.span, 'Catch a service error type.')
      const scope = { ...env, vars: new Map(env.vars), retry: state }
      const name = 'error_' + id
      local(scope, { name: arm.name, at: arm.span }, type, '(*' + name + ')')
      handlers.push(`if let Some(${name}) = ${state}.error::<${rustType(type)}>() {
          ${this.push(children, scope, into, row)}
        } else `)
    }
    return `{
      let mut ${state} = jotkit::resource::Boundary::default();
      let mut ${items}: Vec<Value> = Vec::new();
      { let boundary = &mut ${state}; ${inner} }
      if ${state}.visible() { ${into}.extend(${items}); }
      if ${state}.failed() {
        ${handlers.join('')}{ ${bubble} }
      } else if ${state}.loading() {
        ${loading}
      } else if ${state}.refreshing() {
        ${refreshing}
      }
    }`
  }

  private push(nodes: IRNode[], env: Env, into: string, row?: Term): string {
    return nodes.map(n => {
      const c = this.controls.get(n)
      const reads = new ReadBindings('data_' + this.context.sequence.next)
      const unit = { ...env, reads }
      if (!c) {
        let key: Term | undefined
        if (row && n.attrs?.key === undefined) {
          const at = this.origins.get(n)?.tagSpan ?? this.fallback
          if (nodes.length !== 1 || typeof row.type === 'string' || row.type.kind !== 'record' || !row.type.fields.has('id')) {
            problem(at, 'This row needs an explicit key or a single record with an id.')
          }
          key = this.model.field(row, 'id', at)
          if (key.type !== 'Int' && key.type !== 'String') problem(at, 'An inferred row id must be Int or String.')
        }
        return reads.guard(`${into}.push(${this.node(n, unit, key)});`)
      }
      if ('boundary' in c) return this.boundary(c.boundary, env, into, row)
      if ('branches' in c) {
        const parts = c.branches.map(({ branch, children }) => {
          const tests = new ReadBindings('test_' + this.context.sequence.next)
          const expr = branch.cond ? this.model.expression(condition(branch.cond, branch.span), { ...env, reads: tests }, 'Bool') : undefined
          return { tests, test: expr ? `if ${expr.code} ` : '', body: this.push(children, env, into, row) }
        })
        return parts.reduceRight((tail, { tests, test, body }) =>
          tests.guard(`${test}{ ${body} }${tail ? ' else ' + tail : ''}`), '')
      }
      const { loop, children } = c
      const seq = this.model.expression(condition(loop.list, loop.span), unit)
      const type = seq.type
      const nullable = typeof type !== 'string' && type.kind === 'option'
      const list = nullable ? type.item : type
      if (typeof list === 'string' || list.kind !== 'list') problem(loop.span, 'A loop requires a list.')
      const inner = { ...env, vars: new Map(env.vars) }
      const id = this.context.sequence.next++
      local(inner, { name: loop.item, at: loop.span }, list.item, 'row_' + id)
      if (loop.index) local(inner, { name: loop.index, at: loop.span }, 'Int', `(index_${id} as i32)`)
      const item = inner.vars.get(loop.item)!
      const empty = this.emptyGroups(children, unit)
      return reads.guard(`{ let items_${id} = (${seq.code})${nullable ? '.unwrap_or_default()' : ''};
        ${empty ? `if items_${id}.is_empty() { ${empty} }` : ''}
        for (index_${id}, row_${id}) in items_${id}.into_iter().enumerate() {
          ${this.push(children, inner, into, item)}
        }
      }`)
    }).join('\n')
  }
}
