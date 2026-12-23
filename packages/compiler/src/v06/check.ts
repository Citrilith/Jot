import type { AttrNode, BlockChild, ElementNode, InlineNode, JotFile, Literal } from '../v05/ast'
import type { DiagnosticBag, Span } from '../v05/diagnostics'
import { splitPath, type Expr } from '../v05/expr'
import type { Declarations } from './declarations'
import { parseExpr } from './expressions'
import { type Type, accepts, scalarType, typeName } from './types'
import { BUILTIN_ACTIONS, isReserved, SURFACES, THEMES } from './vocab'

type Locals = ReadonlyMap<string, Type>
export type Profile = 'document' | 'template' | 'local'

/** Walk before expansion so an empty sample list or a false branch cannot hide a type error. */
export function check(
  file: JotFile, decls: Declarations, diags: DiagnosticBag, strict: boolean, profile: Profile,
): void {
  function requireType(type: Type, expected: Type, span: Span, what: string) {
    if (!accepts(expected, type)) diags.error('type-mismatch', `${what} needs ${typeName(expected)}. Received ${typeName(type)}.`, span)
  }

  function ref(sigil: '&' | '$', path: string[], span: Span, locals: Locals): Type {
    const [head, ...rest] = path
    let type = sigil === '&' ? decls.props.get(head!)?.type : locals.get(head!)
    if (!type) {
      if (sigil === '&' && (strict || profile === 'local')) {
        diags.error('unknown-input', `The type of \`&${head}\` is unknown.`, span,
          profile === 'local' ? 'Check the name or declare a state or derive value in the script.' : 'Declare its type in `>> props:` or provide an input schema.')
      }
      return 'Unknown'
    }
    for (const seg of rest) {
      if (type === 'Unknown') return type
      let field: Type | undefined
      if (type === 'String' && ['length', 'codePoints', 'utf16Length', 'byteLength'].includes(seg)) field = 'Int'
      if (typeof type !== 'string') {
        if (type.kind === 'list') field = seg === 'length' ? 'Int' : /^\d+$/.test(seg) ? type.item : undefined
        if (type.kind === 'record') field = type.fields.get(seg)
        if (type.kind === 'tuple' && /^\d+$/.test(seg)) field = type.items[Number(seg)]
      }
      if (!field) {
        diags.error('unknown-member', `${typeName(type)} has no field \`${seg}\`.`, span)
        return 'Unknown'
      }
      type = field
    }
    return type
  }

  const numeric = (t: Type) => t === 'Int' || t === 'Float' || t === 'Unknown'
  function expr(e: Expr, span: Span, locals: Locals, expected?: Type): Type {
    const infer = (value: Expr) => expr(value, span, locals)
    switch (e.kind) {
      case 'ref': return ref(e.sigil, e.path, span, locals)
      case 'lit': return scalarType(e.value)
      case 'not':
        requireType(infer(e.operand), 'Bool', span, 'Logical negation')
        return 'Bool'
      case 'cond': {
        requireType(infer(e.test), 'Bool', span, 'A condition')
        const a = expr(e.then, span, locals, expected), b = expr(e.else, span, locals, expected)
        // Each arm can independently satisfy the same parameter. Preserve
        // the first incompatible type for the argument diagnostic.
        if (expected) {
          if (!accepts(expected, a)) return a
          if (!accepts(expected, b)) return b
          return expected
        }
        if (a === 'Null') return { kind: 'optional', item: b }
        if (b === 'Null') return { kind: 'optional', item: a }
        return accepts(a, b) ? a : 'Unknown'
      }
      case 'binary': {
        const a = infer(e.left), b = infer(e.right)
        switch (e.op) {
          case '&&': case '||':
            requireType(a, 'Bool', span, e.op)
            requireType(b, 'Bool', span, e.op)
            return 'Bool'
          case '??':
            if (a === 'Null') return b
            if (typeof a !== 'string' && a.kind === 'optional') {
              if (b === 'Null') return a
              requireType(b, a.item, span, 'A null default')
              return a.item
            }
            return a
          case '==': case '!=': return 'Bool'
          case '>': case '<': case '>=': case '<=':
            if (!(numeric(a) && numeric(b)) && !(accepts('String', a) && accepts('String', b))) {
              diags.error('type-mismatch', 'Ordering requires two numbers or two strings.', span)
            }
            return 'Bool'
          default:
            if (profile === 'local' && e.op === '+' && a === 'String' && b === 'String') return 'String'
            if (!numeric(a) || !numeric(b)) diags.error('type-mismatch', 'Arithmetic requires numbers.', span)
            return a === 'Unknown' || b === 'Unknown' ? 'Unknown' : e.op === '/' || a === 'Float' || b === 'Float' ? 'Float' : 'Int'
        }
      }
    }
  }

  function expression(source: string, span: Span, locals: Locals, expected?: Type): Type {
    if (profile === 'document') diags.error('profile-mismatch', 'Computed expressions need the template or local profile.', span)
    const parsed = parseExpr(source)
    return parsed.ok ? expr(parsed.expr, span, locals, expected) : 'Unknown' // Expander reports syntax diagnostics.
  }

  function literal(value: Literal, span: Span, locals: Locals, expected?: Type): Type {
    switch (value.type) {
      case 'ref': return ref(value.sigil, splitPath(value.path), span, locals)
      case 'expr': return expression(value.source, span, locals, expected)
      case 'action': action(value.name, value.args, span, locals); return 'Unknown'
      case 'number': case 'boolean': case 'string': case 'ident': return scalarType(value.value)
      case 'length': case 'duration': return 'Float'
      default: return 'Unknown'
    }
  }

  function action(name: string, args: Literal[], span: Span, locals: Locals, event?: string) {
    const params = decls.actions.get(name)
    const builtin = Object.hasOwn(BUILTIN_ACTIONS, name) ? BUILTIN_ACTIONS[name] : undefined
    const types = args.map((v, i) => literal(v, span, locals, i === 0 && builtin?.first ? 'String' : params?.[i]))
    if (profile === 'local' && (name === 'resource.retry' || name === 'retry' && !decls.actions.has(name))) {
      if (!locals.has('#retry') || event !== 'on.press' || args.length) {
        diags.error('invalid-action', 'Use @retry without arguments on a press inside a boundary catch.', span)
      }
      return
    }
    if (builtin) {
      if (builtin.first && types.length) requireType(types[0]!, 'String', span, `@${name} argument 1`)
      return // Builder checks arity, URL and path validity.
    }
    if (isReserved(name)) {
      diags.error('invalid-action', `Unknown built-in action \`@${name}\`.`, span)
      return
    }
    if (!params) {
      const severity = strict || profile === 'local' ? 'error' : 'warning'
      diags[severity]('unknown-action', `No signature found for \`@${name}\`.`, span,
        profile === 'local' ? 'Define the action in the script or use a namespaced JotKit command.' : 'Link the handler or declare it in `>> actions:`.')
      return
    }
    const tail = params.at(-1)
    const acceptsPayload = profile === 'local' && params.length === args.length + 1 &&
      (event === 'on.submit' && typeof tail === 'object' && tail.kind === 'record' || event === 'on.input' || event === 'on.change' || event === 'on.drop')
    if (params.length !== args.length && !acceptsPayload) {
      diags.error('invalid-action', `@${name} expects ${params.length} arguments. Received ${args.length}.`, span)
    }
    params.forEach((type, i) => {
      if (types[i]) requireType(types[i]!, type, span, `@${name} argument ${i + 1}`)
    })
  }

  function text(type: Type, span: Span) {
    if (typeof type === 'string') return
    if (type.kind === 'optional') return text(type.item, span)
    diags.error('type-mismatch', `${typeName(type)} cannot be displayed as text.`, span, 'Select a field or repeat the entries with `~> for`.')
  }

  function attrs(values: AttrNode[], locals: Locals, tag: ElementNode['tag'] = null) {
    for (const a of values) {
      if (a.value.type === 'action' && a.ns === 'on') {
        action(a.value.name, a.value.args, a.valueSpan, locals, a.key)
        continue
      }
      if ((a.key === 'validate' || a.key === 'validateWith') && profile !== 'local') {
        diags.error('profile-mismatch', 'A custom validator must be compiled into a local model.', a.keySpan)
      }
      const t = literal(a.value, a.valueSpan, locals)
      if (tag === 'pagination' && ['bind','value','pages'].includes(a.key)) {
        requireType(t, 'Int', a.valueSpan, a.key)
      }
      if (tag === 'tab' && a.key === 'selected') requireType(t,'Bool',a.valueSpan,a.key)
      if (a.key === 'tooltip' || a.key === 'tooltip.title' || tag === 'breadcrumbs' && a.key === 'separator' ||
          tag === 'pagination' && ['next','previous'].includes(a.key) || tag === 'toast' && a.key === 'dismiss') {
        requireType(t,'String',a.valueSpan,a.key)
      }
      if (tag && (SURFACES.includes(tag) || tag === 'accordion' || tag === 'tab')) {
        if (['label', 'title', 'cancel', 'aria.label'].includes(a.key)) requireType(t, 'String', a.valueSpan, a.key)
        if (['multiple', 'open', 'keepOpen'].includes(a.key)) requireType(t, 'Bool', a.valueSpan, a.key)
      }
      if (a.key === 'aria.label' && values.some(x => x.key === 'drag' || x.key === 'on.drop')) {
        requireType(t, 'String', a.valueSpan, a.key)
      }
      if (tag === 'progress') {
        if ((a.key === 'value' || a.key === 'max') && !numeric(t)) {
          diags.error('type-mismatch', `Progress ${a.key} requires a number.`, a.valueSpan)
        }
        if (a.key === 'aria.label') requireType(t, 'String', a.valueSpan, a.key)
      }
      if (a.key === 'key' && t !== 'Unknown' && t !== 'Int' && t !== 'String') {
        diags.error('invalid-key', 'A key must be an Int or a nonempty String.', a.valueSpan)
      }
      if (a.key === 'bind' && profile === 'document') diags.error('profile-mismatch', 'A live binding requires local state.', a.keySpan)
      if (['disabled', 'required', 'readonly', 'persist', 'decorative'].includes(a.key)) requireType(t, 'Bool', a.valueSpan, a.key)
    }
  }

  function element(el: ElementNode, locals: Locals) {
    attrs(el.attrs, locals, el.tag)
    inline(el.content, locals)
    blocks(el.children, locals)
  }

  function inline(nodes: InlineNode[], locals: Locals) {
    for (const node of nodes) {
      switch (node.kind) {
        case 'element': element(node, locals); break
        case 'ref': text(ref(node.sigil, splitPath(node.path), node.span, locals), node.span); break
        case 'expr': text(expression(node.source, node.span, locals), node.span); break
        case 'action': action(node.name, node.args, node.span, locals); break
      }
    }
  }

  function blocks(nodes: BlockChild[], locals: Locals) {
    for (const node of nodes) {
      if (profile === 'document' && (node.kind === 'if' || node.kind === 'for')) {
        diags.error('profile-mismatch', 'Control flow needs the template or local profile.', node.span)
      }
      switch (node.kind) {
        case 'element': element(node, locals); break
        case 'textline': case 'item': inline(node.content, locals); break
        case 'boundary':
          if (profile !== 'local') {
            diags.error('profile-mismatch', 'Resource boundaries require a compiled local screen.', node.span)
            break
          }
          for (const arm of node.branches) {
            const inner = new Map(locals)
            if (arm.kind === 'catch') {
              inner.set(arm.name,'Unknown')
              inner.set('#retry','Unknown')
            }
            blocks(arm.children, inner)
          }
          break
        case 'if':
          for (const b of node.branches) {
            if (b.cond) requireType(expr(b.cond, b.span, locals), 'Bool', b.span, 'A condition')
            blocks(b.children, locals)
          }
          break
        case 'for': {
          const inner = new Map(locals)
          let list = expr(node.list, node.span, locals)
          if (typeof list !== 'string' && list.kind === 'optional') list = list.item
          const item = typeof list !== 'string' && list.kind === 'list' ? list.item : undefined
          if (!item && list !== 'Unknown') diags.error('type-mismatch', 'A loop requires a list.', node.span)
          inner.set(node.item, item ?? 'Unknown')
          if (node.index) inner.set(node.index, 'Int')
          blocks(node.children, inner)
          break
        }
      }
    }
  }

  let hasTheme = false
  for (const meta of file.meta) {
    attrs(meta.attrs, new Map())
    for (const a of meta.attrs) {
      if (a.key !== 'theme') continue
      if (hasTheme) diags.error('duplicate-attribute','Choose a single theme for the screen.',a.keySpan)
      hasTheme = true
      const key = a.value.type === 'string' || a.value.type === 'ident' ? a.value.value : ''
      if (!THEMES.some(name => name === key)) {
        diags.error('invalid-theme','Choose a theme from '+THEMES.join(', ')+'.', a.valueSpan)
      }
    }
  }
  if (file.document) blocks(file.document.children, new Map())
}
