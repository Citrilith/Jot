import type { Span } from './diagnostics'
import type { Expr } from './expr'

/** An attribute value as written (RULEBOOK §12.3), before it is checked against the vocabulary. */
export type Literal =
  | { type: 'string'; value: string; fromData?: boolean }
  | { type: 'ident'; value: string }
  | { type: 'number'; value: number; raw: string }
  | { type: 'boolean'; value: boolean; implicit?: boolean }
  | { type: 'length'; px: number; raw: string }
  | { type: 'duration'; ms: number; raw: string }
  | { type: 'range'; from: Literal; to: Literal; raw: string }
  | { type: 'ref'; sigil: '&' | '$'; path: string }
  | { type: 'action'; name: string; args: Literal[]; raw: string }
  | { type: 'expr'; source: string }
  | { type: 'invalid'; raw: string; reason: string }
  /** A list or object from the data, as an action argument (D37). */
  | { type: 'json'; value: unknown }

export interface AttrNode {
  /** Full key as written: `gap`, `on.press`, `data.testid`. */
  key: string
  /** Namespace before the first dot, if any. */
  ns?: string
  /** Key without its namespace. */
  name: string
  breakpoint?: { raw: string; span: Span }
  value: Literal
  span: Span
  keySpan: Span
  valueSpan: Span
}

export type Flavor = 'block' | 'inline' | 'void'

export interface ElementNode {
  kind: 'element'
  flavor: Flavor
  /** `null` for a bare tag (`> [attrs]:`). */
  tag: string | null
  variants: { name: string; span: Span }[]
  attrs: AttrNode[]
  /** Block flavor: child lines and elements. */
  children: BlockChild[]
  /** Inline flavor: content between `:` and `</`. */
  content: InlineNode[]
  /** Set when the element came from Markdown or link shorthand. */
  sugar?: 'strong' | 'em' | 'code' | 'link'
  /** Variant named on the closer (`< grid.fixed`), checked by the validator. */
  closerVariant?: { name: string; span: Span }
  span: Span
  tagSpan: Span
}

export interface TextLineNode {
  kind: 'textline'
  content: InlineNode[]
  span: Span
}

export interface ItemNode {
  kind: 'item'
  /** Inferred during keyed expansion. */
  rowKey?: string | number
  content: InlineNode[]
  span: Span
}

export interface CodeBlockNode {
  kind: 'codeblock'
  lang?: string
  code: string
  span: Span
}

/** A blank line; separates paragraphs. */
export interface BlankNode {
  kind: 'blank'
  span: Span
}

/** `~ for (&list as $item, $index):` … `~<` (RULEBOOK §18, D34). */
export interface ForNode {
  kind: 'for'
  list: Extract<Expr, { kind: 'ref' }>
  item: string
  index?: string
  children: BlockChild[]
  /** The `~ for (…):` line. */
  span: Span
}

export interface IfBranch {
  /** `null` for `~ else:`. */
  cond: Expr | null
  children: BlockChild[]
  span: Span
}

/** `~ if (…):` … `~ else if (…):` … `~ else:` … `~<` (RULEBOOK §18, D35). */
export interface IfNode {
  kind: 'if'
  branches: IfBranch[]
  span: Span
}

/** Jot 0.6 local only. A catch binding exists solely in its own recovery arm. */
export type BoundaryArm = { children: BlockChild[]; span: Span } & (
  | { kind: 'body' | 'loading' | 'refreshing' }
  | { kind: 'catch'; name: string; type: string }
)
export interface BoundaryNode {
  kind: 'boundary'
  branches: BoundaryArm[]
  span: Span
}

export type ControlNode = ForNode | IfNode | BoundaryNode

export type BlockChild = ElementNode | TextLineNode | ItemNode | CodeBlockNode | BlankNode | ControlNode

export interface TextNode {
  kind: 'text'
  value: string
  span: Span
}

export interface RefNode {
  kind: 'ref'
  sigil: '&' | '$'
  path: string
  span: Span
}

export interface ActionNode {
  kind: 'action'
  name: string
  args: Literal[]
  span: Span
}

export interface ExprNode {
  kind: 'expr'
  source: string
  span: Span
}

export type InlineNode = TextNode | ElementNode | RefNode | ActionNode | ExprNode

export interface ConfigEntry {
  key: string
  value: string
  span: Span
  valueSpan: Span
}

export interface ConfigSection {
  name: string
  span: Span
  entries: ConfigEntry[]
}

export interface ConfigNode {
  sections: ConfigSection[]
  span: Span
}

export interface MetaNode {
  attrs: AttrNode[]
  span: Span
}

export interface StyleNode {
  /** Exact body offsets for source diagnostics in the 0.6 styling language. */
  range?: { start: number; end: number }
  attrs: AttrNode[]
  css?: string
  span: Span
}

export interface DocumentNode {
  children: BlockChild[]
  span: Span
}

/** Raw declaration body. The owning sublanguage checks it against the source edition. */
export interface DeclarationBlock {
  attrs: AttrNode[]
  span: Span
  body?: { source: string; offset: number }
}

export interface JotFile {
  props?: DeclarationBlock
  actions?: DeclarationBlock
  script?: DeclarationBlock
  meta: MetaNode[]
  styles: StyleNode[]
  config?: ConfigNode
  document?: DocumentNode
  /** Names of every directive in source order, for checks such as "config file holds only config". */
  directives: { name: string; span: Span }[]
}
