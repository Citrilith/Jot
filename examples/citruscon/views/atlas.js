// The floor plan and exhibitor links remain ordinary Jot links without scripts.
const board = document.querySelector('.atlasBoard')
if (board) mountAtlas(board)

function mountAtlas(board) {
  const chart = board.querySelector('.chart')
  const directory = document.querySelector('main > .directory')
  const vendor = document.querySelector('main > .vendor')
  if (!chart || !directory || !vendor) return
  const pins = [...chart.querySelectorAll('a.pin')]
  const rows = [...directory.querySelectorAll('a.listing,a.listed')]
  const byURL = nodes => new Map(nodes.map(node => [node.href, node]))
  const pinsByURL = byURL(pins)
  const rowsByURL = byURL(rows)
  const reduced = matchMedia('(prefers-reduced-motion:reduce)')
  function add(tag, name, parent, label) {
    const el = document.createElement(tag)
    el.className = name
    if (label) el.setAttribute('aria-label', label)
    parent?.append(el)
    return el
  }

  // Resize the actual chart rather than scaling its pixels. Booth links remain
  // focusable, and native scroll handles one-finger panning on a zoomed map.
  const frame = add('div', 'atlasViewport')
  chart.before(frame)
  frame.append(chart)
  const toolbar = add('div', 'atlasControls')
  frame.after(toolbar)
  const scale = add('span', 'expoScale', toolbar)
  function control(label, content, perform) {
    const button = add('button', '', toolbar, label)
    button.type = 'button'
    button.textContent = content
    button.addEventListener('click', perform)
    return button
  }
  let zoom = 1
  const minus = control('Zoom out', '−', () => setScale(zoom / 1.5))
  const plus = control('Zoom in', '+', () => setScale(zoom * 1.5))
  const fit = control('Fit map', 'Fit map', () => setScale(1))
  function center(node) {
    frame.scrollLeft = node.offsetLeft + node.offsetWidth/2 - frame.clientWidth/2
    frame.scrollTop = node.offsetTop + node.offsetHeight/2 - frame.clientHeight/2
  }
  function setScale(next, target) {
    const x = (frame.scrollLeft + frame.clientWidth/2) / chart.offsetWidth
    const y = (frame.scrollTop + frame.clientHeight/2) / chart.offsetHeight
    zoom = Math.min(6, Math.max(1, next))
    if (zoom < 1.01) zoom = 1
    chart.style.width = (zoom*100) + '%'
    frame.classList.toggle('zoomed',zoom > 1)
    minus.disabled = fit.disabled = zoom === 1
    plus.disabled = zoom === 6
    scale.textContent = Math.round(zoom * 100) + '%'
    if (target) return center(target)
    frame.scrollLeft = x * chart.offsetWidth - frame.clientWidth/2
    frame.scrollTop = y * chart.offsetHeight - frame.clientHeight/2
  }
  setScale(1)
  // Preserve page scrolling at the default scale. Only a two-finger gesture
  // inside the chart changes the map scale around the fingers' midpoint.
  let pinch
  function fingers(touches) {
    const [a,b] = touches
    const box = frame.getBoundingClientRect()
    return {x:(a.clientX+b.clientX)/2-box.left,y:(a.clientY+b.clientY)/2-box.top,
      span:Math.max(1,Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY))}
  }
  frame.addEventListener('touchstart',e => {
    if (e.touches.length !== 2) return
    const {x,y,span} = fingers(e.touches)
    pinch = {x:(frame.scrollLeft+x)/zoom,y:(frame.scrollTop+y)/zoom,scale:zoom/span}
  },{passive:true})
  frame.addEventListener('touchmove',e => {
    if (e.touches.length !== 2 || !pinch) return
    if (e.cancelable) e.preventDefault()
    const {x,y,span} = fingers(e.touches)
    setScale(pinch.scale*span)
    frame.scrollLeft = pinch.x*zoom - x
    frame.scrollTop = pinch.y*zoom - y
  },{passive:false})
  let start, dragging = false
  frame.addEventListener('pointerdown', e => {
    dragging = false
    if (zoom > 1 && e.button === 0 && e.pointerType === 'mouse') {
      start = {x:e.clientX,y:e.clientY,left:frame.scrollLeft,top:frame.scrollTop}
      e.preventDefault()
    }
  })
  frame.addEventListener('pointermove', e => {
    if (!start || !e.buttons) return
    const dx = start.x - e.clientX, dy = start.y - e.clientY
    if (Math.hypot(dx, dy) < 5 && !dragging) return
    dragging = true
    frame.setPointerCapture(e.pointerId)
    frame.classList.add('dragging')
    frame.scrollLeft = start.left + dx
    frame.scrollTop = start.top + dy
  })
  function stopDrag() {
    start = null
    frame.classList.remove('dragging')
    setTimeout(() => { dragging = false },0)
  }
  window.addEventListener('pointerup', stopDrag)
  window.addEventListener('pointercancel', stopDrag)
  chart.addEventListener('dragstart', e => e.preventDefault())

  const filters = add('div','expoFilters',directory)
  const query = add('input','expoQuery',filters,'Find a booth or vendor')
  // A keyboard user can skip the map's individual links.
  const skip = add('button','expoSkip')
  skip.type = 'button'
  skip.textContent = 'Skip to exhibitor search'
  skip.addEventListener('click', () => query.focus())
  frame.before(skip)
  query.type = 'search'
  query.placeholder = 'Find a booth or vendor'
  function choices(key, label, name) {
    const options = new Set(rows.map(row => row.dataset[key]).filter(Boolean))
    if (!options.size) return
    const select = add('select',name,filters,label)
    select.add(new Option(label,''))
    for (const item of [...options].sort()) select.add(new Option(item,item))
    return select
  }
  const zone = choices('zone','All zones','expoZone')
  const category = choices('category','All categories','expoCategory')
  const count = add('p','expoCount',directory)
  count.setAttribute('role','status')
  const list = add('div','expoRows',directory)
  list.append(...rows)
  function filter() {
    const words = query.value.toLowerCase().trim().split(/\s+/)
    const matches = rows.filter(row => {
      const text = [row.textContent,row.dataset.category,row.dataset.zone].join(' ').toLowerCase()
      row.hidden = !words.every(word => text.includes(word)) ||
        Boolean(zone?.value && zone.value !== row.dataset.zone) ||
        Boolean(category?.value && category.value !== row.dataset.category)
      return !row.hidden
    })
    for (const pin of pins) {
      const hidden = rowsByURL.get(pin.href)?.hidden
      pin.classList.toggle('shaded', !!hidden)
      pin.classList.toggle('match', !hidden && matches.length !== rows.length)
    }
    count.textContent = matches.length
      ? matches.length + ' of ' + rows.length + ' exhibitors'
      : 'No matches. Try a booth number or a different filter.'
    list.scrollTop = 0
  }
  filters.addEventListener('input',filter)
  filter()

  function show(pin) {
    if (!pin) return
    const shorterSide = Math.min(pin.offsetWidth,pin.offsetHeight) / zoom
    setScale(Math.max(zoom, Math.round(52 / shorterSide*10)/10),pin)
    const box = frame.getBoundingClientRect()
    const panel = vendor.getBoundingClientRect()
    const pad = 14
    const y = Math.min(box.top - pad, pin.getBoundingClientRect().top - 45)
    if (panel.bottom > innerHeight || panel.top < 0 || box.top < 0 || box.bottom > innerHeight) {
      const shift = panel.top > box.bottom
        ? Math.min(pin.getBoundingClientRect().top - 45, Math.max(y,panel.bottom - innerHeight + pad))
        : Math.min(panel.top - pad, box.top - pad)
      window.scrollBy({top:shift,behavior:reduced.matches?'instant':'smooth'})
    }
  }
  vendor.setAttribute('aria-live','polite')
  let pending
  async function choose(e) {
    if (e.defaultPrevented || e.button || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
    if (dragging && e.detail) {
      e.preventDefault()
      return
    }
    const link = e.currentTarget
    if (!window.fetch || !window.AbortSignal?.timeout || !pinsByURL.has(link.href)) return
    e.preventDefault()
    const target = link.href
    const ticket = pending = Symbol()
    vendor.setAttribute('aria-busy','true')
    try {
      const response = await fetch(target,{signal:AbortSignal.timeout(8000)})
      if (!response.ok) throw Error()
      const incoming = new DOMParser().parseFromString(await response.text(),'text/html')
      const content = incoming.querySelector('main > .vendor')
      if (!content) throw Error()
      if (pending !== ticket) return
      vendor.replaceChildren(...content.children)
      for (const node of [...pins,...rows]) {
        const selected = node.href === target
        if (selected) node.setAttribute('aria-current','page')
        else node.removeAttribute('aria-current')
        if (!node.classList.contains('pin')) {
          node.classList.toggle('listed',selected)
          node.classList.toggle('listing',!selected)
        }
      }
      if (rowsByURL.get(target)?.hidden) {
        query.value = ''
        if (zone) zone.value = ''
        if (category) category.value = ''
        filter()
      }
      const selectedRow = rowsByURL.get(target)
      if (selectedRow && list.scrollHeight > list.clientHeight) {
        const item = selectedRow.getBoundingClientRect()
        const area = list.getBoundingClientRect()
        if (item.top < area.top || item.bottom > area.bottom) list.scrollTop += item.top - area.top
      }
      if (target !== location.href) history.pushState(null,'',target)
      if (!reduced.matches && vendor.animate) vendor.animate([{opacity:.45},{opacity:1}],{duration:220})
      show(pinsByURL.get(target))
    } catch {
      if (pending === ticket) location.assign(target)
    } finally {
      if (pending === ticket) vendor.removeAttribute('aria-busy')
    }
  }
  for (const link of [...pins,...rows]) {
    const pair = link.classList.contains('pin') ? rowsByURL.get(link.href) : pinsByURL.get(link.href)
    link.addEventListener('click',choose)
    for (const event of ['focus','blur','pointerenter','pointerleave']) {
      link.addEventListener(event,()=> pair?.classList.toggle('nearby',event === 'focus' || event === 'pointerenter'))
    }
  }
  const initial = chart.querySelector('[aria-current="page"]')
  if (initial) requestAnimationFrame(() => show(initial))
}
