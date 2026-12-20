// Progressive enhancement for a static reader or an existing Jot screen.
// The DOM supplies two opaque IDs. Only the explicit catalog supplies URLs.
import { createImageViewer, icon } from './viewer.mjs'

const mounted = new WeakSet()
let sequence = 0
const text = value => typeof value === 'string' && value.trim() !== ''

function catalog(galleries, doc) {
  const groups = new Map()
  for (const [name, items] of Object.entries(galleries)) {
    if (!text(name) || !Array.isArray(items) || !items.length) throw new TypeError('Expected a named, nonempty gallery.')
    const photos = new Map()
    for (const entry of items) {
      if (!text(entry?.id) || photos.has(entry.id)) throw new TypeError('Each photo needs a unique string ID in its gallery.')
      const { id, src, alt, title, caption, width, height } = entry
      if (!text(alt) || (title != null && !text(title)) || (caption != null && typeof caption !== 'string')) {
        throw new TypeError('Expected meaningful image alt text and plain captions.')
      }
      if (!text(src) || src.trim() !== src || /[\x00-\x1f\\]/.test(src) || src.startsWith('//')) {
        throw new TypeError('Invalid photo URL.')
      }
      const url = new URL(src, doc.baseURI)
      const local = url.protocol === 'file:' && doc.location.protocol === 'file:' && !/^[a-z]+:/i.test(src)
      if ((!local && !['http:', 'https:'].includes(url.protocol)) || url.username || url.password) {
        throw new TypeError('Invalid photo URL.')
      }
      if (width != null || height != null) {
        if (![width,height].every(n => Number.isSafeInteger(n) && n > 0)) throw new TypeError('Provide both photo dimensions.')
      }
      photos.set(id, {
        item:id, src, alt, title:title ?? alt, width, height,
        details:caption ? [{text:caption}] : [],
      })
    }
    groups.set(name,photos)
  }
  return groups
}

function possible(el) {
  return el?.isConnected && typeof el.focus === 'function' &&
    !el.closest('[inert],[hidden],[aria-disabled="true"],:disabled')
}

/** Attach once per root. A controlled host may approve a navigation with
 * onRequest(selection, accept). An outdated accept() is a no-op. */
export function attachGalleries(root, galleries, options = {}) {
  if (!root?.ownerDocument || mounted.has(root)) throw new Error('Expected an available gallery root.')
  const doc = root.ownerDocument
  // Keep a portal outside reconciled markup so it never changes hydration.
  const managed = root.closest('[data-jot],.jot-screen') || root.querySelector(':scope > .jot-screen')
  const host = options.host ?? (managed ? doc.body : root)
  if (!host || host.ownerDocument !== doc) throw new TypeError('The gallery host must share the trigger document.')
  const { onChange, onRequest, onClose, layout = 'lightbox', loop = true } = options
  if (!['lightbox','full'].includes(layout)) throw new TypeError('Use a lightbox or full gallery.')
  let groups = catalog(galleries,doc)
  let active, modal, disposed = false, version = 0

  function piece(tag, name) {
    const el = doc.createElement(tag)
    el.dataset.piece = name
    el.setAttribute('part',name)
    if (tag === 'button') el.type = 'button'
    if (name === 'back') icon(el,'previous','Previous image')
    if (name === 'forward') icon(el,'next','Next image')
    return el
  }
  function build() {
    const value = createImageViewer({
      el:host, piece, showCaptions:true,
      direction:() => doc.defaultView.getComputedStyle(value.viewer).direction === 'rtl' ? -1 : 1,
      select(photo) {
        const changed = !active || active.id !== photo.item
        version++
        active = Object.freeze({gallery:value.viewer.dataset.jotGallery, id:photo.item})
        if (changed) onChange?.(active)
      },
      request: onRequest && (photo => {
        if (active.id === photo.item) return false
        const ticket = ++version
        const next = Object.freeze({gallery:active.gallery, id:photo.item})
        onRequest(next, () => ticket === version && select(next.id))
      }),
      onDismiss() {
        const previous = active
        version++
        active = undefined
        if (!disposed && previous) onClose?.(previous)
      },
    })
    const dialog = value.viewer
    const title = dialog.querySelector('[data-piece=caption]')
    const details = dialog.querySelector('[data-piece=image-details]')
    title.id = 'jot-photo-' + ++sequence
    details.id = title.id + '-description'
    dialog.setAttribute('aria-labelledby',title.id)
    dialog.setAttribute('aria-describedby',details.id)
    dialog.removeAttribute('aria-label')
    return value
  }
  function open(gallery, id, trigger = root.getRootNode().activeElement) {
    const items = groups.get(gallery), item = items?.get(id)
    if (disposed || active || !item || !host.isConnected || !possible(trigger) || trigger.ownerDocument !== doc) return false
    modal ??= build()
    if (!modal.viewer.showModal) return false
    modal.viewer.dataset.jotGallery = gallery
    modal.update([...items.values()],loop,layout)
    return modal.open(item,trigger)
  }
  function select(id) {
    if (disposed || !active) return false
    const photo = groups.get(active.gallery)?.get(id)
    if (!photo) return false
    if (id === active.id) { version++; return true }
    return modal.select(photo)
  }
  function click(event) {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.altKey || event.shiftKey || event.metaKey) return
    const trigger = event.target.closest?.('a,button,input,select,textarea,[role=button],[contenteditable]')
    if (!trigger || !root.contains(trigger) || !possible(trigger)) return
    if (trigger.localName === 'a') {
      if (trigger.hasAttribute('download') || (trigger.target && trigger.target !== '_self')) return
    } else if (trigger.localName !== 'button' || (trigger.form && trigger.type !== 'button')) return
    if (open(trigger.dataset.gallery,trigger.dataset.photo,trigger)) event.preventDefault()
  }
  mounted.add(root)
  root.addEventListener('click',click)
  return {
    open, select,
    get value() { return active },
    close() { modal?.dismiss() },
    update(galleries) {
      if (disposed) return false
      groups = catalog(galleries,doc)
      version++
      if (active) {
        const items = groups.get(active.gallery)
        modal.update(items ? [...items.values()] : [],loop,layout)
      }
      return true
    },
    dispose() {
      if (disposed) return
      disposed = true
      version++
      root.removeEventListener('click',click)
      mounted.delete(root)
      modal?.dispose()
      groups.clear()
    },
  }
}
