import { createImageViewer, icon } from './viewer.mjs'

// Local projects may supply a normal Jot image. The offline gallery has
// its own drawings as CSS data URLs. Accept only those embedded images.
function photo(item) {
  const image = item.matches('img') ? item : item.querySelector('img[src]')
  let src = image?.getAttribute('src') && (image.currentSrc || image.src)
  if (!src) {
    const art = item.ownerDocument.defaultView.getComputedStyle(item).getPropertyValue('--jot-slide-image').trim()
    src = /^url\(["']?(data:image\/(?:svg\+xml|png|jpe?g|webp|avif);base64,[\w+/=]+)["']?\)$/i.exec(art)?.[1]
  }
  if (!src) return null
  // Keep the viewer read-only. Use the slide's visible, non-interactive
  // text as metadata and never duplicate a field, link or button.
  const heading = item.querySelector('h1,h2,h3,h4,h5,h6')
  const title = item.getAttribute('aria-label') || heading?.textContent || image?.alt || ''
  const details = []
  for (const node of item.querySelectorAll('[data-jot=text]')) {
    const owner = node.closest('a,button,[data-control],[data-jot=field],[hidden],[aria-hidden=true],dialog')
    if ((owner && item.contains(owner) && owner !== item) || node.querySelector('a,button,[data-control],[hidden],[aria-hidden=true]')) continue
    const text = node.textContent.trim()
    if (text && text !== title) details.push({text,part:node.dataset.part})
  }
  const kicker = heading && item.querySelector('[data-jot=text],h1,h2,h3,h4,h5,h6') !== heading &&
    details[0]?.text === item.querySelector('[data-jot=text]')?.textContent.trim() ? details.shift().text : ''
  return {item,src,title,alt:image?.alt || title,kicker,details}
}

export function createViewer({el,track,piece,select,pause,direction}) {
  const expand = piece('button','expand')
  icon(expand,'expand','View image full screen')
  expand.setAttribute('aria-haspopup','dialog')
  expand.hidden = true
  el.append(expand)
  const modal = createImageViewer({el,piece,direction,select:photo=>select(photo.item)})
  let photos = [], entry = null

  function open(photo) {
    if (!photo || expand.disabled || !el.isConnected || modal.current) return
    pause()
    modal.open(photo,expand)
  }
  expand.onclick = e => { e.stopPropagation(); open(entry) }
  function click(event) {
    if (expand.disabled || event.target.closest('a,button,input,[data-control]')) return
    const item = photos.find(p=>p.item.contains(event.target))
    if (!item) return
    const art = event.target === item.item && item.item.hasAttribute('data-cover')
    if (event.target.matches('img') || art) { event.stopPropagation(); open(item) }
  }
  track.addEventListener('click',click)
  return {
    update(enabled, disabled, looping, mode) {
      const label = mode === 'lightbox' ? 'Open image in lightbox' : 'View image full screen'
      expand.setAttribute('aria-label',label)
      expand.title = label
      expand.disabled = disabled
      photos = enabled ? [...track.children].map(photo).filter(Boolean) : []
      const covers = new Set(photos.map(p=>p.item))
      for (const item of track.children) item.toggleAttribute('data-cover',covers.has(item) && !disabled)
      modal.update(disabled ? [] : photos,looping,mode,false)
      if (!enabled || !photos.length) expand.hidden = true
    },
    active(item) {
      entry = photos.find(p=>p.item===item)
      expand.hidden = !entry
    },
    dispose() {
      track.removeEventListener('click',click)
      modal.dispose()
      expand.remove()
    },
  }
}
