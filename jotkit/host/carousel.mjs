import { createViewer } from './carousel-viewer.mjs'

// Standard Jot carousel variants share a native horizontal scrolling rail.
// Measurements are local CSS pixels so a scaled phone preview stays accurate.
export function createCarousels({root,screen,metadata,attr,surfaces,reconcile}) {
  const doc = root.ownerDocument, win = doc.defaultView
  const media = win.matchMedia?.('(prefers-reduced-motion: reduce)')
  const entries = new Set()
  const { piece } = surfaces
  function build(el) {
    const track = piece('div','rail'), controls = piece('div','controls')
    const back = piece('button','previous'), forward = piece('button','next')
    const dots = piece('div','indicators'), pause = piece('button','playback')
    const label = piece('span','announcement'), counter = piece('span','counter')
    counter.setAttribute('aria-hidden','true')
    attr(label,'aria-live','polite')
    back.setAttribute('aria-label','Previous slide')
    forward.setAttribute('aria-label','Next slide')
    attr(dots,'role','group')
    attr(dots,'aria-label','Choose slide')
    for (const btn of [back,forward,pause]) btn.dataset.size = 'sm'
    controls.append(back,dots,counter,forward,pause)
    el.append(track,controls,label)
    let index = 0, stops = [0], timer, observer, anchor, viewer
    let settings = {}, variant, disabled, playing = false, hover = false, visible = true
    const direction = () => win.getComputedStyle(track).direction === 'rtl' ? -1 : 1
    const buttons = () => [...dots.children]
    const count = () => stops.length
    const fullSlide = () => ['slideshow','gallery','spotlight'].includes(variant)
    const stop = () => { win.clearTimeout(timer); timer = undefined }
    const auto = () => {
      stop()
      if (!playing || hover || !visible || doc.hidden || disabled || !settings.auto || count()<2 ||
          el.closest('[hidden]') || !screen.contains(el)) return
      timer = win.setTimeout(() => {
        if (!settings.loop && index >= count()-1) { playing = false; display(); return }
        step(1)
      }, Math.max(1000, Math.min(2147483647, settings.interval || 5000)))
    }

    function go(to, animate = true) {
      if (disabled || !screen.contains(el)) return
      index = Math.max(0, Math.min(count()-1,to))
      const left = stops[index]*direction()
      if (track.scrollTo) track.scrollTo({left,behavior:animate && !media?.matches ? 'smooth' : 'instant'})
      else track.scrollLeft = left
      display()
      auto()
    }
    function step(delta) {
      let to = index+delta
      if (settings.loop) to = (to+count())%count()
      go(to)
    }
    function slideOffset(item) { return Math.abs(item.offsetLeft - track.children[0].offsetLeft) }
    function display() {
      back.disabled = disabled || count()<2 || (!settings.loop && index===0)
      forward.disabled = disabled || count()<2 || (!settings.loop && index===count()-1)
      pause.disabled = disabled
      pause.hidden = !settings.auto || count()<2
      pause.textContent = playing ? 'Pause' : 'Play'
      attr(pause,'aria-label',playing ? 'Pause slideshow' : 'Play slideshow')
      const gallery = variant === 'gallery', spotlight = variant === 'spotlight'
      const showArrows = settings.controls ?? (gallery || spotlight)
      const showPosition = settings.indicators ?? (gallery || spotlight)
      back.hidden = forward.hidden = !showArrows
      dots.hidden = !showPosition || spotlight || count()<2
      counter.hidden = !showPosition || !spotlight || count()<2
      counter.textContent = (index+1)+' / '+count()
      controls.hidden = count()<2 || !showArrows && dots.hidden && counter.hidden && pause.hidden
      const target = dots.hidden ? 0 : count()
      if (target !== dots.children.length) {
        dots.replaceChildren()
        for (let i=0; i<target; i++) {
          const button = piece('button','dot')
          attr(button,'aria-label','Go to slide '+(i+1))
          button.onclick = e => { e.stopPropagation(); go(i) }
          dots.append(button)
        }
      }
      buttons().forEach((b,i) => {
        b.disabled = disabled
        attr(b,'aria-current',i===index ? 'true' : null)
        if (gallery) {
          // Use only a named hook or an existing image. Never clone the
          // interactive slide into a button, or synthesize another tab stop.
          const item = track.children[i]
          const img = item?.matches('img') ? item : item?.querySelector('img')
          const title = item?.getAttribute('aria-label') || item?.querySelector('h1,h2,h3')?.textContent || img?.alt
          attr(b,'data-thumbnail',item?.dataset.part)
          attr(b,'aria-label','Go to slide '+(i+1)+(title ? ', '+title : ''))
          if (img?.src) {
            if (!b.firstElementChild || b.firstElementChild.src !== img.src) {
              const thumb = doc.createElement('img')
              thumb.alt = ''
              thumb.src = img.src
              b.replaceChildren(thumb)
            }
          } else if (b.textContent !== String(i+1)) b.textContent = String(i+1)
        } else if (b.childNodes.length) {
          b.replaceChildren()
          b.removeAttribute('data-thumbnail')
          attr(b,'aria-label','Go to slide '+(i+1))
        }
        if (i === index && dots.clientWidth && dots.scrollWidth > dots.clientWidth) {
          const a = b.getBoundingClientRect(), box = dots.getBoundingClientRect()
          if (a.left < box.left || a.right > box.right) dots.scrollLeft += (a.left+a.right-box.left-box.right)/2
        }
      })
      for (const item of track.children) {
        const visibleStart = Math.max(slideOffset(item), stops[index])
        const remaining = Math.min(slideOffset(item)+item.offsetWidth, stops[index]+track.clientWidth) - visibleStart
        item.toggleAttribute('data-peek', variant === 'snap' && remaining < Math.min(90,item.offsetWidth/2))
      }
      const current = (index+1)+' of '+count()
      if (label.textContent !== current) label.textContent = current
      attr(label,'aria-live',playing ? 'off' : 'polite')
      if (fullSlide()) {
        for (const [i,item] of [...track.children].entries()) {
          item.inert = i !== index
          attr(item,'aria-hidden',i === index ? null : 'true')
        }
      }
      anchor = track.children[index]
      viewer?.active(anchor)
    }
    let suspended = false
    function measure() {
      if (!screen.contains(el)) return
      // Hidden tabs and embedded galleries can temporarily measure zero.
      // Keep the selected item, then restore its offset on the first real layout.
      if (track.clientWidth === 0) { suspended = true; stop(); return }
      const max = Math.max(0,track.scrollWidth-track.clientWidth)
      const items = [...track.children]
      let next = [0]
      if (variant === 'paged' && track.clientWidth && max) {
        for (let x=track.clientWidth; x < max-1 && next.length<items.length; x+=track.clientWidth) next.push(x)
      } else if (items.length) {
        for (const item of items) {
          const offset = slideOffset(item)
          if (offset > next.at(-1)+1 && offset < max-1) next.push(offset)
        }
      }
      if (max > 1 && items.length>1) next.push(max)
      const previous = index
      if (anchor && fullSlide() && items.includes(anchor)) index = items.indexOf(anchor)
      index = Math.max(0,Math.min(index,next.length-1))
      if (suspended || previous !== index || stops.length !== next.length || next[index] !== stops[index]) track.scrollLeft = next[index]*direction()
      suspended = false
      stops = next
      display()
      auto()
    }
    function listen() {
      if (!settings.auto) return
      if (media?.matches) playing = false
      display()
      auto()
    }
    const resize = win.ResizeObserver && new win.ResizeObserver(measure)
    resize?.observe(track)
    if (win.IntersectionObserver) {
      observer = new win.IntersectionObserver(changes => {
        visible = changes.at(-1).isIntersecting
        auto()
      })
      observer.observe(el)
    }
    const state = {
      el, measure, listen,
      dispose() { stop(); viewer?.dispose(); resize?.disconnect(); observer?.disconnect() },
      update(node,attrs,blocked) {
        const kids = node.children || []
        const slides = kids.filter(n => n.tag !== 'slot')
        if (!!settings.auto !== !!attrs.auto) playing = !!attrs.auto && !media?.matches
        settings = attrs
        disabled = blocked
        variant = node.variant
        attr(el,'role','region')
        attr(el,'aria-roledescription','carousel')
        attr(el,'aria-label',node.aria?.label || 'Slides')
        attr(track,'tabindex',blocked ? -1 : 0)
        attr(track,'aria-label','Slides')
        attr(track,'role','group')
        track.style.gap = el.style.gap
        const width = attrs['item-width']
        if (width && !fullSlide()) track.style.setProperty('--item-width', width+'px')
        else track.style.removeProperty('--item-width')
        for (const [name,button] of [['previous',back],['next',forward]]) {
          const custom = kids.find(n => n.tag === 'slot' && n.variant === name)
          attr(button,'data-arrow',custom ? null : name)
          if (custom) reconcile(button,[custom],disabled)
          // Text (even at 0px) creates a second grid row next to the icon.
          else if (button.hasChildNodes()) button.replaceChildren()
        }
        reconcile(track,slides,disabled)
        const enabled = attrs.fullscreen ?? !!attrs.viewer
        const layout = attrs.viewer ?? (variant === 'snap' ? 'lightbox'
          : variant === 'gallery' ? 'filmstrip' : variant === 'spotlight' ? 'details' : 'full')
        if (enabled && !viewer) {
          viewer = createViewer({
            el,track,piece,direction,
            pause() { playing = false; stop(); display() },
            select(item) {
              const offset = slideOffset(item)
              const nearest = stops.reduce((best,x,i) => Math.abs(x-offset)<Math.abs(stops[best]-offset) ? i : best,0)
              go(nearest,false)
            },
          })
        }
        viewer?.update(enabled,disabled,!!attrs.loop,layout)
        for (const item of track.children) {
          if (!fullSlide() && item.inert) {
            item.inert = false
            attr(item,'aria-hidden',metadata.get(item)?.node?.aria?.hidden)
          }
        }
      },
    }
    track.onscroll = () => {
      if (suspended || track.clientWidth === 0) return
      const x = Math.abs(track.scrollLeft)
      let i=0
      while (i < count()-1 && x > (stops[i]+stops[i+1])/2) i++
      if (i!==index) { index = i; display() }
    }
    track.onkeydown = e => {
      if (e.target!==track || disabled) return
      const dir = direction()
      switch (e.key) {
        case 'ArrowRight':step(dir);break
        case 'ArrowLeft':step(-dir);break
        case 'Home':go(0);break
        case 'End':go(count()-1);break
        default:return
      }
      e.preventDefault()
    }
    back.onclick = e => { e.stopPropagation(); step(-1) }
    forward.onclick = e => { e.stopPropagation(); step(1) }
    pause.onclick = e => {
      e.stopPropagation()
      playing = !playing
      if (playing && !settings.loop && index === count()-1) go(0)
      display()
      auto()
    }
    el.onpointerenter = e => { if (e.pointerType === 'mouse') { hover = true; auto() } }
    el.onpointerleave = () => { hover = false; auto() }
    el.addEventListener('focusin',e => {
      if (e.target === pause || !playing) return
      playing = false
      display()
      auto()
    })
    entries.add(state)
    return state
  }
  function changed() { for (const state of entries) state.listen() }
  media?.addEventListener?.('change',changed)
  doc.addEventListener('visibilitychange',changed)
  return {
    render(el,node,attrs,disabled) {
      if (node.tag !== 'carousel') return false
      const state = metadata.get(el).carousel ??= build(el)
      state.update(node,attrs,disabled)
      return true
    },
    refresh() {
      for (const state of entries) {
        if (screen.contains(state.el)) state.measure()
        else { state.dispose(); entries.delete(state) }
      }
    },
    dispose() {
      media?.removeEventListener?.('change',changed)
      doc.removeEventListener('visibilitychange',changed)
      for (const state of entries) state.dispose()
      entries.clear()
    },
  }
}
