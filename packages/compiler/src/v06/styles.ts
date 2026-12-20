import type { AttrNode, BlockChild, ElementNode, InlineNode, JotFile, StyleNode } from '../v05/ast'
import { parseAttrList, skipWsAndComments } from '../v05/attributes'
import { DiagnosticBag, type Span } from '../v05/diagnostics'
import type { IRNode } from '../v05/ir'
import { SourceText } from '../v05/source'
import { closest } from '../v05/vocab'
import { type Declarations, merge, PRESENTATION, Presentation, type StyleSettings } from './presentation'

type Sheet = Map<string, Declarations>
type Source = { file: string; source: string }
export type Parts = Map<string, Declarations>
export interface StyleOptions {
  filename?: string
  style?: StyleSettings
  readStyle?: (specifier: string, from?: string) => Source | undefined
}

// Only these host-owned pieces form a public styling API. Internal markup is private.
export const PIECES: Readonly<Record<string, readonly string[]>> = {
  drawer: ['trigger', 'panel', 'title', 'dismiss'], dialog: ['trigger', 'panel', 'title', 'dismiss'],
  popover: ['trigger', 'panel', 'title'], disclosure: ['trigger', 'content'],
  toast: ['notice', 'dismiss'], tabs: ['tab', 'tablist'], pagination: ['previous', 'number', 'next'],
  carousel: ['previous', 'next', 'expand'], breadcrumbs: ['separator'], button: ['help', 'tooltip'],
}

const identifier = /^[A-Za-z_][\w-]*$/
const nameOf = ({ value }: AttrNode) => value.type === 'ident' || value.type === 'string' ? value.value : ''
function named(name: string, at: Span, declarations: Declarations, rules: Sheet, bag: DiagnosticBag) {
  if (rules.has(name)) bag.error('duplicate-style', `Style \`.${name}\` is already defined in this file.`, at)
  else rules.set(name, declarations)
}

/** Parse the original source, including multi-line lists, to keep precise editor locations. */
function parseRules(src: SourceText, start: number, end: number, rules: Sheet, bag: DiagnosticBag, checker: Presentation) {
  const pattern = /\.([A-Za-z_][\w-]*)[ \t]*\[/y
  let i = start
  while ((i = skipWsAndComments(src, i, end, bag)) < end) {
    pattern.lastIndex = i
    const match = pattern.exec(src.text)
    if (!match) {
      bag.error('invalid-style', 'Write a named style such as \`.panel [bg=surface pad=md]\`.', src.span(i, src.lineEnd(i)))
      i = src.lineEnd(i) + 1
      continue
    }
    const result = parseAttrList(src, pattern.lastIndex - 1, end, bag)
    const props = checker.declarations(result.attrs, bag)
    named(match[1]!, src.span(i, i + match[1]!.length + 1), props, rules, bag)
    const rest = src.text.slice(result.end, src.lineEnd(result.end)).trimStart()
    if (rest && !rest.startsWith('%')) bag.error('invalid-style', 'Start the next style on its own line.', src.span(result.end))
    i = result.end
    if (rest && !rest.startsWith('%')) i = src.lineEnd(i) + 1
  }
}

function isCSS(block: StyleNode) {
  const type = block.attrs.find(a => a.key === 'type')
  if (type) return nameOf(type) === 'css'
  if (block.attrs.some(a => a.key === 'ref')) return true
  // The parser tracks braces outside comments, strings and property lists.
  return !block.attrs.length && !block.range
}

function visit(file: JotFile, inspect: (node: ElementNode) => void) {
  function walk(nodes: (BlockChild | InlineNode)[]) {
    for (const n of nodes) {
      if (n.kind === 'if' || n.kind === 'boundary') for (const b of n.branches) walk(b.children)
      else if (n.kind === 'for') walk(n.children)
      else if (n.kind === 'item' || n.kind === 'textline') walk(n.content)
      else if (n.kind === 'element') {
        inspect(n)
        walk(n.children)
        walk(n.content)
      }
    }
  }
  walk(file.document?.children ?? [])
}

export function publicParts(file: JotFile, children: ReadonlyMap<string, unknown>): Set<string> {
  const result = new Set<string>()
  visit(file, el => {
    for (const a of el.attrs) {
      if (a.ns === 'forward' || a.key === 'part' && !children.has(el.tag ?? '')) result.add(nameOf(a))
    }
  })
  return result
}

/** One graph per compilation. Sheet names are private to their file. Only resolved
 * properties cross the component boundary, never a selector, a class name or code. */
export class Styles {
  private checker: Presentation
  private shared = new Map<string, Sheet>()
  private size = 0
  private sites = new WeakMap<ElementNode, Parts>()
  readonly dependencies: Source[] = []

  constructor(private options: StyleOptions, breakpoints: Record<string, number>) {
    this.checker = new Presentation(breakpoints, options.style)
  }

  /** A standalone Joss file is a list of rules. It cannot load other files or execute code. */
  parseSheet(source: string, bag: DiagnosticBag): Sheet {
    const src = new SourceText(source, '0.6')
    const rules: Sheet = new Map()
    parseRules(src, 0, src.length, rules, bag, this.checker)
    return rules
  }

  private sharedFile(a: AttrNode, from: string | undefined, rules: Sheet, bag: DiagnosticBag) {
    const spec = nameOf(a)
    if (!/^\.{1,2}\/.+\.(?:joss|jotstyle)$/.test(spec) || /[\\\x00-\x1f?#:]/.test(spec)) {
      return bag.error('invalid-style-import', 'Use a relative .joss path.', a.valueSpan)
    }
    const source = this.options.readStyle?.(spec, from)
    if (!source) return bag.error('missing-style', `Cannot open ${JSON.stringify(spec)} in this project.`, a.valueSpan)
    let sheet = this.shared.get(source.file)
    if (!sheet) {
      this.size += source.source.length
      if (this.shared.size >= 128 || this.size > 8 * 1024 * 1024) {
        return bag.error('module-limit', 'The shared style files exceed the local compiler limits.', a.valueSpan)
      }
      const local = new DiagnosticBag(source.file)
      sheet = this.parseSheet(source.source, local)
      bag.items.push(...local.items)
      this.shared.set(source.file, sheet)
      this.dependencies.push(source)
    }
    sheet.forEach((props, name) => named(name, a.span, props, rules, bag))
  }

  private read(file: JotFile, src: SourceText, bag: DiagnosticBag, from?: string) {
    const rules: Sheet = new Map()
    const css: StyleNode[] = []
    for (const block of file.styles) {
      if (isCSS(block)) { css.push(block); continue }
      const attr = block.attrs[0]
      if (block.attrs.length <= 1 && !attr?.breakpoint) {
        if (attr?.key === 'from' && block.css === undefined) {
          this.sharedFile(attr, from, rules, bag)
          continue
        }
        if (block.range && (!attr || attr.key === 'type' && ['joss', 'jot'].includes(nameOf(attr)))) {
          parseRules(src, block.range.start, block.range.end, rules, bag, this.checker)
          continue
        }
      }
      bag.error('invalid-style', 'Use \`>> style:\` with named styles or \`>> style [from="./theme.joss"]\`.', block.span)
    }
    return { rules, css }
  }

  parts(el: ElementNode) { return this.sites.get(el) }

  pieces(el: ElementNode): IRNode['parts'] {
    const parts = this.parts(el)
    if (!parts?.size) return
    return Object.fromEntries([...parts].map(([part, props]) => {
      const out: Pick<IRNode, 'attrs' | 'responsive'> = {}
      for (const a of props.values()) {
        const lit = a.value
        const value = lit.type === 'length' ? lit.px
          : lit.type === 'ident' || lit.type === 'string' || lit.type === 'number' ? lit.value : undefined
        if (value === undefined) continue
        if (a.breakpoint) {
          const min = this.checker.width(a.breakpoint)!
          ;((out.responsive ??= {})[a.key] ??= []).push({ min, value })
        } else (out.attrs ??= {})[a.key] = value
      }
      for (const list of Object.values(out.responsive ?? {})) list.sort((a, b) => a.min - b.min)
      return [part, out]
    }))
  }

  /** Each call gets a fresh tree. Two instances of the same view may be styled differently. */
  apply(file: JotFile, src: SourceText, bag: DiagnosticBag, local?: {
    views: ReadonlyMap<string, { parts: Set<string> }>
    filename?: string
    parts?: Parts
    child?: boolean
  }): JotFile {
    const { rules, css } = this.read(file, src, bag, local?.filename ?? this.options.filename)
    if (local?.child && css.length) bag.error('component-directive', 'Use named Jot styles for a local component.', css[0]!.span)
    const useClasses = file.styles.length > css.length || !!local && css.length === 0
    // Keep existing document/template class attributes on their CSS path without Joss.
    function resolve(attr: AttrNode): Declarations {
      const result: Declarations = new Map()
      const names = nameOf(attr).trim()
      if (!names) bag.error('invalid-style', 'Supply one or more static style names.', attr.valueSpan)
      for (const name of names ? names.split(/\s+/) : []) {
        const values = rules.get(name)
        if (values) values.forEach((v, id) => result.set(id, v))
        else {
          const guess = closest(name, rules.keys())
          bag.error('unknown-style', `Unknown style \`${name}\` in this file.`, attr.valueSpan,
            guess ? `Did you mean \`${guess}\`?` : 'Define a named style here or import it explicitly.')
        }
      }
      return result
    }
    const transform = (el: ElementNode) => {
      const tag = el.tag ?? ''
      const view = local?.views.get(tag)
      const available = view?.parts ?? new Set(local && Object.hasOwn(PIECES, tag) ? PIECES[tag] : [])
      if (local && !view && el.attrs.some(a => a.key === 'drag')) available.add('handle')
      const seen = new Set<string>()
      const here: Parts = new Map(), outer: Parts = new Map()
      const attrs: AttrNode[] = [], inline: AttrNode[] = []
      let classes: Declarations | undefined, part: string | undefined
      for (const a of el.attrs) {
        const special = a.ns === 'part' || a.ns === 'forward'
        const isClass = !view && useClasses && a.key === 'class'
        if (special || isClass) {
          if (seen.has(a.key)) bag.error('duplicate-attribute', `\`${a.key}\` is set twice.`, a.keySpan)
          seen.add(a.key)
          if (a.breakpoint) bag.error('not-responsive', 'Vary individual style properties inside the named style.', a.breakpoint.span)
          if (isClass) classes = resolve(a)
          else if (!available.has(a.name)) {
            bag.error('unknown-part', `\`${tag}\` does not expose \`${a.name}\`.`, a.keySpan,
              available.size ? `Public parts: ${[...available].join(', ')}.` : undefined)
          } else if (a.ns === 'part') here.set(a.name, resolve(a))
          else {
            const name = nameOf(a)
            if (!identifier.test(name)) bag.error('invalid-part', 'Give the forwarded part one public name.', a.valueSpan)
            const values = local?.parts?.get(name)
            if (values) outer.set(a.name, values)
          }
          continue
        }
        if (!view && a.key === 'part') {
          part = nameOf(a)
          if (!identifier.test(part)) bag.error('invalid-part', 'Give the public part a single static name.', a.valueSpan)
        }
        if (!view && Object.hasOwn(PRESENTATION, a.key)) {
          // Existing templates can supply dynamic layout lengths. They are checked after expansion.
          if (!local && (a.key === 'gap' || a.key === 'pad') && (a.value.type === 'expr' || a.value.type === 'ref') &&
              !this.options.style?.tokens?.spacing) attrs.push(a)
          else inline.push(a)
        } else attrs.push(a)
      }
      outer.forEach((values, name) => here.set(name, merge(here.get(name), values)))
      const forwarded = part ? local?.parts?.get(part) : undefined
      const direct = this.checker.declarations(inline, bag)
      attrs.push(...merge(classes, forwarded, direct).values())
      const result: ElementNode = { ...el, attrs, content: el.content.map(map), children: el.children.map(map) }
      if (here.size) this.sites.set(result, here)
      return result
    }
    function map<T extends BlockChild | InlineNode>(n: T): T {
      if (n.kind === 'element') return transform(n) as T
      if (n.kind === 'for') return { ...n, children: n.children.map(map) }
      if (n.kind === 'boundary') return { ...n, branches: n.branches.map(b => ({ ...b, children: b.children.map(map) })) }
      if (n.kind === 'if') return { ...n, branches: n.branches.map(b => ({ ...b, children: b.children.map(map) })) }
      if (n.kind === 'textline' || n.kind === 'item') return { ...n, content: n.content.map(map) }
      return n
    }
    const doc = file.document
    return { ...file, styles: css, document: doc && { ...doc, children: doc.children.map(map) } }
  }
}
