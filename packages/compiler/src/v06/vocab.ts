import {
  type AttrSpec, type BuiltinAction, type TagSpec, BUILTIN_ACTIONS as LEGACY_ACTIONS,
  ARIA_ATTRS as LEGACY_ARIA, GLOBAL_ATTRS as LEGACY_ATTRS, TAGS as LEGACY_TAGS,
} from '../v05/vocab'

import { PRESENTATION } from './presentation'

/** Only these translations preserve legacy remote dispatch. */
export const REMOTE_NAMES = new Map([
  ['nav.push', 'navigate'], ['nav.back', 'back'], ['screen.refresh', 'reload'],
  ['system.open', 'open'], ['server.post', 'post'],
])

export const BUILTIN_ACTIONS: Record<string, BuiltinAction> = Object.fromEntries([
  ...[...REMOTE_NAMES].map(([name, legacy]) => {
    const spec = LEGACY_ACTIONS[legacy]!
    return [name, { ...spec, example: spec.example.replace('@' + legacy, '@' + name) }]
  }),
  ...['submit', 'reset', 'cancel'].map(verb => [
    'form.' + verb, { min: 0, max: 0, example: '@form.' + verb, doc: `Request ${verb} on the enclosing form.` },
  ]),
])
const namespaces = new Set(Object.keys(BUILTIN_ACTIONS).map(name => name.split('.')[0]))
export const isReserved = (name: string) => name.includes('.') && namespaces.has(name.split('.')[0])

const fixed = (kind: AttrSpec['kind'], doc: string): AttrSpec => ({ kind, doc, responsive: false })
const choice = (values: string[], doc: string): AttrSpec => ({ ...fixed('enum', doc), values })

export const ARIA_ATTRS: Record<string, AttrSpec> = {
  ...LEGACY_ARIA,
  labelledby: fixed('string', 'Space-separated IDs that name the element.'),
  describedby: fixed('string', 'Space-separated IDs that describe the element.'),
  controls: fixed('string', 'IDs of the regions this control changes.'),
  current: choice(['page','step','location','date','time','true','false'], 'Current item in a set.'),
  haspopup: choice(['menu','listbox','tree','grid','dialog','true','false'], 'Type of popup opened by the trigger.'),
  busy: fixed('boolean', 'The region is updating.'),
  atomic: fixed('boolean', 'Announce the whole live region when it changes.'),
  selected: fixed('boolean', 'Selection state in a widget.'),
}

const timing: AttrSpec = {
  ...fixed('enum', 'When to validate a field.'), values: ['adaptive', 'input', 'blur', 'submit'],
}
export const GLOBAL_ATTRS: Record<string, AttrSpec> = {
  ...LEGACY_ATTRS,
  ...PRESENTATION,
  key: fixed('scalar', 'A stable nonempty String or Int among siblings.'),
  part: fixed('string', 'Public style hook within the component.'),
}

const button = LEGACY_TAGS.button!
const image = LEGACY_TAGS.image!
const field = LEGACY_TAGS.field!
const form = LEGACY_TAGS.form!
const { url: _url, ...imageAttrs } = image.attrs
const { type: _type, ...buttonAttrs } = button.attrs
const fieldAttrs = Object.fromEntries(Object.entries(field.attrs).map(([key, spec]) =>
  [key, ['label', 'placeholder', 'rows', 'help'].includes(key) ? spec : { ...spec, responsive: false }],
))

const disabled = fixed('boolean', 'Disable this interaction and its descendants.')
const transferable = (base: TagSpec): TagSpec => ({
  ...base, events: [...(base.events ?? []), 'drop'],
  attrs: { ...base.attrs, disabled, drag: fixed('any', 'Local typed value offered to compatible drop targets.') },
})
export const THEMES = ['luma', 'ocean', 'juniper', 'sunset', 'iris', 'graphite'] as const
export const SURFACES = ['popover', 'drawer', 'dialog', 'disclosure']
export const LOCAL_CONTROLS = [...SURFACES, 'accordion', 'slot', 'breadcrumbs', 'pagination', 'toast', 'tabs', 'tab']
function surface(doc: string, extra: Record<string, AttrSpec> = {}): TagSpec {
  return {
    forms: ['block'], model: 'block', required: [['label']], variants: button.variants,
    attrs: {
      label: fixed('string', 'Text of the control that opens this content.'),
      title: fixed('string', 'Optional title inside the panel.'),
      size: button.attrs.size!, disabled, ...extra,
    }, doc,
  }
}
const cancel = fixed('string', 'Label for the safe dismiss button.')
export const TAGS: Record<string, TagSpec> = {
  ...LEGACY_TAGS,
  carousel: {
    ...LEGACY_TAGS.carousel!,
    attrs: {
      ...LEGACY_TAGS.carousel!.attrs,
      fullscreen: fixed('boolean', 'Open images in the viewer that matches this layout. False disables the viewer.'),
      viewer: { ...fixed('enum', 'Choose a viewer independently of the carousel layout.'), values: ['full','lightbox','filmstrip','details'] },
      disabled,
    },
    variants: [...LEGACY_TAGS.carousel!.variants!, 'gallery', 'spotlight'],
    doc: 'A scrolling rail, snapping cards, pages, a slideshow, a thumbnail gallery or a spotlight with a counter.',
  },
  flex: transferable(LEGACY_TAGS.flex!),
  card: transferable(LEGACY_TAGS.card!),
  section: transferable(LEGACY_TAGS.section!),
  article: transferable(LEGACY_TAGS.article!),
  slot: {
    forms:['block'], model:'block', variants:['trigger','actions','previous','next','separator'], attrs:{},
    doc:'Supply Jot content for a named part of the enclosing control.',
  },
  popover: surface('Open anchored content. Dismiss with Escape or an outside press.'),
  dialog: surface('Open a modal dialog with a safe cancel action.', { cancel }),
  drawer: surface('Open a modal panel from one edge.', {
    cancel, edge: { ...fixed('enum', 'Edge to open from.'), values: ['start','end','bottom'] },
    presentation: { ...fixed('enum', 'Attach the panel to its edge, inset it, or fill the screen.'), values: ['attached','floating','full'] },
    width: fixed('length','Maximum panel width. Narrow viewports use the available space.'),
    keepOpen: fixed('boolean','Keep the drawer open after an action. Changes still apply immediately.'),
  }),
  disclosure: surface('Reveal or collapse content in place.', { open: fixed('boolean', 'Initially expanded.') }),
  accordion: {
    forms: ['block'], model: 'block', children: ['disclosure'], variants:['grouped','cards','plain'],
    attrs: { multiple: fixed('boolean','Allow several sections to stay open.'), disabled },
    doc: 'Group disclosures. By default only one section stays expanded.',
  },
  breadcrumbs: {
    forms:['block'], model:'block', children:['link','button','text','slot'],
    attrs:{ separator:fixed('string','Text between steps. The final child is the current page.') },
    doc:'Navigation path using links or local buttons, followed by the current page.',
  },
  tabs: {
    forms:['block'], model:'block', children:['tab'], variants:['segmented','underline','pills','tiles'], attrs:{disabled},
    doc:'Keyboard-navigable panels. The selected keyed panel survives a reorder.',
  },
  tab: {
    forms:['block'], model:'block', parents:['tabs'], required:[['label']],
    attrs:{ label:fixed('string','Tab title.'), selected:fixed('boolean','Initially selected.'), disabled },
    doc:'One named panel in a tab set.',
  },
  pagination: {
    forms:['void'], model:'none', variants:['compact'], required:[['pages'],['bind','value']], events:['change'],
    attrs:{
      pages:{ ...fixed('integer','Total number of pages.'), min:1 },
      window:{ ...fixed('integer','Keep 1 to 7 pages around the current one, plus the first and last.'), min:1 },
      value:{ ...fixed('integer','Active page, starting at 1.'), min:1 },
      bind:fixed('bind','Writable Int holding the current page.'), disabled,
      previous:fixed('string','Previous page button text.'), next:fixed('string','Next page button text.'),
    },
    doc:'Choose a one-based page. Bind a page number or handle changes with an action.',
  },
  toast: {
    forms:['block'], model:'block', variants:['info','success','warning','error'], events:['dismiss'],
    attrs:{ duration:fixed('duration','How long to show the message. Zero keeps it until dismissed.'),
      dismiss:fixed('string','Accessible name for the dismiss button.') },
    doc:'Brief status announcement with optional actions. Use a key to show a new message.',
  },
  progress: {
    forms: ['void'], model: 'none', required: [['value'], ['max']],
    attrs: {
      value: { ...fixed('number', 'Completed amount, from zero to max.'), min: 0 },
      max: fixed('number', 'Positive total in the same units as value.'),
    },
    doc: 'Determinate progress with an accessible name.',
  },
  button: {
    ...button, forms: ['block', 'inline'], variants: [...button.variants!, 'link'],
    attrs: {
      ...buttonAttrs, disabled: fixed('boolean', 'Prevent activation.'),
      tooltip: fixed('string','Extra help on hover or keyboard focus.'),
      'tooltip.title': fixed('string','Short heading above the hint.'),
      'tooltip.placement': { ...fixed('enum','Preferred side of the control. Flips when space is tight.'),
        values:['auto','top','bottom','start','end'] },
      'tooltip.delay': fixed('duration','Wait before showing a pointer hint. Focus and taps are immediate.'),
      'tooltip.help': fixed('boolean','Show a separate help button for touch and keyboard users.'),
    },
  },
  image: {
    ...image, required: [['src']],
    attrs: {
      ...imageAttrs,
      decorative: fixed('boolean', 'Exclude a decorative image from the accessibility tree.'),
      loading: choice(['lazy','eager'], 'When the browser should request the image.'),
      decoding: choice(['async','sync','auto'], 'Preferred image decoding mode.'),
      fetchPriority: choice(['high','low','auto'], 'Browser fetch priority hint.'),
    },
  },
  form: { ...form, events: ['submit', 'cancel'], attrs: { ...form.attrs, validateOn: timing, disabled: fixed('boolean', 'Disable this form and its fields.') } },
  field: {
    ...field,
    attrs: {
      ...fieldAttrs,
      value: fixed('any', 'Typed initial field value.'),
      validate: fixed('string', 'Name of a pure local validator returning Result<Unit, E>.'),
      validateWith: fixed('any', 'A screen value passed as the second input of a local validator.'),
      persist: fixed('boolean', 'Keep this named field while the form is mounted.'),
      minLength: { ...fixed('integer', 'Minimum grapheme count.'), min: 0 },
      maxLength: { ...fixed('integer', 'Maximum grapheme count.'), min: 0 },
      validateOn: timing,
    },
  },
}
