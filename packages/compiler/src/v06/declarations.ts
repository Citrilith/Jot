import type { DeclarationBlock, JotFile } from '../v05/ast'
import { DiagnosticBag, type Span } from '../v05/diagnostics'
import { SourceText } from '../v05/source'
import { type Type, typeName } from './types'
import { isReserved } from './vocab'

export interface Declarations {
  props: Map<string, { type: Type; span: Span }>
  actions: Map<string, Type[]>
  /** Inline declaration locations for tooling. Imported entries use their import site. */
  actionSites?: Map<string, Span>
  /** Keep display names for call hints without changing the runtime type contract. */
  actionParameters?: Map<string, { name: string; span: Span }[]>
}

export interface InterfaceOptions {
  /** Schemas already supplied by a parent, JotScript link or application host. */
  props?: Readonly<Record<string, string>>
  actions?: Readonly<Record<string, readonly string[]>>
  /** Declaration-only sources. The platform-neutral compiler never resolves paths or runs modules. */
  modules?: Readonly<Record<string, string>>
  readModule?: (specifier: string) => string | undefined
}

class SyntaxProblem extends Error {
  constructor(message: string, readonly span: Span) { super(message) }
}

/** A small declaration grammar shared by inline blocks, imported interfaces and host signatures. */
class Reader {
  private i = 0
  private readonly tokens: { word: string; span: Span }[] = []
  private readonly eof: Span
  readonly types = new Map<string, Type>()

  constructor(text: string, source: SourceText, offset = 0) {
    const words = /%[^\n]*|\/\/[^\n]*|[A-Za-z_]\w*|[^\s]/g
    let match: RegExpExecArray | null
    while ((match = words.exec(text))) {
      const word = match[0]
      const start = offset + match.index
      if (word.startsWith('%{')) {
        const end = source.blockCommentEnd(start, offset + text.length, false)
        if (end < 0) throw new SyntaxProblem('Close the block comment with `}%`.', source.span(start, start + 2))
        words.lastIndex = end + 2 - offset
        continue
      }
      if (word.startsWith('%') || word.startsWith('//')) continue
      this.tokens.push({ word, span: source.span(start, start + word.length) })
    }
    this.eof = source.span(offset + text.length, offset + text.length)
  }

  get word(): string { return this.tokens[this.i]?.word ?? '' }
  get span(): Span { return this.tokens[this.i]?.span ?? this.eof }
  fail(message: string): never { throw new SyntaxProblem(message, this.span) }

  take(word: string): boolean {
    if (this.word !== word) return false
    this.i += 1
    return true
  }

  expect(word: string): void {
    if (!this.take(word)) this.fail(`Expected \`${word}\` in this declaration.`)
  }

  name(): string {
    const name = this.word
    if (!/^[A-Za-z_]\w*$/.test(name)) this.fail('Expected a name in this declaration.')
    this.i += 1
    return name
  }

  finish(): void {
    if (this.word) this.fail(`Unexpected \`${this.word}\` after the declaration.`)
  }

  private fields(end: string, depth: number, params?: { name: string; span: Span }[]): Map<string, Type> {
    const fields = new Map<string, Type>()
    while (!this.take(end)) {
      const start = this.span
      const name = this.name()
      if (fields.has(name)) throw new SyntaxProblem(`Duplicate field \`${name}\`.`, start)
      this.expect(':')
      fields.set(name, this.type(depth + 1))
      params?.push({name,span:start})
      if (this.take(end)) break
      this.expect(',')
    }
    return fields
  }

  type(depth = 0): Type {
    if (depth > 48) this.fail('Type nesting exceeds the limit of 48.')
    let result: Type
    if (this.take('{')) result = { kind: 'record', fields: this.fields('}', depth) }
    else if (this.take('(')) {
      const items = [this.type(depth + 1)]
      while (this.take(',')) items.push(this.type(depth + 1))
      this.expect(')')
      if (items.length === 1) this.fail('A tuple needs at least two entries.')
      result = { kind: 'tuple', items }
    } else if (this.take('List')) {
      this.expect('<')
      result = { kind: 'list', item: this.type(depth + 1) }
      this.expect('>')
    } else {
      const start = this.span
      const name = this.name()
      if (name === 'String' || name === 'Bool' || name === 'Int' || name === 'Float') result = name
      else {
        const alias = this.types.get(name)
        if (!alias) throw new SyntaxProblem(`Unknown type \`${name}\`.`, start)
        result = alias
      }
    }
    while (this.word === '?' || this.word === '[') {
      if (++depth > 48) this.fail('Type nesting exceeds the limit of 48.')
      if (this.take('?')) result = { kind: 'optional', item: result }
      else {
        this.expect('[')
        this.expect(']')
        result = { kind: 'list', item: result }
      }
    }
    return result
  }

  signature() {
    const span = this.span
    let name = this.name()
    while (this.take('.')) name += '.' + this.name()
    this.expect('(')
    const parameters: { name:string; span:Span }[] = []
    const types = [...this.fields(')', 0, parameters).values()]
    return { name, types, span, parameters }
  }

  /** Inline entries are separated by a newline or comma. */
  separator(): void {
    if (!this.word || this.take(',')) return
    if (this.span.line === this.tokens[this.i - 1]?.span.endLine) this.fail('Put each declaration on its own line.')
  }
}

function addAction(decls: Declarations, name: string, types: Type[], span: Span): void {
  if (isReserved(name)) throw new SyntaxProblem(`The action namespace in \`@${name}\` belongs to JotKit.`, span)
  if (decls.actions.has(name)) throw new SyntaxProblem(`Action \`@${name}\` is declared twice.`, span)
  decls.actions.set(name, types)
  decls.actionSites?.set(name, span)
}

function addProp(decls: Declarations, name: string, type: Type, span: Span): void {
  if (decls.props.has(name)) throw new SyntaxProblem(`Input \`${name}\` is declared twice.`, span)
  decls.props.set(name, { type, span })
}

function check(diags: DiagnosticBag, read: () => void): void {
  try { read() } catch (error) {
    if (!(error instanceof SyntaxProblem)) throw error
    diags.error('invalid-declaration', error.message, error.span)
  }
}

function readImported(
  kind: 'props' | 'actions', block: DeclarationBlock, decls: Declarations, options: InterfaceOptions, diags: DiagnosticBag,
): void {
  const attrs = new Map<string, string>()
  for (const a of block.attrs) {
    if (a.breakpoint || (a.key !== 'from' && !(a.key === 'type' && kind === 'props')) ||
        a.value.type !== 'string' || !a.value.value.trim() || attrs.has(a.key)) {
      throw new SyntaxProblem(`Invalid attribute \`${a.key}\` on \`>> ${kind}\`.`, a.span)
    }
    attrs.set(a.key, a.value.value)
  }
  const from = attrs.get('from')
  if (!from || !from.endsWith('.jots') || (kind === 'props' && !attrs.has('type'))) {
    throw new SyntaxProblem(`Use an inline \`>> ${kind}:\` block or provide a .jots source${kind === 'props' ? ' and type name' : ''}.`, block.span)
  }
  let text: string | undefined
  try {
    text = options.modules && Object.hasOwn(options.modules, from) ? options.modules[from] : options.readModule?.(from)
  } catch (error) {
    throw new SyntaxProblem(`Cannot read \`${from}\`. ${String(error)}`, block.span)
  }
  if (text === undefined) throw new SyntaxProblem(`Declaration module \`${from}\` was not found.`, block.span)

  const module = new SourceText(text, '0.6')
  const imported = new DiagnosticBag(from)
  check(imported, () => {
    const reader = new Reader(module.text, module)
    const exported = new Set<string>()
    while (reader.word) {
      const visible = reader.take('export')
      if (reader.take('type')) {
        const name = reader.name()
        if (reader.types.has(name)) reader.fail(`Type \`${name}\` is declared twice.`)
        reader.expect('=')
        reader.types.set(name, reader.type())
        if (visible) exported.add(name)
      } else {
        reader.expect('declare')
        reader.expect('action')
        const { name, types, span, parameters } = reader.signature()
        if (visible && kind === 'actions') {
          addAction(decls, name, types, span)
          decls.actionParameters?.set(name, parameters)
        }
      }
      reader.take(';')
    }
    if (kind === 'props') {
      const name = attrs.get('type')!
      const record = reader.types.get(name)
      if (!exported.has(name) || !record || typeof record === 'string' || record.kind !== 'record') {
        throw new SyntaxProblem(`\`${name}\` must be an exported record type.`, module.span(0, 0))
      }
      for (const [key, type] of record.fields) addProp(decls, key, type, block.span)
    }
  })
  diags.items.push(...imported.items)
}

function hostType(source: string, span: Span): Type {
  try {
    const r = new Reader(source, new SourceText(source, '0.6'))
    const result = r.type()
    r.finish()
    return result
  } catch (error) {
    if (error instanceof SyntaxProblem) throw new SyntaxProblem(error.message, span)
    throw error
  }
}

export function declarations(file: JotFile, src: SourceText, options: InterfaceOptions, diags: DiagnosticBag): Declarations {
  const result: Declarations = { props: new Map(), actions: new Map(), actionSites: new Map(), actionParameters: new Map() }
  const position = file.document?.span ?? src.span(0)
  for (const [name, type] of Object.entries(options.props ?? {})) {
    check(diags, () => addProp(result, name, hostType(type, position), position))
  }
  for (const [name, params] of Object.entries(options.actions ?? {})) {
    check(diags, () => addAction(result, name, params.map(x => hostType(x, position)), position))
  }
  for (const kind of ['props', 'actions'] as const) {
    const block = file[kind]
    if (!block) continue
    check(diags, () => {
      if (!block.body) return readImported(kind, block, result, options, diags)
      if (block.attrs.length) throw new SyntaxProblem('Choose an inline declaration or a shared source.', block.span)
      const r = new Reader(block.body.source, src, block.body.offset)
      while (r.word) {
        if (kind === 'props') {
          const span = r.span
          const name = r.name()
          r.expect(':')
          addProp(result, name, r.type(), span)
        } else {
          const { name, types, span, parameters } = r.signature()
          addAction(result, name, types, span)
          result.actionParameters!.set(name, parameters)
        }
        r.separator()
      }
    })
  }
  return result
}

export function signatures(decls: Declarations): Record<string, string[]> {
  return Object.fromEntries([...decls.actions].map(([name, params]) => [name, params.map(typeName)]))
}
