import type { Span } from '../v05/diagnostics'
import { SourceText } from '../v05/source'

export class ScriptError extends Error {
  file?: string
  constructor(readonly at: Span, message: string, readonly code = 'script-syntax', readonly hint?: string) {
    super(message)
  }
}

interface Token { word: string; at: Span }
export interface Named { name: string; at: Span }
export interface TypeRef extends Named { args: TypeRef[] }
export interface Parameter extends Named { type: TypeRef }
export interface FieldValue extends Named { value: Expression }

export type Expression = { at: Span } & (
  | { kind: 'number'; source: string }
  | { kind: 'bool'; value: boolean }
  | { kind: 'string'; value: string }
  | { kind: 'null' }
  | { kind: 'name'; name: string; sigil?: '&' | '$' }
  | { kind: 'list' | 'tuple'; items: Expression[] }
  | { kind: 'record'; base?: Expression; fields: FieldValue[] }
  | { kind: 'member'; object: Expression; field: string; optional: boolean }
  | { kind: 'call'; fn: Expression; args: Expression[] }
  | { kind: 'unary'; op: string; value: Expression }
  | { kind: 'binary'; op: string; left: Expression; right: Expression; binding?: Named }
  | { kind: 'lambda'; parameters: Named[]; body: Expression }
  | { kind: 'if'; test: Expression; then: Block; otherwise?: Block }
  | { kind: 'block'; body: Block }
)

export type Statement = { at: Span } & (
  | { kind: 'let'; names: Named[]; type?: TypeRef; value: Expression }
  | { kind: 'assign'; name: string; op: string; value: Expression }
  | { kind: 'return'; value?: Expression }
  | { kind: 'expr'; value: Expression; discard: boolean }
)
export type Block = Statement[]
export type Cell = Named & { kind: 'state' | 'derive' | 'let'; type?: TypeRef; value: Expression }
export type Callable = Named & { kind: 'fn' | 'action'; async?: boolean; params: Parameter[]; result?: TypeRef; body: Block }
export type RecordDecl = Named & { kind: 'record'; fields: Parameter[] }
export type ResourceDecl = Named & {
  kind: 'resource'
  type: TypeRef
  service: Named
  method: Named
  args: Expression[]
}
export type StoreDecl = Named & {
  kind: 'store'
  scope: 'app' | 'session' | 'screen'
  members: (Cell | Callable | ResourceDecl)[]
}
export type Declaration = Cell | Callable | RecordDecl | StoreDecl | ResourceDecl
export interface NamedImport { names: Named[]; specifier: string; at: Span }
export interface ViewImport extends Named { specifier: string }
export interface EventDecl extends Named { params: Parameter[] }
export interface ScriptUnit {
  imports: NamedImport[]
  views: ViewImport[]
  items: Declaration[]
  events: EventDecl[]
  exports: Set<string>
}

const operators = new Map(Object.entries({
  catch: 1, '??': 2, '||': 3, '&&': 4,
  '==': 5, '!=': 5, '<': 5, '>': 5, '<=': 5, '>=': 5,
  '+': 6, '-': 6, '*': 7, '/': 7,
}))
const reserved = new Set([
  'action', 'async', 'await', 'catch', 'derive', 'else', 'enum', 'event', 'export', 'false', 'fn',
  'from', 'if', 'import', 'let', 'match', 'null', 'prop', 'resource', 'return', 'state', 'store',
  'true', 'try', 'type', 'loop', 'while', 'for',
])
const identifier = /^[A-Za-z_]\w*$/

function lex(src: SourceText, offset: number, length: number, markup: boolean): Token[] {
  const text = src.text.slice(offset, offset + length)
  const tokens: Token[] = []
  const token = /\s+|\/\/[^\n]*|%[^\n]*|"(?:[^"\\\x00-\x1f]|\\[^\n])*"|[A-Za-z_]\w*|[0-9]+(?:\.[0-9]+)?|\.\.\.|=>|->|\?\.|\?\?|&&|\|\||[=!<>+\-*/]=|[@&$?(){}\[\],.;:+=!<>*/-]/y
  for (let i = 0; i < text.length;) {
    token.lastIndex = i
    const word = token.exec(text)?.[0]
    const start = offset + i
    if (!word || (!markup && (word === '&' || word === '$'))) {
      throw new ScriptError(src.span(start), text[i] === '"' ? 'Unclosed string or unescaped control character.' : `Unexpected script character ${JSON.stringify(text[i])}.`)
    }
    if (word.startsWith('%{')) {
      const close = src.blockCommentEnd(start, offset + length, false)
      if (close < 0) throw new ScriptError(src.span(start, start + 2), 'Close the block comment with `}%`.', 'unclosed-comment')
      i = close + 2 - offset
      continue
    }
    i += word.length
    if (/^\s/.test(word) || word.startsWith('%') || word.startsWith('//')) continue
    if (tokens.length > 100_000) throw new ScriptError(src.span(start), 'This module is too large.')
    tokens.push({ word, at: src.span(start, offset + i) })
  }
  tokens.push({ word: '', at: src.span(offset + length, offset + length) })
  return tokens
}

export function parseType(source: string, at: Span): TypeRef {
  const text = new SourceText(source, '0.6')
  return new Parser(lex(text, 0, text.length, false).map(t => ({ word: t.word, at }))).standaloneType()
}

export function isIdentifier(name: string) { return identifier.test(name) && !reserved.has(name) }

export function parseUnit(source: string, parent?: SourceText, offset = 0): ScriptUnit {
  const src = parent ?? new SourceText(source, '0.6')
  return new Parser(lex(src, offset, parent ? source.length : src.length, false)).module()
}

export function parseProps(source: string, parent: SourceText, offset: number): Parameter[] {
  return new Parser(lex(parent, offset, source.length, false)).props()
}

export function parseModule(source: string, parent?: SourceText, offset = 0): Declaration[] {
  return parseUnit(source, parent, offset).items
}

export function parseDisplay(source: string, at: Span): Expression {
  const text = new SourceText(source, '0.6')
  const tokens = lex(text, 0, text.length, true).map(t => ({ word: t.word, at }))
  return new Parser(tokens).display()
}

class Parser {
  private i = 0
  private depth = 0
  constructor(private tokens: Token[]) {}

  private token(n = 0): Token { return this.tokens[this.i + n] ?? this.tokens.at(-1)! }
  private word(n = 0) { return this.token(n).word }
  private matches(w: string) { return this.word() === w }
  private take(w: string) {
    if (!this.matches(w)) return false
    this.i++
    return true
  }
  private expect(w: string) {
    if (!this.take(w)) throw new ScriptError(this.token().at, `Expected \`${w}\`, found ${JSON.stringify(this.word() || 'end of script')}.`)
  }
  private name(): Named {
    const { word: name, at } = this.token()
    if (!identifier.test(name) || reserved.has(name)) throw new ScriptError(at, 'Expected an identifier.')
    this.i++
    return { name, at }
  }

  private sequence<T>(end: string, read: () => T): T[] {
    const values: T[] = []
    while (!this.take(end)) {
      values.push(read())
      if (this.take(end)) break
      this.expect(',')
    }
    return values
  }

  standaloneType() {
    const ref = this.type()
    this.expect('')
    return ref
  }

  private type(depth = 0): TypeRef {
    if (depth >= 48) throw new ScriptError(this.token().at, 'Type nesting is too deep.')
    const at = this.token().at
    let ref: TypeRef
    if (this.take('(')) ref = { name: 'Tuple', at, args: this.sequence(')', () => this.type(depth + 1)) }
    else {
      const name = this.name()
      const args = this.take('<') ? this.sequence('>', () => this.type(depth + 1)) : []
      ref = { ...name, args }
    }
    while (this.matches('[') || this.matches('?')) {
      if (++depth >= 48) throw new ScriptError(at, 'Type nesting is too deep.')
      if (this.take('?')) ref = { name: 'Option', at, args: [ref] }
      else {
        this.expect('[')
        this.expect(']')
        ref = { name: 'List', at, args: [ref] }
      }
    }
    return ref
  }

  private parameters(end: string): Parameter[] {
    const seen = new Set<string>()
    return this.sequence(end, () => {
      const param = this.name()
      if (seen.has(param.name)) throw new ScriptError(param.at, `Duplicate name \`${param.name}\`.`)
      seen.add(param.name)
      const optional = end === '}' && this.take('?')
      this.expect(':')
      const type = this.type()
      return { ...param, type: optional ? { name: 'Option', at: param.at, args: [type] } : type }
    })
  }

  private separator(end = ''): boolean {
    if (this.take(';')) return true
    if (!this.matches(end) && this.token().at.line === this.token(-1).at.endLine) {
      throw new ScriptError(this.token().at, 'Separate statements with a line break or semicolon.')
    }
    return false
  }

  props(): Parameter[] {
    const props: Parameter[] = []
    while (this.word()) {
      const prop = this.name()
      this.expect(':')
      props.push({ ...prop, type: this.type() })
      if (!this.take(',')) this.separator()
    }
    return props
  }

  module(): ScriptUnit {
    const imports: NamedImport[] = []
    const views: ViewImport[] = []
    const events: EventDecl[] = []
    const result: Declaration[] = []
    const visible = new Set<string>()
    while (this.take('import')) {
      const names = this.take('{') ? this.sequence('}', () => this.name()) : undefined
      const view = names ? undefined : this.name()
      if (names && !names.length) throw new ScriptError(this.token(-1).at, 'Name at least one import.')
      this.expect('from')
      const at = this.token().at
      if (!this.word().startsWith('"')) throw new ScriptError(at, 'Use a quoted module path.')
      const source = this.primary()
      if (source.kind !== 'string') throw new ScriptError(at, 'Expected a module path.')
      if (view) {
        if (!/^[A-Z]/.test(view.name)) throw new ScriptError(view.at, 'A view import needs an uppercase name.')
        views.push({ ...view, specifier: source.value })
      } else imports.push({ names: names!, specifier: source.value, at })
      this.separator()
    }
    while (this.word()) {
      if (this.matches('import')) throw new ScriptError(this.token().at, 'Imports must precede declarations.')
      const scope = this.take('@') ? this.name() : undefined
      const exported = this.take('export')
      const { word: kind, at } = this.token()
      this.i += 1
      if (scope && kind !== 'store') throw new ScriptError(scope.at, 'Only a store takes a lifetime annotation.')
      if (kind === 'store') {
        if (!scope || (scope.name !== 'screen' && scope.name !== 'session' && scope.name !== 'app')) {
          throw new ScriptError(scope?.at ?? at, 'Choose @app, @session or @screen for a local store.', 'store-scope')
        }
        if (!exported) throw new ScriptError(at, 'Declare an exported store in a .jots module.', 'store-export')
        const name = this.name()
        this.expect('{')
        const members: StoreDecl['members'] = []
        while (!this.take('}')) {
          const member = this.token()
          if (this.take('resource')) {
            const resource = this.name()
            this.expect(':')
            const type = this.type()
            this.expect('=')
            this.expect('await')
            const service = this.name()
            this.expect('.')
            const method = this.name()
            this.expect('(')
            const args = this.sequence(')', () => this.expr())
            members.push({ ...resource, kind: 'resource', type, service, method, args })
          } else {
            if (member.word !== 'state' && member.word !== 'derive' && member.word !== 'action' && member.word !== 'async') {
              throw new ScriptError(member.at, 'Declare state, derive, resource or action in a store. Put pure helpers outside it.', 'store-member')
            }
            this.i++
            members.push(this.valueDeclaration(member))
          }
          this.separator('}')
        }
        result.push({ kind, ...name, scope: scope.name, members })
      } else if (kind === 'event') {
        if (exported) throw new ScriptError(at, 'A component already exposes its declared events.')
        const name = this.name()
        this.expect('(')
        events.push({ ...name, params: this.parameters(')') })
      } else if (kind === 'type') {
        const name = this.name()
        this.expect('=')
        this.expect('{')
        result.push({ kind: 'record', ...name, fields: this.parameters('}') })
      } else result.push(this.valueDeclaration({ word: kind, at }))
      if (exported) visible.add(result.at(-1)!.name)
      this.separator()
    }
    return { imports, views, events, items: result, exports: visible }
  }

  private valueDeclaration({ word: kind, at }: Token): Cell | Callable {
    if (kind === 'state' || kind === 'derive' || kind === 'let') {
      const name = this.name()
      const type = this.take(':') ? this.type() : undefined
      this.expect('=')
      return { kind, ...name, type, value: this.expr() }
    }
    const suspends = kind === 'async'
    if (suspends) { this.expect('action'); kind = 'action' }
    if (kind === 'fn' || kind === 'action') {
      const name = this.name()
      this.expect('(')
      const params = this.parameters(')')
      const type = this.take('->') ? this.type() : undefined
      return { kind, ...name, params, result: type, body: this.block(), ...(suspends ? {async:true} : {}) }
    }
    throw new ScriptError(at, `Unsupported declaration \`${kind}\`.`)
  }

  display(): Expression {
    const e = this.expr()
    if (this.word()) throw new ScriptError(this.token().at, 'Expected a single pure expression.')
    return e
  }

  private block(): Block {
    this.expect('{')
    const statements: Statement[] = []
    while (!this.take('}')) {
      const at = this.token().at
      if (this.take('let')) {
        const names = this.take('(') ? this.sequence(')', () => this.name()) : [this.name()]
        const type = this.take(':') ? this.type() : undefined
        this.expect('=')
        statements.push({ kind: 'let', at, names, type, value: this.expr() })
      } else if (this.take('return')) {
        const empty = this.matches('}') || this.matches(';') || this.token().at.line > at.line
        statements.push({ kind: 'return', at, value: empty ? undefined : this.expr() })
      } else if (identifier.test(this.word()) && ['=', '+=', '-=', '*='].includes(this.word(1))) {
        const target = this.name()
        const op = this.word()
        this.i++
        statements.push({ kind: 'assign', ...target, op, value: this.expr() })
      } else {
        const value = this.expr()
        if (value.kind === 'member' && ['=', '+=', '-=', '*='].includes(this.word())) {
          throw new ScriptError(value.at, 'A member is read-only here. Call an action on the owning store or replace the whole record in owned state.', 'member-write')
        }
        const discard = this.separator('}')
        statements.push({ kind: 'expr', at, value, discard })
        continue
      }
      this.separator('}')
    }
    return statements
  }

  private expr(min = 0): Expression {
    if (++this.depth > 120) throw new ScriptError(this.token().at, 'Expression nesting exceeds 120 levels.')
    let left = this.primary()
    let chain = 0
    while (this.word()) {
      if (++chain > 256) throw new ScriptError(left.at, 'Split this expression into smaller values.')
      const { word: op, at } = this.token()
      if (op === '(' && at.line > this.token(-1).at.endLine) break
      if (this.take('(')) {
        left = { kind: 'call', fn: left, args: this.sequence(')', () => this.expr()), at }
      } else if (this.take('.') || this.take('?.')) {
        const field = this.word()
        if (!identifier.test(field) && !/^\d+$/.test(field)) throw new ScriptError(this.token().at, 'Expected a field name or tuple position.')
        this.i++
        left = { kind: 'member', object: left, field, optional: op === '?.', at }
      } else {
        const precedence = operators.get(op)
        if (!precedence || precedence < min) break
        if (precedence === 5 && left.kind === 'binary' && operators.get(left.op) === 5) {
          throw new ScriptError(at, 'Comparisons cannot be chained.')
        }
        this.i++
        if (op === 'catch' && isIdentifier(this.word()) && this.word(1) === '{') {
          const binding = this.name()
          left = { kind: 'binary', left, op, at, binding, right: { kind:'block', at, body:this.block() } }
        } else left = { kind: 'binary', left, right: this.expr(precedence + 1), op, at }
      }
    }
    this.depth--
    return left
  }

  private primary(): Expression {
    const { word, at } = this.token()
    if (this.take('!') || this.take('-') || this.take('try') || this.take('await')) return { kind: 'unary', op: word, value: this.expr(8), at }
    if (this.take('true') || this.take('false')) return { kind: 'bool', value: word === 'true', at }
    if (this.take('null')) return { kind: 'null', at }
    if (/^\d/.test(word)) { this.i++; return { kind: 'number', source: word, at } }
    if (word.startsWith('"')) {
      this.i++
      let value: string
      try { value = JSON.parse(word) } catch { throw new ScriptError(at, 'Invalid string escape.') }
      if (/[\ud800-\udfff]/u.test(value)) throw new ScriptError(at, 'A string must contain valid Unicode scalar values.')
      return { kind: 'string', value, at }
    }
    if (this.take('if')) {
      const test = this.expr()
      const then = this.block()
      const otherwise: Block | undefined = this.take('else')
        ? this.matches('if') ? [{ kind: 'expr', value: this.primary(), discard: false, at }] : this.block() : undefined
      return { kind: 'if', test, then, otherwise, at }
    }
    if (this.take('[')) return { kind: 'list', at, items: this.sequence(']', () => this.expr()) }
    if (this.take('{')) {
      const base = this.take('...') ? this.expr() : undefined
      if (base && !this.matches('}')) this.expect(',')
      const fields = this.sequence('}', (): FieldValue => {
        const key = this.name()
        return { ...key, value: this.take(':') ? this.expr() : { kind: 'name', ...key } }
      })
      return { kind: 'record', at, base, fields }
    }
    if (this.take('(')) {
      const items = this.sequence(')', () => this.expr())
      if (this.take('=>')) {
        const parameters = items.map(p => {
          if (p.kind !== 'name' || p.sigil) throw new ScriptError(p.at, 'A callback parameter must be a name.')
          return { name: p.name, at: p.at }
        })
        return { kind: 'lambda', parameters, body: this.lambdaBody(), at }
      }
      return items.length === 1 ? items[0]! : { kind: 'tuple', items, at }
    }
    const sigil = this.take('&') ? '&' : this.take('$') ? '$' : undefined
    const id = this.name()
    if (!sigil && this.take('=>')) return { kind: 'lambda', parameters: [id], body: this.lambdaBody(), at }
    return { kind: 'name', ...id, sigil }
  }

  private lambdaBody(): Expression {
    return this.matches('{') ? { kind: 'block', at: this.token().at, body: this.block() } : this.expr()
  }
}
