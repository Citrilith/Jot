/**
 * The v0.5 vocabulary as data (RULEBOOK §12–§13, DECISIONS D18, D24, D27, D28).
 * The validator, the IR builder and (later) the language server and the
 * generated AI reference all read this table.
 */

export type ValueKind =
  | 'string' // text; references allowed
  | 'scalar' // text or number (field min/max/value)
  | 'boolean'
  | 'number'
  | 'integer'
  | 'enum'
  | 'space' // spacing token or length
  | 'length'
  | 'size' // sm | md | lg or a length
  | 'duration'
  | 'ratio'
  | 'action'
  | 'bind'
  | 'options'
  | 'any' // data.* values
  | 'tracks'
  | 'areas'
  | 'flow-cols'
  | 'flow-rows'
  | 'fill'
  | 'placement'
  | 'span'
  | 'position'
  | 'pin'
  | 'unsupported'

export interface AttrSpec {
  kind: ValueKind
  values?: readonly string[]
  /** Defaults to true; D5 lists the attributes that cannot be overridden per breakpoint. */
  responsive?: boolean
  min?: number
  doc: string
}

export type ContentModel = 'inline' | 'block' | 'items' | 'none'
export type Form = 'block' | 'inline' | 'void'

export interface TagSpec {
  forms: readonly Form[]
  /** Content model of the block form. The inline form always holds inline content (or none for `model: 'none'`). */
  model: ContentModel
  variants?: readonly string[]
  defaultVariant?: string
  attrs: Record<string, AttrSpec>
  /** Attributes that depend on the variant (grid). */
  variantAttrs?: Record<string, Record<string, AttrSpec>>
  /** Each entry is a set of alternatives, one of which must be present. */
  required?: readonly (readonly string[])[]
  /** Placement attributes this tag gives its direct children (D28). */
  childAttrs?: Record<string, AttrSpec>
  variantChildAttrs?: Record<string, Record<string, AttrSpec>>
  /** `on.*` events beyond `on.press`. */
  events?: readonly string[]
  /** Must be a direct child of one of these tags. */
  parents?: readonly string[]
  /** Only these tags may be direct children. */
  children?: readonly string[]
  doc: string
}

export const SPACE_TOKENS = ['none', 'xs', 'sm', 'md', 'lg', 'xl', 'xxl'] as const
export const POSITIONS = ['top-left', 'top', 'top-right', 'left', 'center', 'right', 'bottom-left', 'bottom', 'bottom-right'] as const
export const FIELD_TYPES = ['text', 'email', 'password', 'number', 'date', 'checkbox', 'radio', 'textarea', 'select', 'search', 'tel', 'url'] as const

export const DEFAULT_BREAKPOINTS: Readonly<Record<string, number>> = { tablet: 640, desktop: 1024, wide: 1440 }

const space = (doc: string): AttrSpec => ({ kind: 'space', doc })
const bool = (doc: string): AttrSpec => ({ kind: 'boolean', doc })
const str = (doc: string, responsive = true): AttrSpec => ({ kind: 'string', doc, responsive })
const oneOf = (values: readonly string[], doc: string, responsive = true): AttrSpec => ({ kind: 'enum', values, doc, responsive })

export const GLOBAL_ATTRS: Record<string, AttrSpec> = {
  id: str('Unique identifier.', false),
  key: str('Stable identity among siblings.', false),
  class: str('Class names for web targets; ignored by Flutter (D1).'),
}

export const ARIA_ATTRS: Record<string, AttrSpec> = {
  label: { kind: 'string', responsive: false, doc: 'Accessible label.' },
  role: { kind: 'string', responsive: false, doc: 'Accessible role.' },
  pressed: { kind: 'boolean', responsive: false, doc: 'Toggle state.' },
  live: { kind: 'enum', values: ['off', 'polite', 'assertive'], responsive: false, doc: 'Live region politeness.' },
  hidden: { kind: 'boolean', responsive: false, doc: 'Hidden from assistive technology.' },
  expanded: { kind: 'boolean', responsive: false, doc: 'Expanded state.' },
}

export const ALL_EVENTS = ['press', 'submit', 'change', 'input', 'focus', 'blur'] as const

export interface BuiltinAction {
  min: number
  max: number
  /** What the first argument must be, when it is written as a literal. */
  first?: 'path' | 'url'
  example: string
  doc: string
}

/** Actions handled by the renderer itself (D38). Other names go to the host app. */
export const BUILTIN_ACTIONS: Record<string, BuiltinAction> = {
  navigate: { min: 1, max: 1, first: 'path', example: '@navigate("/products/tote")', doc: 'Opens the screen at a path on the same server.' },
  back: { min: 0, max: 0, example: '@back', doc: 'Returns to the previous screen.' },
  reload: { min: 0, max: 0, example: '@reload', doc: 'Fetches the current screen again.' },
  open: { min: 1, max: 1, first: 'url', example: '@open("https://example.com")', doc: 'Hands a URL to the host app (a browser, mail or phone link).' },
  post: { min: 1, max: Infinity, first: 'path', example: '@post("/cart/add", $product.id)', doc: 'Sends the arguments (and a form’s field values) to a path on the same server (D39).' },
}

const containerAttrs = (): Record<string, AttrSpec> => ({
  gap: space('Space between children.'),
  pad: space('Padding inside the container.'),
  align: oneOf(['start', 'center', 'end', 'stretch'], 'Cross-axis alignment of children (default stretch).'),
})

const textAlign = (): Record<string, AttrSpec> => ({
  align: oneOf(['start', 'center', 'end'], 'Text alignment.'),
})

const semantic = (doc: string): TagSpec => ({ forms: ['block'], model: 'block', attrs: containerAttrs(), doc })

export const TAGS: Record<string, TagSpec> = {
  section: semantic('Semantic section.'),
  article: semantic('Standalone article.'),
  aside: semantic('Supplementary content.'),
  header: semantic('Page or section header.'),
  footer: semantic('Page or section footer.'),
  main: semantic('Primary content.'),
  nav: semantic('Navigation region; usually holds `brand` and `links`.'),
  brand: { forms: ['block'], model: 'inline', attrs: {}, doc: 'Brand mark, usually inside `nav`.' },
  links: { forms: ['block'], model: 'items', attrs: { gap: space('Space between links.') }, doc: 'Navigation links, one `-` item each.' },

  heading: {
    forms: ['block'],
    model: 'inline',
    variants: ['1', '2', '3', '4', '5', '6'],
    defaultVariant: '1',
    attrs: textAlign(),
    doc: 'Heading, levels 1–6.',
  },
  text: {
    forms: ['block'],
    model: 'inline',
    variants: ['body', 'lead', 'muted', 'caption'],
    defaultVariant: 'body',
    attrs: textAlign(),
    doc: 'Paragraph.',
  },
  list: {
    forms: ['block'],
    model: 'items',
    variants: ['bullet', 'number', 'none'],
    defaultVariant: 'bullet',
    attrs: { gap: space('Space between items.') },
    doc: 'List of `-` items.',
  },

  flex: {
    forms: ['block'],
    model: 'block',
    attrs: {
      dir: oneOf(['col', 'row'], 'Direction (default col).'),
      gap: space('Space between children.'),
      justify: oneOf(['start', 'center', 'end', 'between', 'around', 'evenly'], 'Main-axis distribution.'),
      align: oneOf(['start', 'center', 'end', 'stretch'], 'Cross-axis alignment.'),
      wrap: bool('Wrap rows onto new lines.'),
      pad: space('Padding inside the container.'),
    },
    childAttrs: { grow: { kind: 'number', min: 0, doc: 'Share of the free main-axis space.' } },
    doc: 'Linear layout in one direction.',
  },
  grid: {
    forms: ['block'],
    model: 'block',
    variants: ['fixed', 'flow'],
    defaultVariant: 'fixed',
    attrs: {
      gap: space('Space between rows and columns.'),
      'gap-row': space('Space between rows.'),
      'gap-col': space('Space between columns.'),
      fill: { kind: 'fill', doc: 'Grid height: viewport, parent, SIZE, MIN->MAX or "SIZE max".' },
      pad: space('Padding inside the grid.'),
    },
    variantAttrs: {
      fixed: {
        cols: { kind: 'tracks', doc: 'Column tracks, e.g. "fixed 250px | flex" or 3.' },
        rows: { kind: 'tracks', doc: 'Row tracks.' },
        areas: { kind: 'areas', doc: 'Named areas, one line per row.' },
      },
      flow: {
        cols: { kind: 'flow-cols', doc: 'Items per row: N, "N MIN", "fit SIZE", "fit MIN->MAX" or "fit SIZE max N".' },
        rows: { kind: 'flow-rows', doc: 'Item height: "fixed SIZE" or auto.' },
      },
    },
    variantChildAttrs: {
      fixed: {
        col: { kind: 'placement', doc: 'Column N or N->M (1-based, inclusive).' },
        row: { kind: 'placement', doc: 'Row N or N->M (1-based, inclusive).' },
        area: { kind: 'string', doc: 'Named area.' },
        span: { kind: 'span', doc: 'Columns to span from the automatic position, or full.' },
      },
      flow: {
        span: { kind: 'span', doc: 'Slots to span, or full.' },
        place: { kind: 'unsupported', doc: 'Not yet supported (D8e).' },
      },
    },
    doc: 'Two-dimensional layout.',
  },
  stack: {
    forms: ['block'],
    model: 'block',
    attrs: {
      align: { kind: 'position', doc: 'Where children sit (default top-left).' },
      pad: space('Padding inside the stack.'),
    },
    childAttrs: { pin: { kind: 'pin', doc: 'Position of this child, or fill.' } },
    doc: 'Children overlap on the z-axis.',
  },
  carousel: {
    forms: ['block'],
    model: 'block',
    variants: ['snap', 'slideshow', 'paged'],
    attrs: {
      gap: space('Space between items.'),
      auto: bool('Advance automatically.'),
      interval: { kind: 'duration', doc: 'Time between automatic advances (default 5s).' },
      controls: bool('Show previous and next buttons.'),
      indicators: bool('Show position dots.'),
      loop: bool('Wrap around at the end.'),
      'item-width': { kind: 'length', doc: 'Fixed item width.' },
    },
    doc: 'Horizontally scrollable items.',
  },

  button: {
    forms: ['block'],
    model: 'inline',
    variants: ['secondary', 'primary', 'ghost', 'danger'],
    defaultVariant: 'secondary',
    attrs: {
      size: oneOf(['sm', 'md', 'lg'], 'Button size (default md).'),
      type: oneOf(['button', 'submit', 'reset'], 'Role inside a form.', false),
      disabled: bool('Disabled.'),
    },
    doc: 'Button.',
  },
  link: {
    forms: ['block', 'inline'],
    model: 'block',
    attrs: { url: str('Destination.', false), title: str('Tooltip text.') },
    required: [['url']],
    doc: 'Hyperlink; the block form wraps any content.',
  },
  form: {
    forms: ['block'],
    model: 'block',
    attrs: containerAttrs(),
    events: ['submit'],
    doc: 'Form.',
  },
  field: {
    forms: ['void'],
    model: 'none',
    attrs: {
      type: oneOf(FIELD_TYPES, 'Input type (default text).', false),
      name: str('Field name.', false),
      label: str('Label.'),
      placeholder: str('Placeholder text.'),
      value: { kind: 'scalar', doc: 'Initial value.' },
      required: bool('Required.'),
      disabled: bool('Disabled.'),
      readonly: bool('Read-only.'),
      rows: { kind: 'integer', min: 1, doc: 'Visible lines of a textarea.' },
      min: { kind: 'scalar', doc: 'Minimum value.' },
      max: { kind: 'scalar', doc: 'Maximum value.' },
      step: { kind: 'number', doc: 'Step for number fields.' },
      pattern: str('Pattern the value must match.'),
      help: str('Help text under the field.'),
      options: { kind: 'options', doc: 'Choices for select and radio, "A | B | C".' },
      bind: { kind: 'bind', responsive: false, doc: 'Two-way binding to a `&` reference.' },
    },
    events: ['change', 'input', 'focus', 'blur'],
    doc: 'Form input.',
  },

  card: {
    forms: ['block'],
    model: 'block',
    variants: ['elevated', 'bordered', 'flat'],
    defaultVariant: 'elevated',
    attrs: containerAttrs(),
    doc: 'Self-contained unit.',
  },

  table: { forms: ['block'], model: 'block', attrs: {}, children: ['headers', 'entry'], doc: 'Table.' },
  headers: { forms: ['block'], model: 'items', attrs: {}, parents: ['table'], doc: 'Header row, one `-` item per cell.' },
  entry: { forms: ['block'], model: 'items', attrs: {}, parents: ['table'], doc: 'Data row, one `-` item per cell.' },

  image: {
    forms: ['void'],
    model: 'none',
    attrs: {
      src: str('Image source.'),
      url: str('Alias of src.'),
      alt: str('Description for assistive technology.'),
      ratio: { kind: 'ratio', doc: 'Width / height, e.g. 1.5 or "16:9".' },
      fit: oneOf(['cover', 'contain', 'fill'], 'How the image fills its box (default cover).'),
      width: { kind: 'length', doc: 'Width.' },
      height: { kind: 'length', doc: 'Height.' },
    },
    required: [['src', 'url']],
    doc: 'Image.',
  },
  icon: {
    forms: ['void', 'inline'],
    model: 'none',
    attrs: { name: str('Icon name.', false), size: { kind: 'size', doc: 'sm, md, lg or a length.' } },
    required: [['name']],
    doc: 'Icon.',
  },
  avatar: {
    forms: ['void', 'inline'],
    model: 'none',
    attrs: { src: str('Image source.'), name: str('Name; initials are shown without an image.'), size: { kind: 'size', doc: 'sm, md, lg or a length.' } },
    doc: 'User avatar.',
  },
  badge: {
    forms: ['inline'],
    model: 'inline',
    variants: ['neutral', 'info', 'success', 'warning', 'danger'],
    defaultVariant: 'neutral',
    attrs: {},
    doc: 'Small label.',
  },
  time: { forms: ['inline'], model: 'inline', attrs: { value: str('ISO 8601 date or time.') }, doc: 'Date or time.' },
  break: { forms: ['void', 'inline'], model: 'none', attrs: {}, doc: 'Line break.' },
  divider: { forms: ['void'], model: 'none', attrs: {}, doc: 'Horizontal rule.' },
  spacer: { forms: ['void'], model: 'none', attrs: { size: space('Amount of space (default md).') }, doc: 'Explicit space.' },

  strong: { forms: ['inline'], model: 'inline', attrs: {}, doc: 'Strong emphasis (`**…**`).' },
  em: { forms: ['inline'], model: 'inline', attrs: {}, doc: 'Emphasis (`_…_`).' },
  code: { forms: ['inline'], model: 'inline', attrs: {}, doc: 'Inline code (`` `…` ``).' },
  span: { forms: ['inline'], model: 'inline', attrs: {}, doc: 'Neutral inline wrapper.' },
}

/** The bare tag `> [attrs]:` (RULEBOOK §4.7). */
export const BARE_TAG: TagSpec = { forms: ['block'], model: 'block', attrs: containerAttrs(), doc: 'Neutral wrapper.' }

/** Tags the draft lists as TBD (RULEBOOK §13.9). */
export const TBD_TAGS = ['video', 'audio', 'details', 'summary', 'dialog'] as const

/** v0.4 tags with their v0.5 replacement (D2). */
export const LEGACY_TAGS: Record<string, string> = {
  group: 'Use `> flex:` (or a bare tag `> [ … ]:` for a plain wrapper).',
  row: 'Use `> entry:` for a table row, or `> flex [dir=row]:` for a horizontal layout.',
  columns: 'Use `> headers:` for the header row of a table.',
  block: 'Use a bare tag: `> [ … ]:`.',
  codeblock: 'Write a fenced block with ```` ``` ````.',
}

/** v0.4 or HTML-style attribute names with their v0.5 replacement (D2). */
export function legacyAttrHint(key: string): string | undefined {
  let m = /^on[_-]?([A-Za-z]+)$/.exec(key)
  if (m) {
    const ev = (m[1] as string).toLowerCase()
    const mapped = ev === 'click' || ev === 'tap' ? 'press' : ev
    return `Write \`on.${mapped}\`.`
  }
  m = /^(data|aria)-([\w-]+)$/.exec(key)
  if (m) return `Write \`${m[1]}.${m[2]}\`.`
  if (key === 'style') return 'Inline styles are gone; use `class=` for web targets or a variant.'
  if (key === 'layout') return 'Use `> flex [dir=…]:` or `> grid:` instead of `layout=`.'
  return undefined
}

/** Closest candidate for "did you mean" hints: distance ≤ 1 for words of 3–5 characters, ≤ 2 from 6; none for shorter words. */
export function closest(word: string, candidates: Iterable<string>): string | undefined {
  let best: string | undefined
  let bestD = Math.min(2, Math.floor(word.length / 3)) + 1
  for (const c of candidates) {
    const d = editDistance(word, c)
    if (d < bestD) {
      bestD = d
      best = c
    }
  }
  return best
}

function editDistance(a: string, b: string): number {
  const dp = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i += 1) {
    let prev = dp[0] as number
    dp[0] = i
    for (let j = 1; j <= b.length; j += 1) {
      const tmp = dp[j] as number
      dp[j] = Math.min((dp[j] as number) + 1, (dp[j - 1] as number) + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1))
      prev = tmp
    }
  }
  return dp[b.length] as number
}
