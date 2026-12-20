// Shared modal, gestures and zoom. The caller owns the photo list, selection
// policy and the exact element that should regain focus on close.
const paths = {
  next:'M4 12h16m-7-7 7 7-7 7',
  previous:'M20 12H4m7-7-7 7 7 7',
  expand:'M9 4H4v5m11-5h5v5M4 15v5h5m6 0h5v-5',
  close:'M6 6l12 12M6 18 18 6',
  zoom:'M10 7v6m-3-3h6m4 0a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',
  fit:'M7 10h6m4 0a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',
  screen:'M5 3H3v4m18 0V3h-4M3 17v4h4m10 0h4v-4M7 7h10v10H7z',
  restore:'M4 9h5V4m6 0v5h5M4 15h5v5m6 0v-5h5',
}
export function icon(button, name, label) {
  const doc = button.ownerDocument, ns = 'http://www.w3.org/2000/svg'
  const svg = doc.createElementNS(ns,'svg'), path = doc.createElementNS(ns,'path')
  svg.setAttribute('viewBox','0 0 24 24')
  svg.setAttribute('width','21')
  svg.setAttribute('height','21')
  svg.setAttribute('aria-hidden','true')
  svg.setAttribute('focusable','false')
  path.setAttribute('fill','none')
  path.setAttribute('stroke','currentColor')
  path.setAttribute('stroke-width','2')
  path.setAttribute('stroke-linecap','round')
  path.setAttribute('stroke-linejoin','round')
  path.setAttribute('d',paths[name])
  svg.append(path)
  button.replaceChildren(svg)
  button.setAttribute('aria-label',label)
  button.title = label
}

export function createImageViewer({el,piece,select,request,onDismiss,direction,showCaptions = false}) {
  const doc = el.ownerDocument
  const viewer = piece('dialog','viewer')
  const stage = piece('div','image-stage'), area = piece('div','image-area')
  const wash = piece(showCaptions ? 'div' : 'img','image-backdrop')
  wash.alt = ''
  wash.setAttribute('aria-hidden','true')
  const image = piece('img','image'), error = piece('span','image-error')
  const header = piece('div','image-header'), footer = piece('div','image-footer')
  const position = piece('span','position'), caption = piece(showCaptions ? 'h3' : 'span','caption')
  const close = piece('button','close'), zoom = piece('button','zoom'), screen = piece('button','screen')
  const back = piece('button','back'), next = piece('button','forward')
  let photos = [], current = null, trigger = null, loop = false, pointer = null, disposed = false
  const description = piece('div','image-description')
  const kicker = piece('span','image-kicker'), details = piece(showCaptions ? 'p' : 'div','image-details')
  const strip = piece('div','filmstrip')
  strip.setAttribute('role','group')
  strip.setAttribute('aria-label','Choose image')
  let enlarged = false, preferred = 'full'
  viewer.setAttribute('aria-label','Image viewer')
  viewer.hidden = true
  image.draggable = false
  caption.setAttribute('aria-live','polite')
  caption.setAttribute('aria-atomic','true')
  icon(close,'close','Close image viewer')
  icon(screen,'screen','Enter device full screen')
  screen.hidden = !doc.fullscreenEnabled || !stage.requestFullscreen
  back.dataset.arrow = 'previous'
  next.dataset.arrow = 'next'
  back.setAttribute('aria-label','Previous image')
  next.setAttribute('aria-label','Next image')
  error.setAttribute('role','status')
  error.textContent = 'Image unavailable'
  error.hidden = true
  area.append(image,error)
  header.append(position,zoom,screen,close)
  description.append(kicker,caption,details,strip)
  footer.append(back,description,next)
  stage.append(wash,area,header,footer)
  viewer.append(stage)
  el.append(viewer)

  function layout(mode) {
    viewer.dataset.viewer = stage.dataset.viewer = mode
    const lightbox = mode === 'lightbox'
    if (preferred === 'lightbox') {
      screen.hidden = false
      icon(screen,lightbox ? 'expand' : 'restore',lightbox ? 'View image full screen' : 'Return to lightbox')
    } else {
      screen.hidden = !doc.fullscreenEnabled || !stage.requestFullscreen
      updateScreenIcon()
    }
    stage.removeAttribute('data-quiet')
    if (current) describe(photos.indexOf(current))
  }

  function filmstrip(index) {
    strip.hidden = stage.dataset.viewer !== 'filmstrip' || photos.length < 2
    if (strip.hidden) { strip.replaceChildren(); return }
    // Reuse the thumbnail buttons so keyboard focus survives a change of slide.
    while (strip.childElementCount > photos.length) strip.lastElementChild.remove()
    photos.forEach((photo,i)=>{
      let button = strip.children[i]
      if (!button) {
        button = piece('button','thumbnail')
        const preview = doc.createElement('img')
        preview.alt = ''
        preview.draggable = false
        preview.loading = 'lazy'
        button.append(preview)
        button.onclick = () => show(i)
        strip.append(button)
      }
      const preview = button.firstElementChild
      if (preview.getAttribute('src') !== photo.src) preview.src = photo.src
      button.tabIndex = index === i ? 0 : -1
      button.setAttribute('aria-label','Show image '+(i+1)+(photo.title ? ', '+photo.title : ''))
      if (i === index) button.setAttribute('aria-current','true')
      else button.removeAttribute('aria-current')
    })
    const active = strip.children[index]
    if (strip.scrollWidth > strip.clientWidth) {
      const rect = active.getBoundingClientRect(), bounds = strip.getBoundingClientRect()
      strip.scrollLeft += (rect.left+rect.right-bounds.left-bounds.right)/2
    }
  }

  function ratio() {
    if (image.naturalWidth && image.naturalHeight) {
      stage.style.setProperty('--photo-ratio',String(image.naturalWidth/image.naturalHeight))
    }
  }

  function fitZoom() {
    const w = area.clientWidth, h = area.clientHeight
    if (enlarged && image.naturalWidth && image.naturalHeight) {
      const scale = 2*Math.min(w/image.naturalWidth,h/image.naturalHeight)
      image.style.width = Math.max(w,Math.round(image.naturalWidth*scale))+'px'
      image.style.height = Math.max(h,Math.round(image.naturalHeight*scale))+'px'
    } else {
      image.style.width = image.style.height = ''
    }
    area.scrollLeft = (area.scrollWidth-w)/2
    area.scrollTop = (area.scrollHeight-h)/2
  }
  const Resize = doc.defaultView.ResizeObserver
  const resize = Resize && new Resize(()=>{ if (enlarged) fitZoom() })
  image.onload = () => { ratio(); if (enlarged) fitZoom() }

  function magnify(on) {
    enlarged = on
    area.toggleAttribute('data-zoom',on)
    icon(zoom,on ? 'fit' : 'zoom',on ? 'Zoom out' : 'Zoom in')
    fitZoom()
  }
  function describe(index) {
    image.alt = current.alt
    for (const name of ['width','height']) {
      if (current[name]) image.setAttribute(name,current[name])
      else image.removeAttribute(name)
    }
    position.textContent = (index+1)+' / '+photos.length
    caption.textContent = current.title || 'Image '+(index+1)
    const info = showCaptions || stage.dataset.viewer === 'details'
    kicker.textContent = info ? current.kicker : ''
    kicker.hidden = !kicker.textContent
    details.hidden = !info || !current.details.length
    details.replaceChildren()
    description.scrollTop = 0
    if (info) {
      for (const detail of current.details) {
        const label = doc.createElement('span')
        if (detail.part) label.dataset.info = detail.part
        label.textContent = detail.text
        details.append(label)
      }
    }
    filmstrip(index)
    back.hidden = next.hidden = photos.length < 2
    back.disabled = !loop && index === 0
    next.disabled = !loop && index === photos.length-1
  }
  function show(index, commit = false) {
    const total = photos.length
    if (loop) index = (index+total)%total
    const target = photos[index]
    if (disposed || !target || viewer.hidden) return false
    if (!commit && request) return request(target)
    current = target
    describe(index)
    error.hidden = true
    image.hidden = false
    zoom.disabled = false
    if (image.getAttribute('src') !== target.src) {
      if (target.width && target.height) stage.style.setProperty('--photo-ratio',String(target.width/target.height))
      image.src = target.src
      if (!showCaptions) wash.src = target.src
    }
    magnify(false)
    select(target)
    return true
  }
  function advance(n) { show(photos.indexOf(current)+n) }
  function open(target, source) {
    if (disposed || !photos.includes(target) || !el.isConnected || !viewer.hidden) return false
    layout(preferred)
    if (showCaptions) {
      current = target
      describe(photos.indexOf(target))
    }
    viewer.hidden = false
    try {
      if (viewer.showModal) viewer.showModal()
      else viewer.setAttribute('open','')
    } catch {
      // A rejected modal must leave the caller's normal link usable.
      current = null
      viewer.hidden = true
      return false
    }
    trigger = source
    resize?.observe(area)
    close.focus({preventScroll:true})
    return show(photos.indexOf(target),true)
  }
  function dismiss(restore = true) {
    if (viewer.hidden) return
    if (doc.fullscreenElement && stage.getRootNode().fullscreenElement === stage) doc.exitFullscreen().catch(()=>{})
    resize?.disconnect()
    viewer.hidden = true
    if (viewer.open && viewer.close) viewer.close()
    else viewer.removeAttribute('open')
    current = pointer = null
    enlarged = false
    image.removeAttribute('src')
    wash.removeAttribute('src')
    strip.replaceChildren()
    stage.style.removeProperty('--photo-ratio')
    const source = trigger
    trigger = null
    if (restore && source?.isConnected && !source.disabled && !source.closest('[hidden],[inert]')) {
      source.focus({preventScroll:true})
    }
    onDismiss?.()
  }
  image.onerror = () => {
    if (viewer.hidden || !image.getAttribute('src')) return
    image.hidden = true
    error.hidden = false
    zoom.disabled = true
  }
  close.onclick = () => dismiss()
  zoom.onclick = () => magnify(!enlarged)
  screen.onclick = async () => {
    if (preferred === 'lightbox') {
      layout(stage.dataset.viewer === 'lightbox' ? 'full' : 'lightbox')
      magnify(false)
      return
    }
    try {
      if (stage.getRootNode().fullscreenElement === stage) await doc.exitFullscreen()
      else await stage.requestFullscreen({navigationUI:'hide'})
    } catch {
      // Embedded browsers may decline OS fullscreen. The image stays open
      // in the full viewport, with all navigation and zoom controls intact.
      screen.hidden = true
      close.focus({preventScroll:true})
    }
  }
  stage.onfullscreenchange = updateScreenIcon
  function updateScreenIcon() {
    const active = stage.getRootNode().fullscreenElement === stage
    icon(screen,active ? 'restore' : 'screen',active ? 'Exit device full screen' : 'Enter device full screen')
  }
  back.onclick = () => advance(-1)
  next.onclick = () => advance(1)
  viewer.onclick = e => {
    e.stopPropagation()
    if (e.target === viewer && stage.dataset.viewer === 'lightbox') dismiss()
  }
  viewer.oncancel = e => { e.preventDefault(); dismiss() }
  viewer.onclose = () => { if (!viewer.open) dismiss() }
  viewer.onfocusin = () => stage.removeAttribute('data-quiet')
  viewer.onkeydown = event => {
    stage.removeAttribute('data-quiet')
    if (viewer.hidden || event.isComposing || event.altKey || event.metaKey || event.ctrlKey) return
    switch (event.key) {
      case 'Escape': dismiss(); break
      case 'ArrowLeft': advance(-direction()); break
      case 'ArrowRight': advance(direction()); break
      case 'Home': show(0); break
      case 'End': show(photos.length-1); break
      case '+': case '=': if (!zoom.disabled) magnify(true); break
      case '-': case '0': magnify(false); break
      default: return
    }
    if (!viewer.hidden && strip.contains(event.target)) strip.querySelector('[aria-current]')?.focus({preventScroll:true})
    event.stopPropagation()
    event.preventDefault()
  }
  // A single finger changes images. Let the browser handle pinch zoom and
  // native scrolling while enlarged, and never turn either into a slide change.
  area.onpointerdown = e => {
    if (!e.isPrimary || e.button !== 0) { pointer = null; return }
    if (enlarged && e.pointerType !== 'mouse') return
    pointer = {id:e.pointerId,x:e.clientX,y:e.clientY,left:area.scrollLeft,top:area.scrollTop}
    try { area.setPointerCapture?.(e.pointerId) } catch { pointer = null }
  }
  area.onpointermove = e => {
    if (enlarged && pointer?.id === e.pointerId) {
      area.scrollLeft = pointer.left-e.clientX+pointer.x
      area.scrollTop = pointer.top-e.clientY+pointer.y
    }
  }
  area.onpointercancel = area.onlostpointercapture = () => { pointer = null }
  area.onpointerup = e => {
    const start = pointer
    pointer = null
    if (start?.id !== e.pointerId || enlarged) return
    const dx = e.clientX-start.x, dy = e.clientY-start.y
    if (Math.abs(dx) > Math.max(36,Math.abs(dy)*1.4)) advance(-Math.sign(dx)*direction())
    else if (dy > 90 && dy > 2*Math.abs(dx)) dismiss()
    else if (Math.hypot(dx,dy) < 8) stage.toggleAttribute('data-quiet')
  }
  area.ondblclick = () => {
    stage.removeAttribute('data-quiet')
    if (!zoom.disabled) magnify(!enlarged)
  }
  return {
    viewer, open, dismiss,
    get current() { return current },
    select(target) { return photos.includes(target) && show(photos.indexOf(target),true) },
    update(items, looping, mode, restore = true) {
      const changed = preferred !== mode
      preferred = mode
      loop = looping
      photos = items
      if (!current) return
      const index = photos.findIndex(p => p.item === current.item && (showCaptions || p.src === current.src))
      if (index < 0 || el.closest('[hidden],[inert]')) { dismiss(restore); return }
      if (photos[index].src !== current.src) { show(index,true); return }
      current = photos[index]
      if (changed) { layout(preferred); magnify(false) }
      else describe(index)
    },
    dispose() {
      if (disposed) return
      disposed = true
      resize?.disconnect()
      dismiss(false)
      viewer.remove()
      photos = []
    },
  }
}
