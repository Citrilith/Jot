// Enhance ordinary Jot links and forms. All decisions and state stay on the server.
const reduce = matchMedia('(prefers-reduced-motion: reduce)')
const main = document.querySelector('main')
const fine = matchMedia('(hover:hover) and (pointer:fine)')
let pending = false
let pointerFrame = 0
let active

function reset() {
  cancelAnimationFrame(pointerFrame)
  if (active) for (const p of ['--rx','--ry','--mx','--my']) active.style.removeProperty(p)
  active = null
}
document.addEventListener('pointermove', e => {
  if (!fine.matches || reduce.matches || e.pointerType === 'touch') return
  const target = e.target.closest('.session,.pass,article.room')
  if (target !== active) reset()
  if (!target) return
  active = target
  cancelAnimationFrame(pointerFrame)
  pointerFrame = requestAnimationFrame(() => {
    const box = target.getBoundingClientRect()
    const x = (e.clientX - box.left)/box.width
    const y = (e.clientY - box.top)/box.height
    target.style.setProperty('--rx', (0.5-y)*5 + 'deg')
    target.style.setProperty('--ry', (x-.5)*5 + 'deg')
    target.style.setProperty('--mx', x*100 + '%')
    target.style.setProperty('--my', y*100 + '%')
  })
})
document.addEventListener('pointerleave',reset)
reduce.addEventListener('change',reset)

function burst(target) {
  if (!target || reduce.matches || !target.animate) return
  const box = target.getBoundingClientRect()
  for (let i=0; i<14; i++) {
    const spark = document.createElement('i')
    spark.className = 'spark'
    const angle = 2*Math.PI*i/14
    const d = 42 + i%4*9
    spark.style.left = (box.left + box.width/2) + 'px'
    spark.style.top = (box.top + box.height/2) + 'px'
    spark.style.background = ['#d8f462','#ff7847','#84e4ff','#80f4cf'][i%4]
    spark.setAttribute('aria-hidden','true')
    document.body.append(spark)
    const animation = spark.animate([
      {transform:'translate(0,0) scale(.4)', opacity:0},
      {opacity:1,offset:.18},
      {transform:'translate('+ Math.cos(angle)*d +'px,'+(Math.sin(angle)*d+10)+'px) rotate('+i*71+'deg)', opacity:0}
    ], {duration:460+i*12, easing:'cubic-bezier(.21,.48,.38,1)'})
    animation.onfinish = animation.oncancel = () => spark.remove()
  }
}
function announce(node) {
  if (!node) return
  node.classList.add('toast')
  main.prepend(node)
  setTimeout(() => node.remove(), 3500)
}
const notice = main.querySelector(':scope > .notice')
if (notice && main.querySelector('.pass')) burst(main.querySelector('.code'))
announce(notice)

async function update(url, form, focus) {
  if (pending) return
  const button = form?.querySelector('button')
  const saving = button?.classList.contains('save')
  const before = button?.getBoundingClientRect()
  const item = form?.querySelector('[name=id]')?.value
  const tools = main.querySelector('.tools')
  const previous = main.querySelector('.hero')
  const oldPlan = main.querySelector('.timeline')
  const scope = form ?? tools
  pending = true
  scope?.setAttribute('aria-busy','true')
  try {
    const options = form ? {method:'POST', body:new URLSearchParams(new FormData(form))} : {}
    const response = await fetch(url, {...options, signal:AbortSignal.timeout(8000)})
    if (!response.ok) throw Error('Refresh to check your profile and schedule.')
    const page = new DOMParser().parseFromString(await response.text(), 'text/html')
    const incoming = page.querySelector('main')
    if (!incoming || page.querySelector('.profile button')?.textContent !== document.querySelector('.profile button')?.textContent) {
      location.reload()
      return
    }
    const filter = !form || form.classList.contains('search')
    if (previous && incoming.querySelector('.hero')) {
      // Keep the cabinet, score, focus and animation clock through schedule changes.
      incoming.querySelector('.hero').remove()
      if (!filter) incoming.querySelector('.tools')?.remove()
    }
    const targetURL = new URL(response.url)
    if (targetURL.origin !== location.origin) throw Error('Unexpected destination')
    const message = incoming.querySelector(':scope > .notice')
    message?.remove()
    for (const child of [...main.children]) {
      if (child !== previous && !(child === tools && !filter)) child.remove()
    }
    main.append(...incoming.children)
    if (targetURL.href !== location.href) history.pushState(null,'',targetURL)
    if (filter) {
      main.querySelector(focus)?.focus({preventScroll:true})
      if (!reduce.matches && main.querySelector('.timeline')?.animate) {
        main.querySelector('.timeline').animate([{opacity:.35},{opacity:1}], {duration:230})
      }
    } else {
      const next = [...main.querySelectorAll('form')].find(f => f.querySelector('[name=id]')?.value === item)?.querySelector('button')
      const fallback = main.querySelector('.timeline button,.empty a,.back')
      ;(next || fallback)?.focus({preventScroll:!!next})
      if (next && oldPlan && before) window.scrollBy(0,next.getBoundingClientRect().top-before.top)
      if (message && saving) burst(next)
    }
    announce(message)
  } catch {
    main.querySelector('.toast')?.remove()
    const node = document.createElement('p')
    node.className = 'warning'
    node.setAttribute('role','alert')
    node.textContent = form && !form.matches('.search') ? 'Couldn’t confirm that change. Check your plan or retry.' : 'Couldn’t refresh the schedule. Try again.'
    announce(node)
  } finally {
    scope?.removeAttribute('aria-busy')
    pending = false
  }
}

// A venue is one destination. Keep the map, controls and scroll position
// mounted as the guest explores. Only the newest response can change rooms.
let roomRequest = 0
async function selectRoom(link) {
  const attempt = ++roomRequest
  const target = link.href
  const regions = ['.schedule','.floorplan','.rooms']
  const controls = regions.map(name => main.querySelector(':scope > '+name))
  const focus = link.closest('.schedule') ? '.schedule' : '.zones'
  const details = controls[2]
  details?.setAttribute('aria-busy','true')
  try {
    const res = await fetch(target,{signal:AbortSignal.timeout(8000)})
    if (!res.ok || res.url !== target) throw Error()
    const doc = new DOMParser().parseFromString(await res.text(),'text/html')
    const next = regions.map(name => doc.querySelector('main > '+name))
    if (!controls.every(Boolean) || !next.every(Boolean)) throw Error()
    if (attempt !== roomRequest) return
    const refocus = document.activeElement === link
    reset()
    details.setAttribute('aria-live','polite')
    controls.forEach((node,i) => node.replaceChildren(...next[i].children))
    history.replaceState(history.state,'',target)
    const from = document.querySelector('.profile [name=from]')
    if (from) from.value = location.pathname+location.search
    if (refocus) main.querySelector(focus+' a[aria-current=page]')?.focus({preventScroll:true})
  } catch {
    if (attempt === roomRequest) location.assign(target)
  } finally {
    if (attempt === roomRequest) details?.removeAttribute('aria-busy')
  }
}

if (window.fetch && window.AbortSignal?.timeout) {
  document.addEventListener('click', e => {
    const link = e.target.closest('.deck a,.categories a,.schedule a,.zones a')
    if (!link || e.defaultPrevented || e.button || e.altKey || e.shiftKey || e.metaKey || e.ctrlKey) return
    e.preventDefault()
    if (link.closest('.schedule,.zones')) return selectRoom(link)
    update(link.href, null, link.closest('.deck') ? '.deck .active' : '.categories .active')
  })
  document.addEventListener('submit', e => {
    const form = e.target
    if (!form.matches('.search') && !form.querySelector('button.save,button.saved')) return
    e.preventDefault()
    update(form.action, form, '.search input[type=text]')
  })
  window.addEventListener('popstate', () => location.reload())
  window.addEventListener('pageshow', e => { if (e.persisted) location.reload() })
}
