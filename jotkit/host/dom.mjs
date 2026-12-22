/** Small DOM adapter for an already compiled, trusted local model. No markup is evaluated. */
import { autocomplete, editorShape, optionEntries, readField } from './fields.mjs'
import { matchInitial, htmlChildren, nodeKey, fieldNames, fragmentIds, dialogLink, tableGroups } from './hydration.mjs'
import { HydrationMismatch } from './mismatch.mjs'
import { imageCatalog } from './images.mjs'
import { createSurfaces } from './surfaces.mjs'
import { createNotices } from './notices.mjs'
import { createCarousels } from './carousel.mjs'
import { createNavigation } from './navigation.mjs'
import { createDrag } from './drag.mjs'
import { coordinate } from './group.mjs'
import { createLoads } from './loads.mjs'
import { createWrites } from './writes.mjs'
export { systemTheme, paintTheme } from './appearance.mjs'

let mountSequence = 0
const tags = {
  text: 'p', button: 'button', link: 'a', span: 'span', code: 'code', codeblock: 'pre', strong: 'strong', em: 'em',
  image: 'img', icon: 'span', progress: 'progress', badge: 'span', avatar: 'span', item: 'li', list: 'ul', form: 'form', field: 'div',
  pagination:'nav', breadcrumbs:'nav',
  table:'table', headers:'thead', entry:'tr',
  main: 'main', section: 'section', article: 'article', header: 'header', footer: 'footer', nav: 'nav', aside: 'aside',
}
const tagFor = (n, parent) => n.tag === 'heading' ? 'h' + Math.min(6, Math.max(1, Number(n.variant) || 1))
  : n.tag === 'button' && n.attrs?.['tooltip.help'] === true ? 'span'
  : n.tag === 'list' && n.variant === 'number' ? 'ol'
  : n.tag === 'item' && parent.localName === 'tr' ? (parent.parentNode.localName === 'thead' ? 'th' : 'td')
  : Object.hasOwn(tags, n.tag) ? tags[n.tag] : 'div'

const htmlTag = (node, parent) => node.tag === 'disclosure' ? 'details' : tagFor(node, parent)

function attr(el, key, value) {
  if (value === null || value === undefined) el.removeAttribute(key)
  else el.setAttribute(key, String(value))
}

function effective(node, width) {
  const result = { ...node.attrs }
  for (const [key, list] of Object.entries(node.responsive ?? {})) {
    for (const item of list) if (item.min <= width) result[key] = item.value
  }
  return result
}

const scale = ['none','xs','sm','md','lg','xl','xxl']
const palette = ['primary','muted','accent','brand','onBrand','surface','canvas','line','success','warning','danger']
const weight = { regular:400, medium:500, semibold:600, bold:700, heavy:800 }
const shapes = new Set(['title','line','caption','avatar','media','square','control','field'])

// Only inert geometry gets a placeholder style. A hint on the real, loaded
// layout must never turn it into a skeleton or hide an operable control.
function loadingShape(el, node) {
  const hint = node.data?.skeleton
  const group = hint === 'group' && node.children?.length === 2 &&
    node.children[0].tag === 'text' && node.children[0].aria?.live === 'polite' &&
    node.children[1].aria?.busy === true && node.children[1].aria?.hidden === true
  const leaf = shapes.has(hint) && node.aria?.hidden === true && !node.children?.length &&
    !node.content?.length && !node.on && !node.attrs?.part
  attr(el, 'data-jot-skeleton', group || leaf ? hint : null)
  const ratio = leaf && hint === 'media' ? node.data.ratio : undefined
  el.style.aspectRatio = Number.isFinite(ratio) && ratio > 0 ? String(ratio) : ''
}
function size(value, category = '') {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return category === 'font-' ? (value / 16) + 'rem' : value + 'px'
  }
  return scale.includes(value) ? `var(--jot-${category}${value})` : ''
}
function paintColor(value) {
  if (palette.includes(value)) return `var(--jot-color-${value})`
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value) ? value : ''
}

// Only the Jot presentation vocabulary can set inline styles. Removing a value
// restores the host theme, including when resizing into a smaller breakpoint.
function style(el, attrs) {
  const s = el.style
  s.gap = size(attrs.gap)
  s.padding = size(attrs.pad)
  s.color = paintColor(attrs.color)
  s.fontSize = size(attrs.fontSize, 'font-')
  s.fontWeight = Object.hasOwn(weight, attrs.fontWeight) ? String(weight[attrs.fontWeight]) : ''
  s.borderRadius = size(attrs.radius, 'radius-')
  const bg = paintColor(attrs.bg)
  s.backgroundColor = bg
  s.backgroundImage = bg ? 'none' : ''
  const border = paintColor(attrs.borderColor)
  s.borderColor = border
  s.borderStyle = border ? 'solid' : ''
  s.borderWidth = border ? '1px' : ''
  attr(el,'data-styled',bg || border || attrs.color ? '' : null)
  attr(el,'data-ink',paintColor(attrs.color) ? '' : null)
}
function tracks(value) {
  if (Array.isArray(value)) return value.map(track => {
    if (track.kind === 'flex') return `minmax(${track.min ?? 0}px, ${track.factor}fr)`
    if (track.kind === 'fixed') return track.size !== undefined ? track.size + 'px' : `minmax(${track.min}px,${track.max}px)`
    return 'auto'
  }).join(' ')
  if (value?.mode === 'fixed') return value.size + 'px'
  if (value?.mode === 'auto') return 'auto'
  if (value?.mode === 'count') return `repeat(${value.max}, minmax(0, 1fr))`
  if (value?.mode === 'fit') return `repeat(auto-fit, minmax(min(100%, ${value.min}px), 1fr))`
  return ''
}

function layout(el, tag, attrs) {
  const s = el.style
  style(el, attrs)
  s.flexGrow = attrs.grow ?? ''
  if (tag === 'flex') {
    const justify = attrs.justify ?? ''
    s.flexDirection = attrs.dir === 'row' ? 'row' : attrs.dir === 'col' ? 'column' : ''
    s.flexWrap = attrs.wrap == null ? '' : attrs.wrap ? 'wrap' : 'nowrap'
    attr(el, 'data-wrap', attrs.wrap ? '' : null)
    s.justifyContent = ['around', 'between', 'evenly'].includes(justify) ? 'space-' + justify : justify
    s.alignItems = attrs.align ?? ''
  } else if (tag === 'heading' || tag === 'text') {
    s.textAlign = ['start','center','end'].includes(attrs.align) ? attrs.align : ''
  } else if (tag === 'grid') {
    s.gridTemplateColumns = tracks(attrs.cols)
    s.gridTemplateRows = attrs.rows?.mode ? '' : tracks(attrs.rows)
    s.gridAutoRows = attrs.rows?.mode ? tracks(attrs.rows) : ''
    if (attrs['gap-row'] !== undefined) s.rowGap = size(attrs['gap-row'])
    if (attrs['gap-col'] !== undefined) s.columnGap = size(attrs['gap-col'])
  }
}

function destination(input, doc, image, base = doc.baseURI) {
  if (typeof input !== 'string' || !input.trim()) return null
  try {
    const url = new URL(input, base)
    // The host grants no local file access to absolute paths from data.
    if (url.protocol === 'file:' && !input.startsWith('/') && !input.includes(':') && !input.includes('..')) return url.href
    if (['https:', 'http:'].includes(url.protocol)) return url.href
    if (!image && ['mailto:', 'tel:'].includes(url.protocol)) return url.href
  } catch { /* malformed destination */ }
  return null
}

/**
 * A synchronous model call returns a complete checked frame. Keep DOM identities across edits,
 * track listeners on the elements that own them and never look up a handler by user-provided text.
 */
export function mount(root, send, options = {}) {
  return mountView(root, send, options)
}

/** Attach only to a matching --prerender fragment. A failed first view or
 * mismatch leaves the original, navigable HTML for the caller to keep. */
export function hydrate(root, send, options = {}) {
  if (options.storage || options.offline) throw new Error('Use mount for restored or offline-only screens.')
  if (!root.firstElementChild?.hasAttribute('data-jot-hydrate')) throw new Error('Expected an unclaimed Jot hydration fragment.')
  let matched
  try {
    const first = options.props === undefined
      ? { op:'view' }
      : { op:'props', revision:0, values:options.props }
    const images = imageCatalog(options.images)
    matched = matchInitial(root, send(first), htmlTag, options.parts, images)
    if (matched.drafts.length) {
      const adopted = send({ op:'adopt', revision:matched.initial.revision, fields:matched.drafts })
      if (!adopted?.ok || !adopted.view) throw new Error('The model could not adopt the initial field values.')
      matched.initial = adopted
    }
  } catch (error) {
    if (options.ownModel) send.close?.()
    if (error instanceof HydrationMismatch) error.locate(options.diagnostics)
    throw error
  }
  return mountView(root, send, options, undefined, matched)
}

/** Mount independent screen elements backed by one trusted session group. */
export function mountGroup(roots, send, options = {}) {
  return coordinate(mountView, roots, send, options)
}

function mountView(root, send, options, group, matched) {
  const doc = root.ownerDocument
  let routeBase
  const images = matched ? matched.images : imageCatalog(options.images)
  const win = doc.defaultView
  const error = matched?.error ?? doc.createElement('div')
  const screen = matched?.screen ?? doc.createElement('div')
  if (matched) {
    screen.removeAttribute('data-jot-hydrate')
    for (const hint of matched.waiting) hint.hidden = true
  } else {
    error.setAttribute('role', 'alert')
    error.className = 'jot-error'
    screen.className = 'jot-screen'
    root.replaceChildren(screen, error)
  }
  const hydrated = Boolean(matched)
  const elementTag = hydrated ? htmlTag : tagFor
  let ids
  let current, disposed = false, painting = false, width = win.innerWidth
  const container = options.container === true || screen.hasAttribute('data-jot-container')
    ? screen : options.container || null
  function measure() {
    if (options.width) return options.width() ?? win.innerWidth
    if (!container) return win.innerWidth
    const style = win.getComputedStyle(container)
    // clientWidth rounds 639.75px up to the tablet breakpoint. Match the
    // fractional CSS content box used by the native container query.
    const px = name => parseFloat(style[name]) || 0
    const padding = px('paddingLeft') + px('paddingRight')
    if (!style.width.endsWith('px')) return Math.max(0,container.clientWidth - padding)
    const inset = style.boxSizing === 'border-box' ? padding + px('borderLeftWidth') + px('borderRightWidth') : 0
    return Math.max(0,px('width') - inset)
  }
  const instance = ++mountSequence
  // A prerendered page publishes literal deep links. Separate client-only
  // mounts need independent accessibility targets even with the same IDs.
  function documentId(id) {
    if (!ids.has(id)) return null
    return hydrated || options.documentIds ? id : 'jot-' + instance + '-id-' + id
  }
  function references(value) {
    if (typeof value !== 'string') return null
    return value.split(/[\t\n\f\r ]+/).map(documentId).filter(Boolean).join(' ') || null
  }
  let fieldSequence = 0
  const fields = new Map()
  // Text being composed belongs to the live editor until the IME commits it.
  // A field handle can change when a keyed row moves. The editor stays the same.
  const composing = new WeakMap()
  function composingIn(form) {
    return form && [...form.elements].some(control => composing.has(control))
  }
  const metadata = matched?.metadata ?? new WeakMap()
  const host = { root, screen, instance, metadata, attr, reconcile, apply, revision:() => current?.revision,
    changed:() => { if (!painting && !disposed) { notices.refresh(); surfaces.reposition(); carousels.refresh() } } }
  const loads = createLoads(root, options, apply)
  const writes = createWrites(root, options, apply, send)
  let surfaces, notices, carousels, navigation, drag, renderers
  const rendererNodes = options.renderers && new Map()
  function connect() {
    surfaces = createSurfaces({
      ...host, dialogHref:node => destination(dialogLink(node.children ?? []), doc, false, routeBase),
    })
    notices = createNotices({ ...host, surfaces,
      partStyle:(el,part)=>style(el,part ? effective(part,width) : {}),
    })
    carousels = createCarousels({ ...host, surfaces })
    navigation = createNavigation({ ...host, surfaces })
    drag = createDrag({ ...host, surfaces })
    renderers = options.renderers?.connect(el=>metadata.set(el,{auxiliary:true}))
  }
  function disconnect() {
    renderers?.dispose()
    rendererNodes?.clear()
    carousels.dispose()
    notices.dispose()
    drag.dispose()
    surfaces.dispose()
    fields.clear()
    screen.replaceChildren()
  }
  connect()
  let storage = options.storage
  const key = options.storageKey

  let writable = false, previous, retrySave, noticeOwner, storageNotice = options.storageNotice

  function clearStorageNotice() {
    if (noticeOwner && storageNotice.firstChild === noticeOwner) storageNotice.replaceChildren()
    noticeOwner = undefined
  }

  function pauseSaving(cause, code, failedWrite = false) {
    writable = false
    if (cause?.name === 'QuotaExceededError') code = 'quota'
    if (cause?.name === 'SecurityError') code = 'unavailable'
    const reason = {
      stale: 'Another tab changed the saved copy. Copy your edits before reloading.',
      unreadable: 'The previous save could not be read. Its contents are unchanged.',
      incompatible: 'The saved fields belong to another version. Open that version to recover them.',
      quota: 'Browser storage is full. Copy your edits before freeing space.',
      'save-too-large': 'This save is too large. The previous copy is unchanged.',
      snapshot: 'This update could not be saved. The previous copy is unchanged.',
      unavailable: 'Browser storage is unavailable. Copy your edits before closing this tab.',
    }[code]
    const message = 'Saving paused. ' + reason + ' New changes stay in memory only.'
    // Retry only an interrupted write to version-checked browser storage.
    // Restore/read failures must never grant permission to replace a save.
    retrySave = undefined
    if (failedWrite && code === 'quota' && typeof win.Storage === 'function' && storage instanceof win.Storage) {
      const retry = () => {
        if (disposed || retrySave !== retry || current?.session || current?.writes?.length) return false
        retrySave = undefined
        writable = true
        persist() // re-read the latest state and check the previous bytes again
        if (writable) clearStorageNotice()
        return writable
      }
      retrySave = retry
    }
    if (options.onStorageError) {
      options.onStorageError(cause, { code, message, ...(retrySave && { retry:retrySave }) })
      return
    }
    if (!storageNotice) {
      storageNotice = doc.createElement('div')
      storageNotice.setAttribute('role', 'status')
      storageNotice.className = 'jot-storage-notice'
      root.append(storageNotice)
    }
    storageNotice.textContent = message
    noticeOwner = storageNotice.firstChild
    if (retrySave) {
      const button = doc.createElement('button')
      button.type = 'button'
      button.textContent = 'Retry save'
      button.addEventListener('click', retrySave)
      storageNotice.append(' ', button)
    }
  }

  function persist() {
    if (!writable || current?.session || current?.writes?.length) return
    let code = 'snapshot'
    try {
      const out = send({ op:'save' })
      if (!out.ok || out.saved == null) {
        if (out.error?.code === 'save-too-large') code = 'save-too-large'
        throw new Error('The model could not save this snapshot.')
      }
      const value = JSON.stringify(out.saved)
      // Browser storage is shared across tabs. Custom adapters own their own
      // concurrency checks and may transform the snapshot during getItem.
      code = 'unavailable'
      if (typeof win.Storage === 'function' && storage instanceof win.Storage &&
          storage.getItem(key) !== previous) {
        code = 'stale'
        throw new Error('Another window changed the saved copy.')
      }
      code = 'write'
      storage.setItem(key, value)
      previous = value
    } catch (e) { pauseSaving(e, code === 'write' ? 'unavailable' : code, code === 'write') }
  }

  function describe(problem, node) {
    if (!problem) return ''
    const label = options.describeError?.(problem, node)
    if (typeof label === 'string' && label) return label
    if (problem.code === 'duplicate-key') return 'Two items have the same ID. The previous view was kept. Check the items and try again.'
    if (problem.code === 'reconcile') return 'Check the latest data before trying again.'
    if (problem.code === 'write-busy') return 'A save is already in progress.'
    if (typeof problem.detail === 'string' && problem.detail) return problem.detail
    if (problem.code === 'action-failed') {
      return typeof problem.detail?.message === 'string' && problem.detail.message || 'This action failed.'
    }
    return problem.code === 'custom' ? 'Check this value.' : problem.code
  }

  function apply(message, remember = true, initial) {
    if (disposed) throw new Error('This screen has been unmounted.')
    if (!initial && group) return group.request(message)
    const out = initial ?? send(message)
    // A background observation can repaint a form just like an ordinary
    // read. Neither acknowledges validation feedback or an uncertain save.
    const service = ['resolve','reject','confirm','decline','uncertain',
      'observe','update','patch','check','release','wireStatus'].includes(message.op)
    const invalid = out.error?.code === 'validation'
    const locked = out.error?.code === 'session-start-failed' && out.session?.active === false
    if ((out.ok || invalid || locked) && out.view) {
      // An owner change or root replacement ends any in-progress edit.
      const replaced = ['reset', 'remount', 'restore'].includes(message.op)
      if (current && (replaced || current.session?.generation !== out.session?.generation)) {
        error.textContent = ''
        painting = true
        try { disconnect(); connect() } finally { painting = false }
      }
      const changed = current?.revision !== out.revision
      current = out
      if (out.actionError) error.textContent = describe(out.actionError)
      else if (!service && !['view','focus','blur','refresh','props'].includes(message.op)) error.textContent = ''
      paint()
      if (locked) error.textContent = describe(out.error)
      if (invalid) {
        const hidden = out.error.detail.filter(issue => issue.field === null)
        error.textContent = hidden.map(issue => issue.name + ' — ' + describe(issue.error)).join(' ')
      }
      if (remember && changed && out.ok && !['view','props','wireStatus','resolve','reject','refresh'].includes(message.op)) persist()
      if (!disposed && current === out) loads?.sync(out.reads)
      if (!disposed && current === out) writes?.sync(out.writes)
    } else if (out.error && !service) {
      error.textContent = describe(out.error)
      // An application may reject a binding update. Reconcile back to the last accepted value.
      if (current && message.op === 'edit') paint()
    }
    options.onResponse?.(message, out)
    if (out.effect) options.onEffect?.(out.effect)
    if (out.focus != null && !disposed && current === out) {
      const target = fields.get(out.focus)
      // A hidden native disclosure cannot receive validation focus.
      for (let parent = target?.parentElement; parent && parent !== screen; parent = parent.parentElement) {
        if (parent.localName === 'details' && !parent.open) metadata.get(parent)?.disclosure?.set(true)
      }
      target?.focus()
    }
    return out
  }

  function field(el, node, attrs, blocked) {
    const type = attrs.type ?? 'text'
    const choices = optionEntries(attrs.options)
    const isGroup = type === 'radio'
    const typed = type === 'select' || isGroup
    const shape = editorShape(type, attrs.name, choices)
    let inner = metadata.get(el).editor
    // A delayed compositionend must not write through a lock/unlock transition.
    const retire = (blocked || attrs.readonly) && composing.has(inner?.input)
    if (inner?.shape !== shape || retire) {
      const id = 'jot-field-' + instance + '-' + (++fieldSequence)
      const label = doc.createElement(isGroup ? 'div' : 'label')
      const input = doc.createElement(isGroup ? 'div' : typed ? 'select' : type === 'textarea' ? 'textarea' : 'input')
      input.id = id
      if (!isGroup) label.htmlFor = id
      if (input.localName === 'input') input.type = type
      const controls = []
      if (isGroup) {
        attr(input, 'role', 'radiogroup')
        label.id = id + '-label'
        attr(input, 'aria-labelledby', label.id)
        for (const [i] of choices.entries()) {
          const line = doc.createElement('label'), radio = doc.createElement('input')
          radio.type = 'radio'
          radio.name = id
          radio.value = String(hydrated ? choices[i].value : i)
          line.append(radio, doc.createTextNode(''))
          controls.push(radio)
          input.append(line)
        }
      } else {
        controls.push(input)
        if (typed) for (const [i] of choices.entries()) input.add(new win.Option('', String(hydrated ? choices[i].value : i)))
      }
      const help = doc.createElement('small')
      help.id = id + '-help'
      const issue = doc.createElement('small')
      issue.id = id + '-error'
      issue.className = 'jot-issue'
      issue.setAttribute('aria-live', 'polite')
      if (input.localName === 'select') {
        const box = doc.createElement('span')
        box.dataset.piece = 'select'
        box.append(input)
        el.replaceChildren(label, box, help, issue)
      } else el.replaceChildren(label, input, help, issue)
      inner = { shape, label, input, controls, help, issue, offset:0 }
    }
    if (!inner.bound) {
      inner.bound = true
      const {controls} = inner
      function interaction(event, op) {
        const info = metadata.get(el)
        if (painting || disposed || !info || !screen.contains(el) || event.relatedTarget instanceof win.Node && el.contains(event.relatedTarget)) return
        if (info.node.field == null || info.disabled) return
        if (op === 'focus' && !info.node.on?.focus) return
        if (op === 'blur' && !info.node.on?.blur && !info.node.on?.change && !el.closest('form') &&
            !['required', 'min', 'max', 'minLength', 'maxLength', 'pattern', 'validate', 'validateOn'].some(k => k in info.attrs)) return
        apply({ op, revision: current.revision, field: info.node.field })
      }
      if (!metadata.get(el).focusTracking) {
        el.addEventListener('focusin', event => interaction(event, 'focus'))
        el.addEventListener('focusout', event => interaction(event, 'blur'))
        metadata.get(el).focusTracking = true
      }
      for (const control of controls) {
        let completed
        const edit = event => {
          if (event.isComposing || composing.has(control) || painting || disposed || !screen.contains(control)) return
          // Some engines send a second input event with the same final text.
          if (completed !== undefined) {
            const duplicate = completed.value === control.value && completed.revision === current.revision
            completed = undefined
            if (duplicate) return
          }
          const info = metadata.get(el)
          if (control.disabled || control.readOnly || !info) return
          const value = readField(inner, info.attrs)
          apply({ op: 'edit', revision: current.revision, field: info.node.field, value })
        }
        control.addEventListener(typed || type === 'checkbox' ? 'change' : 'input', edit)
        if (!typed && type !== 'checkbox') {
          control.addEventListener('compositionstart', () => {
            if (disposed || painting || control.disabled || control.readOnly || !screen.contains(control)) return
            completed = undefined
            composing.set(control, control.value)
          })
          control.addEventListener('compositionend', event => {
            const before = composing.get(control)
            composing.delete(control)
            if (before === undefined || painting || disposed || !screen.contains(control)) return
            if (before === control.value) paint()
            else edit(event)
            const marker = completed = { value: control.value, revision: current.revision }
            win.setTimeout(() => { if (completed === marker) completed = undefined }, 0)
          })
        }
      }
    }
    metadata.get(el).editor = inner
    const { label, input, controls, help, issue } = inner
    const caption = attrs.label ?? attrs.name ?? ''
    const hint = attrs.help ?? ''
    const problem = describe(node.error, node)
    if (label.textContent !== caption) label.textContent = caption
    if (help.textContent !== hint) help.textContent = hint
    if (issue.textContent !== problem) issue.textContent = problem
    const description = [references(node.aria?.describedby),help.textContent && help.id, node.error && issue.id].filter(Boolean).join(' ')
    attr(input,'aria-labelledby',references(node.aria?.labelledby) ?? (isGroup ? label.id : null))
    attr(input,'aria-controls',references(node.aria?.controls))
    attr(el, 'data-editor', type)
    if (node.field != null) fields.set(node.field, isGroup ? controls.find((_, i) => choices[i].value === attrs.value) ?? controls[0] : input)
    if (isGroup) {
      attr(input, 'aria-describedby', description || null)
      attr(input, 'aria-invalid', node.error ? true : null)
      attr(input, 'aria-label', node.aria?.label)
    }
    for (const [i, control] of controls.entries()) {
      control.disabled = blocked || Boolean(attrs.readonly && (typed || type === 'checkbox'))
      control.readOnly = Boolean(attrs.readonly)
      control.required = Boolean(attrs.required)
      attr(control, 'placeholder', attrs.placeholder)
      attr(control, 'aria-describedby', description || null)
      attr(control, 'aria-invalid', node.error ? true : null)
      attr(control, 'aria-errormessage', node.error ? issue.id : null)
      if (!isGroup) {
        attr(control, 'aria-label', node.aria?.label)
        attr(control, 'autocomplete', autocomplete(node))
        if (hydrated) attr(control,'name',attrs.name)
      }
      if (type === 'number' || type === 'date') {
        attr(control, 'min', attrs.min)
        attr(control, 'max', attrs.max)
        attr(control, 'step', attrs.step ?? (type === 'number' ? 'any' : null))
      }
      if (isGroup) {
        const text = control.parentNode.lastChild
        if (text.data !== choices[i].label) text.data = choices[i].label
        control.checked = choices[i].value === attrs.value
      } else if (type === 'checkbox') control.checked = Boolean(attrs.value)
      else if (type === 'select') {
        choices.forEach((item, j) => {
          const option = input.options[j + inner.offset]
          if (option.textContent !== item.label) option.textContent = item.label
        })
        const index = choices.findIndex(item => item.value === attrs.value) + inner.offset
        if (input.selectedIndex !== index) input.selectedIndex = index
      } else {
        const next = String(attrs.value ?? '')
        const numericEdit = type === 'number' && doc.activeElement === input &&
          (input.valueAsNumber === attrs.value || input.validity.badInput && attrs.value == null)
        if (!composing.has(input) && input.value !== next && !numericEdit) input.value = next
        if (type === 'textarea') input.rows = attrs.rows ?? 3
      }
    }
  }

  function interactive(el, n, disabled) {
    const press = n.on?.press
    const button = n.tag === 'button'
    const semantic = Boolean(press && !button)
    if (button) {
      el.type = press?.action === 'form.submit' ? 'submit' : 'button'
      el.disabled = disabled
      // Blur can insert a validation message between mouse-down and mouse-up,
      // moving Submit out from under the pointer. Keep the editor focused
      // until a real click, including when the pointer leaves or is cancelled.
      el.onmousedown = press?.action === 'form.submit' ? event => {
        const active = el.getRootNode().activeElement
        if (event.button === 0 && active?.form === el.form && active?.closest('[data-editor]')) {
          event.preventDefault()
        }
      } : null
    }
    attr(el, 'data-control', press || button || n.tag === 'field' || n.tag === 'link' ? '' : null)
    attr(el, 'role', semantic ? 'button' : n.aria?.role)
    attr(el, 'tabindex', semantic ? disabled ? -1 : 0 : null)
    attr(el, 'aria-disabled', semantic ? disabled : null)
    const activate = event => {
      if (disposed || !screen.contains(el) || event.target.closest('[data-control]') !== el) return
      event.stopPropagation()
      if (button) event.preventDefault()
      if (!disabled && press) {
        let handle = press.event
        if (press.action === 'form.submit') {
          if (composingIn(el.form)) return
          if (event.detail > 0 && el.getRootNode().activeElement?.closest('[data-editor]')) {
            const form = el.form
            el.focus({preventScroll:true})
            // A user blur/change handler can redraw or retire this button.
            const now = metadata.get(el)?.node?.on?.press
            if (disposed || !screen.contains(el) || el.form !== form || el.disabled || now?.action !== press.action) return
            handle = now.event
          }
        }
        const layer = surfaces.owner(el)
        const out = apply({ op:'press', revision:current.revision, event:handle })
        if (out.ok && !layer?.keepOpen) layer?.close()
      }
    }
    el.onclick = press || button ? activate : null
    el.onkeydown = semantic ? event => {
      if (event.target !== el || event.repeat || ![' ', 'Enter'].includes(event.key)) return
      event.preventDefault()
      activate(event)
    } : null
  }

  function patch(el, node, blocked) {
    const attrs = effective(node, width)
    const disabled = blocked || Boolean(attrs.disabled)
    const info = metadata.get(el)
    const priorAria = info.node?.aria
    Object.assign(info, { node, attrs, disabled })
    if (node.tag === 'button' && el.localName === 'span') {
      el.dataset.piece = 'with-help'
      el.style.flexGrow = attrs.grow ?? ''
      attr(el,'aria-hidden',node.aria?.hidden)
      if (!info.primary) {
        info.primary = doc.createElement('button')
        metadata.set(info.primary,{})
        el.append(info.primary)
      }
      patch(info.primary,node,blocked)
      notices.help(el,info.primary)
      return
    }
    // The live layout now owns these properties, including clearing a
    // breakpoint or changing a keyed node's presentation after an action.
    if (el.hasAttribute('data-jot-rule')) el.removeAttribute('data-jot-rule')
    attr(el, 'data-jot', node.tag)
    if (el.localName === 'th') el.scope = 'col'
    attr(el, 'data-variant', node.variant)
    attr(el, 'data-part', attrs.part)
    attr(el, 'data-id', attrs.id)
    if (attrs.id || info.documentId) {
      info.documentId = documentId(attrs.id)
      attr(el, 'id', info.documentId)
    }
    if (hydrated) attr(el, 'data-jot-key', JSON.stringify(attrs.key))
    if (node.tag === 'button') attr(el, 'data-size', attrs.size)
    for (const name of ['pressed', 'label', 'expanded', 'live', 'hidden']) attr(el, 'aria-' + name, node.aria?.[name])
    for (const name of ['current','haspopup','busy','atomic','selected']) {
      if (node.aria?.[name] != null || priorAria?.[name] != null) attr(el,'aria-'+name,node.aria?.[name])
    }
    if (node.tag !== 'field') for (const name of ['labelledby','describedby','controls']) {
      if (node.aria?.[name] != null || priorAria?.[name] != null) attr(el,'aria-'+name,references(node.aria?.[name]))
    }
    layout(el, node.tag, attrs)
    if (node.tag === 'flex' && (node.data?.skeleton || el.hasAttribute('data-jot-skeleton'))) loadingShape(el,node)
    interactive(el, node, disabled)
    if (surfaces.render(el,node,attrs,disabled) || navigation.render(el,node,attrs,disabled) ||
        notices.render(el,node,attrs,disabled) || carousels.render(el,node,attrs,disabled)) {
      // A nested control owns its own pieces, even if both controls use the same name.
      if (node.parts || info.styled) {
        for (const piece of el.querySelectorAll('[data-piece]')) {
          if (piece.closest('[data-jot]') !== el) continue
          const name = piece.dataset.piece
          const part = node.parts?.[name]
          if (part || info.styled?.[name]) style(piece, part ? effective(part, width) : {})
        }
        info.styled = node.parts
      }
      return
    }
    if (node.drag || node.drop) attr(el,'role',node.aria?.role ?? 'group')
    if (node.tag === 'progress') {
      attr(el, 'max', attrs.max)
      attr(el, 'value', attrs.value)
    }
    // A trusted host may supply a persistent editor or nested screen for an empty
    // layout part. Only the host can register an element. Ordinary children win.
    const slot = (node.tag === 'flex' || node.tag === 'section') && attrs.part &&
      !node.children?.length && options.parts?.get(attrs.part)
    if (slot) {
      attr(el, 'data-control', '')
      if (slot.parentNode !== el) el.replaceChildren(slot)
      info.slot = slot
      return
    }
    if (info.slot) {
      if (info.slot.parentNode === el) info.slot.remove()
      delete info.slot
    }
    if (renderers && !disabled && attrs.part && (node.tag === 'section' || node.tag === 'flex')) {
      rendererNodes.set(el,{part:attrs.part,key:attrs.key ?? null,props:node.data ?? {}})
    }
    if (node.tag === 'field') { field(el, node, attrs, disabled); return }
    if (node.tag === 'image') {
      for (const [key,name] of [['loading','loading'],['decoding','decoding'],['fetchPriority','fetchpriority']]) {
        if (attrs[key] != null || info.imageHints?.[key] != null) attr(el,name,attrs[key])
      }
      for (const dim of ['width','height']) {
        const size = attrs[dim]
        if (size != null || info.imageHints?.[dim] != null) {
          attr(el,dim, Number.isInteger(size) && size>0 && size<=4294967295 ? size : null)
        }
      }
      info.imageHints = attrs
      const src = options.offline ? null : destination(attrs.src, doc, true, routeBase)
      const candidates = src && images?.get(attrs.src)
      if (images) {
        // Set sizes before srcset. Reassigning identical attributes can
        // trigger a second request or discard the browser's selected source.
        for (const key of ['sizes','srcset']) {
          const value = candidates?.[key] ?? null
          if (el.getAttribute(key)!==value) attr(el,key,value)
        }
      }
      if (!src || el.src !== src) attr(el, 'src', src)
      el.alt = attrs.decorative ? '' : attrs.alt ?? ''
      el.style.width = size(attrs.width)
      el.style.height = size(attrs.height)
      el.style.aspectRatio = Number.isFinite(attrs.ratio) && attrs.ratio > 0 ? String(attrs.ratio) : ''
      el.style.objectFit = ['cover','contain','fill'].includes(attrs.fit) ? attrs.fit : ''
      return
    }
    if (node.tag === 'link') {
      for (const key of ['gallery','photo']) {
        const value = node.data?.[key]
        attr(el,'data-' + key,typeof value === 'string' ? value : null)
      }
      let url = attrs.url
      if (!hydrated && !options.documentIds && typeof url === 'string' && url.startsWith('#')) {
        const target = documentId(url.slice(1))
        if (target) url = '#' + target
      }
      const href = disabled || options.offline ? null : destination(url, doc, false, routeBase)
      if (!hydrated || !href || el.href !== href) attr(el, 'href', href)
    }
    if (node.tag === 'form') {
      el.noValidate = true
      el.onsubmit = e => {
        e.preventDefault()
        if (node.form == null || disabled || disposed || !screen.contains(el) || composingIn(el)) return
        apply({ op: 'submit', revision: current.revision, form: node.form })
      }
    }
    const children = node.children ?? node.content ?? []
    if (node.tag === 'table') {
      const [headers, rows] = tableGroups(children)
      // Reconcile keyed entries inside a stable tbody, even with no rows.
      const body = el.tBodies[0] ?? el.createTBody()
      if (!metadata.has(body)) metadata.set(body, {auxiliary:true})
      reconcile(el, headers, disabled)
      reconcile(body, rows, disabled)
    } else if (node.tag === 'headers') {
      reconcile(el.rows[0] ?? el.insertRow(), children, disabled)
    } else {
      reconcile(el, node.drag ? children.filter(n => n.tag !== 'slot') : children, disabled)
    }
    if (node.tag === 'button') {
      const caption = node.variant === 'ghost' && node.aria?.label && el.firstElementChild?.localName === 'strong'
        ? [...el.querySelectorAll(':scope > span')].map(e=>e.textContent).filter(Boolean).join(', ') : null
      attr(el,'aria-description',caption || null)
    }
    if (node.drag || node.drop || info.move || el.hasAttribute('data-drop')) {
      drag.render(el,node,disabled)
      if (info.move && (node.parts?.handle || info.styled?.handle)) {
        style(info.move.face,node.parts?.handle ? effective(node.parts.handle,width) : {})
        info.styled = node.parts
      }
    }
  }

  function reconcile(parent, nodes, disabled) {
    if (hydrated) nodes = htmlChildren(nodes)
    const prior = new Map()
    for (const child of parent.childNodes) {
      const info = metadata.get(child)
      if (!info?.auxiliary) prior.set(info?.key,child)
    }
    const keys = new Set()
    const names = fieldNames(nodes)
    for (const [i, n] of nodes.entries()) {
      const string = typeof n === 'string'
      const key = nodeKey(n, i, names)
      if (keys.has(key)) throw new Error('Duplicate sibling key.')
      keys.add(key)
      let el = prior.get(key)
      const tag = string ? '#text' : elementTag(n, parent)
      if (el && el.nodeName.toLowerCase() === tag && (string || metadata.get(el)?.node?.tag === n.tag)) prior.delete(key)
      else {
        el = string ? doc.createTextNode('') : doc.createElement(tag)
        metadata.set(el, { key })
      }
      const target = parent.childNodes[i] ?? null
      if (el !== target) {
        if (el.parentNode === parent && el.contains(parent.getRootNode().activeElement)) {
          // Detaching a focused subtree ends native composition. Move the intervening
          // siblings past it instead. The first i children are already in final order.
          const after = el.nextSibling
          let sibling = target
          while (sibling && sibling !== el) {
            const next = sibling.nextSibling
            parent.insertBefore(sibling, after)
            sibling = next
          }
        } else parent.insertBefore(el, target)
      }
      if (!string) patch(el, n, disabled)
      else if (el.data !== n) el.data = n
    }
    for (const old of prior.values()) old.remove()
  }

  function paint() {
    const scope = root.getRootNode?.() ?? doc
    const active = scope.activeElement
    const restore = active && root.contains(active)
    const selection = restore && typeof active.selectionStart === 'number' ? [active.selectionStart, active.selectionEnd, active.selectionDirection] : null
    width = measure()
    painting = true
    fields.clear()
    rendererNodes?.clear()
    try {
      // Theme metadata belongs to this mounted document. Multiple embedded
      // screens can have different palettes under the same system appearance.
      attr(options.paletteRoot ?? root, 'data-palette', current.view.meta?.theme)
      ids = fragmentIds(current.view.children)
      reconcile(screen, current.view.children, false)
      renderers?.sync(rendererNodes)
      carousels.refresh()
      drag.refresh()
      notices.refresh()
      surfaces.reposition()
      if (restore && active.isConnected && !active.disabled && active !== scope.activeElement) {
        active.focus({ preventScroll: true })
        if (selection) active.setSelectionRange(...selection)
      }
    } finally { painting = false }
  }

  function resize() { if (!disposed && current) paint() }
  win.addEventListener('resize', resize)
  const observer = container && win.ResizeObserver ? new win.ResizeObserver(() => {
    if (!disposed && current && !painting && measure() !== width) resize()
  }) : null
  observer?.observe(container)
  // The host's generic persistence key has no account partition.
  if (group) {
    let uncertain
    group.publish = (message, frame) => {
      const result = apply(message, false, frame)
      if (message.op === 'uncertain' && frame.actionError?.code === 'write-uncertain' && error.firstChild) {
        uncertain = {request:message.request, node:error.firstChild}
      } else if (uncertain?.node !== error.firstChild) uncertain = undefined
      return result
    }
    // A late receipt may only clear its own message, even if a newer
    // failure has the same text. This never mutates the model or its watch.
    group.acknowledgeWrite = request => {
      if (disposed || !uncertain || uncertain.request !== request || uncertain.node !== error.firstChild) return false
      uncertain = undefined
      error.textContent = ''
      return true
    }
  }
  const initial = matched?.initial ?? group?.initial ?? (storage && key ? send({ op: 'view' }) : undefined)
  if (storage && key && !initial?.session) {
    let code = 'unavailable'
    try {
      // Reading the localStorage property itself may throw, e.g. in a sandboxed frame.
      if (storage === 'local') storage = win.localStorage
      previous = storage.getItem(key)
      // Only a missing key permits a fresh save. Empty and truncated strings count
      // as existing data. Never write through an unreadable or incompatible copy.
      if (previous != null) {
        code = 'unreadable'
        const saved = JSON.parse(previous)
        if (!saved || typeof saved !== 'object' || Array.isArray(saved)) throw new Error('Invalid save data.')
        const message = { op:'restore', saved }
        const restored = send(message)
        if (!restored.ok || !restored.view) {
          if (restored.error?.code === 'incompatible-save') code = 'incompatible'
          if (restored.error?.code === 'save-too-large') code = 'save-too-large'
          throw new Error('The model could not restore this snapshot.')
        }
        apply(message, false, restored)
      }
      writable = true
    } catch (e) { pauseSaving(e, code) }
  }
  if (!current) apply({ op: 'view' }, false, initial)
  return {
    request: (message, remember) => apply(message, remember),
    // Capture the revision when starting delayed work. Discard an obsolete result
    // without replacing the visible error state of a newer screen or account.
    replaceProps(values, revision = current.revision, pageURL) {
      if (disposed) throw new Error('This screen has been unmounted.')
      if (revision !== current.revision) {
        return { ok:false, revision:current.revision, error:{ code:'stale-event', detail:revision } }
      }
      // History is published after a successful update. Resolve relative
      // links, images and fragment references against the incoming page now.
      const previous = routeBase
      try {
        if (pageURL !== undefined) {
          const page = new URL(pageURL, doc.baseURI)
          if (!['http:','https:'].includes(page.protocol) || page.origin!==win.location.origin || page.username || page.password) {
            throw new Error('Expected a same-origin route URL.')
          }
          const base = doc.querySelector('base[href]')?.getAttribute('href')
          routeBase = base == null ? page.href : new URL(base,page).href
        }
        return apply({ op:'props', revision, values }, false)
      } finally { routeBase = previous }
    },
    refresh: (resource, revision = current.revision) => apply({ op:'refresh', revision, resource }, false),
    retryLoads: () => loads?.retryFailed(),
    changeSession: active => apply({ op:'session', revision:current.revision, active }, false),
    resize,
    get value() { return current },
    dispose() {
      if (disposed) return
      disposed = true
      clearStorageNotice()
      loads?.dispose()
      writes?.dispose()
      disconnect()
      if (options.ownModel) send.close?.()
      observer?.disconnect()
      win.removeEventListener('resize', resize)
      root.replaceChildren()
    },
  }
}
