import { LOCAL_CONTROLS, SURFACES } from './vocab'
import type { ElementNode } from '../v05/ast'
import type { DiagnosticBag, Span } from '../v05/diagnostics'
import type { IRNode, IRValue } from '../v05/ir'

/** Explicit option mappings refer to fields in each data record. Never parse labels as markup. */
export function prepare(el: ElementNode, diags: DiagnosticBag): void {
  if (el.tag !== 'field') return
  const mappings = el.attrs.filter(a => a.ns === 'option')
  if (!mappings.length) return
  el.attrs = el.attrs.filter(a => a.ns !== 'option')
  const attrs = new Map(mappings.map(a => [a.name, a.value]))
  const source = el.attrs.find(a => a.key === 'options')
  const key = attrs.get('value'), label = attrs.get('label')
  if (mappings.some(a => a.breakpoint) || mappings.length !== 2 || key?.type !== 'ident' || label?.type !== 'ident' ||
      !source || !['json', 'ref', 'expr'].includes(source.value.type)) {
    diags.error('invalid-options', 'Use `option.value=code option.label=name` together with a list of records.', mappings[0]!.span)
    return
  }
  if (source.value.type !== 'json' || !Array.isArray(source.value.value)) return
  const get = (entry: unknown, name: string) => typeof entry === 'object' && entry !== null && Object.hasOwn(entry, name)
    ? (entry as Record<string, unknown>)[name] : undefined
  const value = source.value.value.map(entry => ({ value: get(entry, key.value), label: get(entry, label.value) }))
  el.attrs = el.attrs.map(a => a === source ? { ...source, value: { type: 'json', value } } : a)
}

export function choices(value: unknown, span: Span, diags: DiagnosticBag): IRValue | undefined {
  if (!Array.isArray(value)) {
    diags.error('invalid-options', 'Expected a list of option records.', span)
    return
  }
  const seen = new Set<string | number>()
  const entries: IRValue[] = []
  for (const [index, entry] of value.entries()) {
    if (entry === null || typeof entry !== 'object' || typeof entry.label !== 'string' || !entry.label.trim() ||
        !(typeof entry.value === 'string' || Number.isSafeInteger(entry.value))) {
      diags.error('invalid-options', `Option ${index + 1} needs a String or Int value and a nonempty text label.`, span)
      return
    }
    if (seen.has(entry.value)) {
      diags.error('invalid-options', `Duplicate option value ${JSON.stringify(entry.value)}.`, span)
      return
    }
    seen.add(entry.value)
    entries.push({ value: entry.value, label: entry.label })
  }
  return entries
}

export function validate(el: ElementNode, n: IRNode, staticCheck: boolean, diags: DiagnosticBag): void {
  const attrs = n.attrs ?? {}
  const at = (name: string) => el.attrs.find(a => a.key === name)?.valueSpan ?? el.tagSpan
  const problem = (key: string, message: string) => diags.error('invalid-value', message, at(key))

  const surface = SURFACES.includes(n.tag)
  const transfer = attrs.drag !== undefined || n.on?.drop !== undefined
  const children = n.children ?? []
  if (n.tag === 'breadcrumbs' && children.every(child => child.tag !== '$control')) {
    const trail = children.filter(child => child.tag !== 'slot')
    if (trail.length && (trail.at(-1)?.tag !== 'text' || trail.slice(0,-1).some(child => child.tag === 'text'))) {
      problem('children','Use links or buttons, then text for the current page.')
    }
  }
  if (n.tag === 'tabs' || n.tag === 'accordion' && !attrs.multiple) {
    const name = n.tag === 'accordion' ? 'open' : 'selected'
    if (children.filter(child => child.attrs?.[name] === true).length > 1) problem(name,'Choose one initial section.')
  }
  if (n.tag === 'carousel' && ['gallery','spotlight'].includes(n.variant ?? '') && attrs['item-width'] !== undefined) {
    problem('item-width', 'Use carousel.snap for a fixed slide width. This layout shows one complete slide.')
  }
  if (n.tag === 'pagination') {
    if (n.variant === 'compact' && attrs.window !== undefined) problem('window', 'Remove window to show a compact page count.')
    if (attrs.window !== undefined && (typeof attrs.window !== 'number' ||
        !Number.isInteger(attrs.window) || attrs.window < 1 || attrs.window > 7)) {
      problem('window', 'Use a fixed window of 1 to 7 pages, including the current page.')
    }
    if (attrs.bind !== undefined && attrs.value !== undefined) problem('value', 'Choose bind or value for the page number.')
    if (attrs.bind === undefined && !n.on?.change) problem('value', 'Use on.change with value, or bind writable state directly.')
    if (typeof attrs.value === 'number' && typeof attrs.pages === 'number' && attrs.value > attrs.pages) {
      problem('value', 'The current page cannot exceed the page count.')
    }
  }
  if (n.tag === 'toast' && attrs.duration !== undefined && (typeof attrs.duration !== 'number' ||
      !Number.isSafeInteger(attrs.duration) || attrs.duration < 0 || attrs.duration > 2147483647)) {
    problem('duration', 'Use a fixed duration in whole milliseconds, or 0ms for manual dismissal.')
  }
  if (n.tag === 'tab' && typeof attrs.label === 'string' && !attrs.label.trim()) problem('label','Use a nonempty tab title.')
  if (n.tag === 'button') {
    const setting = Object.keys(attrs).find(k=>k.startsWith('tooltip.'))
    if (attrs.tooltip === undefined && (setting || n.parts?.help || n.parts?.tooltip)) {
      problem(setting ?? 'tooltip', 'Give the button a tooltip before configuring its help.')
    }
    if (typeof attrs.tooltip === 'string' && !attrs.tooltip.trim()) problem('tooltip','Give the tooltip a description.')
    const title = attrs['tooltip.title'], delay = attrs['tooltip.delay']
    if (typeof title === 'string' && !title.trim()) problem('tooltip.title','Use a nonempty tooltip title.')
    if (delay !== undefined && (typeof delay !== 'number' || !Number.isSafeInteger(delay) || delay < 0 || delay > 2147483647)) {
      problem('tooltip.delay','Use a fixed delay in whole milliseconds, or 0ms to show it immediately.')
    }
    if (attrs['tooltip.help'] !== undefined && typeof attrs['tooltip.help'] !== 'boolean') {
      problem('tooltip.help','Use tooltip.help to add a separate help button.')
    }
    if (attrs['tooltip.placement'] !== undefined && typeof attrs['tooltip.placement'] !== 'string') {
      problem('tooltip.placement','Choose a fixed side for the tooltip.')
    }
  }
  if (LOCAL_CONTROLS.includes(n.tag) || transfer) {
    if (n.tag === 'drawer') {
      if (attrs.edge && typeof attrs.edge !== 'string') problem('edge', 'Use a fixed edge.')
      if (attrs.presentation && typeof attrs.presentation !== 'string') problem('presentation','Choose a fixed drawer presentation.')
      if (attrs.width !== undefined) {
        if (attrs.presentation === 'full') problem('width','A full-screen drawer already uses the available width.')
        else if (typeof attrs.width !== 'number' || !Number.isFinite(attrs.width) || attrs.width <= 0) {
          problem('width','Use a positive panel width such as 360px.')
        }
      }
    }
    if (attrs.drag === true && el.attrs.some(a => a.key === 'drag' && a.value.type === 'boolean' && a.value.implicit)) {
      problem('drag', 'Give drag a value to send, such as drag=$task.')
    }
    if (n.on?.press) problem('on.press', 'Use a button inside the layout. The interaction owns its trigger.')
    if (n.aria?.hidden === true) problem('aria.hidden', 'An interactive control cannot be hidden from assistive technology.')
    if (surface || transfer) {
      const label = n.aria?.label ?? (surface ? attrs.label : undefined)
      if (typeof label === 'string' ? !label.trim() : !(staticCheck && label !== undefined)) {
        diags.error('missing-label', surface ? 'Give the trigger a label.' : 'Name the draggable item or destination with `aria.label`.', el.tagSpan)
      }
    }
    if (surface) {
      for (const name of ['label', 'title', 'cancel']) {
        const value = attrs[name]
        if (typeof value === 'string' && !value.trim()) problem(name, 'Use nonempty text.')
      }
      if (n.aria?.expanded !== undefined) problem('aria.expanded', 'The host manages the expanded state.')
    }
  }
  if (n.tag === 'progress') {
    const { value, max } = attrs
    const label = n.aria?.label
    if (typeof label === 'string' ? !label.trim() : !(staticCheck && label !== undefined)) {
      diags.error('missing-label', 'Describe the progress with `aria.label`.', at('aria.label'))
    }
    if (typeof max === 'number' && !(max > 0)) problem('max', 'Progress max must be positive.')
    if (typeof value === 'number' && typeof max === 'number' && value > max) {
      problem('value', 'Progress value cannot exceed max.')
    }
  }
  if (n.tag === 'image') {
    const alt = attrs.alt, decorative = attrs.decorative
    const deferred = staticCheck && (typeof alt === 'object' || typeof decorative === 'object')
    if (!deferred && (decorative === true ? alt !== undefined : typeof alt !== 'string' || !alt.trim())) {
      diags.error('image-description', 'Supply meaningful alt text or mark the image decorative, choosing one.', at('alt'))
    }
    if (typeof attrs.src === 'string' && !attrs.src.trim()) problem('src', 'An image source cannot be blank.')
  }
  if (n.tag === 'link' && typeof attrs.url === 'string' && !attrs.url.trim()) problem('url', 'A link needs a destination.')
  if (n.on?.press && (n.tag === 'link' || n.tag === 'span' || n.tag === 'progress')) {
    diags.error('invalid-interaction', `\`${n.tag}\` cannot own a press action.`, at('on.press'), 'Use `button.link` for an action.')
  }
  if (n.tag === 'button' && el.flavor === 'inline' && n.variant !== 'link') {
    diags.error('invalid-interaction', 'Only `button.link` can appear inline.', el.tagSpan)
  }
  if (n.tag === 'button' || n.tag === 'link' || n.on?.press) {
    const label = n.aria?.label
    if (typeof label === 'string' ? !label.trim() : !(staticCheck && label !== undefined) && !hasText(n, staticCheck)) {
      diags.error('missing-label', 'This interactive element needs an accessible name.', el.tagSpan, 'Add visible text or `aria.label="…"`.')
    }
  }
  if (n.tag !== 'field') return
  const t = attrs.type ?? 'text'
  const v = attrs.value
  if (v !== undefined && !(staticCheck && typeof v === 'object') && typeof t === 'string') {
    const ok = t === 'checkbox' ? typeof v === 'boolean'
      : t === 'number' ? typeof v === 'number'
      : t === 'radio' || t === 'select' ? typeof v === 'string' || typeof v === 'number'
      : typeof v === 'string'
    if (!ok) problem('value', `Invalid initial value for a ${t} field.`)
  }
  if (attrs.persist && (typeof attrs.name === 'string' ? !attrs.name.trim() : !attrs.name)) {
    problem('persist', 'A persistent field needs a name.')
  }
  const constraint = (key: string, message: string) => diags.error('invalid-constraint', message, at(key))
  if (typeof attrs.minLength === 'number' && typeof attrs.maxLength === 'number' && attrs.minLength > attrs.maxLength) {
    constraint('maxLength', 'maxLength must be at least minLength.')
  }
  if (typeof attrs.min === 'number' && typeof attrs.max === 'number' && attrs.min > attrs.max) {
    constraint('max', 'max must be at least min.')
  }
  if (typeof attrs.step === 'number' && attrs.step <= 0) constraint('step', 'A numeric step must be positive.')
  const options = attrs.options
  if (t === 'radio' || t === 'select') {
    if (options === undefined) problem('options', `A ${t} field needs options.`)
    if (Array.isArray(options)) {
      const values = options.map(o => typeof o === 'object' && o && !Array.isArray(o) ? o.value : o)
      if (new Set(values).size !== values.length) problem('options', 'Option values must be unique.')
      if (v !== undefined && typeof v !== 'object' && !values.includes(v)) problem('value', 'The initial value is absent from the options.')
    }
  } else if (typeof t === 'string' && options !== undefined) problem('options', 'Only radio and select fields take options.')
}

/** Descendant interactions have their own accessible names. */
function hasText(n: IRNode, symbolic: boolean): boolean {
  const includes = (child: IRNode): boolean => !child.on?.press && !['button', 'link', 'field'].includes(child.tag) &&
    child.aria?.hidden !== true && hasText(child, symbolic)
  return Boolean(n.content?.some(s => typeof s === 'string' ? s.trim() : 'tag' in s ? includes(s) : symbolic && !('action' in s))
    || n.children?.some(includes))
}
