// The floor plan and exhibitor links remain ordinary Jot links without scripts.
const board = document.querySelector('.atlasBoard')
let pending
if (board) mountAtlas(board)

function visit(target, replace) {
  if (target !== location.href) {
    if (replace) history.replaceState(history.state, '', target)
    else history.pushState(null, '', target)
  }
  const from = document.querySelector('.profile [name=from]')
  if (from) from.value = location.pathname + location.search
}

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
  // The densest aisles need a larger range on narrow phones. Keep the
  // drawing vector-based so the original booth labels stay sharp at 12×.
  const maxZoom = 12
  let zoom = 1
  control('Search directory', '', () => query.focus()).className = 'findVendor'
  const minus = control('Zoom out', '−', () => setScale(zoom / 1.5))
  const plus = control('Zoom in', '+', () => {
    // Near an edge the viewport may be too wide to center a selected booth.
    // Follow it as magnification increases, unless the visitor panned away.
    const point = chart.querySelector('.pin[aria-current=page]')
    const pin = point?.getBoundingClientRect()
    const view = frame.getBoundingClientRect()
    const visible = pin && Math.abs(pin.x + pin.width/2 - view.x - view.width/2) <= view.width/2 &&
      Math.abs(pin.y + pin.height/2 - view.y - view.height/2) <= view.height/2
    setScale(zoom * 1.5, visible ? point : null)
  })
  const fit = control('Fit map', 'Fit map', () => setScale(1))
  function center(node) {
    frame.scrollLeft = node.offsetLeft + node.offsetWidth/2 - frame.clientWidth/2
    frame.scrollTop = node.offsetTop + node.offsetHeight/2 - frame.clientHeight/2
  }
  function setScale(next, target) {
    const x = (frame.scrollLeft + frame.clientWidth/2) / chart.offsetWidth
    const y = (frame.scrollTop + frame.clientHeight/2) / chart.offsetHeight
    zoom = Math.min(maxZoom, Math.max(1, next))
    if (zoom < 1.01) zoom = 1
    chart.style.width = (zoom*100) + '%'
    frame.classList.toggle('zoomed',zoom > 1)
    // Once labels are readable, use just the selection ring. A protruding pin
    // would hide the booth number in the neighboring row.
    frame.classList.toggle('reading',zoom >= 4)
    minus.disabled = fit.disabled = zoom === 1
    plus.disabled = zoom === maxZoom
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
  frame.addEventListener('pointerup', stopDrag)
  frame.addEventListener('pointercancel', stopDrag)
  frame.addEventListener('lostpointercapture', stopDrag)
  chart.addEventListener('dragstart', e => e.preventDefault())

  const filters = add('div','expoFilters',directory)
  const query = add('input','expoQuery',filters,'Find a booth or vendor')
  // A keyboard user can skip the map's individual links.
  const skip = board.querySelector('.expoSkip')
  skip.textContent = 'Skip to exhibitor search'
  skip.addEventListener('click', e => {
    e.preventDefault()
    query.focus()
  })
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
  const zone = choices('zone','All districts','expoZone')
  const category = choices('category','All categories','expoCategory')
  const count = add('p','expoCount',directory)
  count.setAttribute('role','status')
  const list = add('div','expoRows',directory,'Exhibitors')
  list.setAttribute('role','region')
  list.append(...rows)
  // An exact booth number takes priority over partial matches such as 1101
  // for 101. Cache searchable text once per floor for large directories.
  const byCode = new Map(rows.map(row => [new URL(row.href).searchParams.get('booth').toLowerCase(),row]))
  const index = rows.map(row => [row.textContent,row.dataset.category,row.dataset.zone].join(' ').toLowerCase())
  function filter() {
    const term = query.value.toLowerCase().trim()
    const exact = byCode.get(term)
    const words = term.split(/\s+/)
    const matches = rows.filter((row,i) => {
      row.hidden = (exact ? exact !== row : !words.every(word => index[i].includes(word))) ||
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

  function revealRow(target) {
    const row = rowsByURL.get(target)
    if (!row || list.scrollHeight <= list.clientHeight) return
    const area = list.getBoundingClientRect()
    const item = row.getBoundingClientRect()
    if (item.top < area.top || item.bottom > area.bottom) list.scrollTop += item.top - area.top
  }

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
  // A floor change supersedes a pending vendor read and vice versa. The
  // board keeps its position, but the new coordinate space starts fitted.
  const halls = document.querySelector('main > .halls')
  async function switchHall(e) {
    if (e.defaultPrevented || e.button || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey ||
        !window.fetch || !window.AbortSignal?.timeout) return
    e.preventDefault()
    const link = e.currentTarget
    const target = link.href
    const ticket = pending = Symbol()
    const regions = ['.intro','.halls','.atlasBoard','.vendor','.directory']
    const current = regions.map(key => document.querySelector('main > ' + key))
    vendor.setAttribute('aria-busy','true')
    try {
      const response = await fetch(target,{signal:AbortSignal.timeout(8000)})
      if (!response.ok || response.url !== target) throw Error()
      const incoming = new DOMParser().parseFromString(await response.text(),'text/html')
      const next = regions.map(key => incoming.querySelector('main > ' + key))
      if (!current.every(Boolean) || !next.every(Boolean)) throw Error()
      if (pending !== ticket) return
      const refocus = document.activeElement === link
      current.forEach((el,i) => el.replaceChildren(...next[i].children))
      mountAtlas(board)
      visit(target, true)
      if (refocus) halls.querySelector('[aria-current=page]')?.focus({preventScroll:true})
      if (!reduced.matches && board.animate) board.animate([{opacity:.45},{opacity:1}],{duration:200})
    } catch {
      if (pending === ticket) location.assign(target)
    } finally {
      if (pending === ticket) vendor.removeAttribute('aria-busy')
    }
  }
  for (const link of halls?.querySelectorAll('a') || []) link.addEventListener('click',switchHall)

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
      revealRow(target)
      visit(target, false)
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
  if (initial) requestAnimationFrame(() => {
    if (initial.isConnected) {
      revealRow(initial.href)
      show(initial)
    }
  })
}
