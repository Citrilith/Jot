// Toast clocks belong to the mounted instance and pause during interaction.
// Neither a timeout nor a pointer can dispatch a callback from an older frame.
export function createNotices({ screen, root, metadata, instance, surfaces, reconcile, apply, revision, attr, partStyle }) {
  const doc = root.ownerDocument, win = doc.defaultView
  const scope = root.getRootNode()
  const toasts = new Set()
  let tooltip, anchor, delay, serial = 0
  const { piece } = surfaces
  const time = () => win.performance.now()
  const top = el => {
    if (!el.showPopover || !el.isConnected) return
    el.setAttribute('popover','manual')
    el.showPopover()
  }
  const hide = el => { if (el.isConnected && el.hidePopover && el.hasAttribute('popover')) el.hidePopover() }

  // A help button is a sibling, never a button nested in the primary
  // action. Both can describe the same hint without inventing a model event.
  function help(wrapper, main) {
    const data = metadata.get(main)
    const more = wrapper.lastElementChild === main ? piece('button','help') : wrapper.lastElementChild
    if (more !== wrapper.lastElementChild) {
      wrapper.append(more)
      more.dataset.variant = 'ghost'
      more.setAttribute('aria-expanded','false')
      more.onclick = e => {
        e.preventDefault()
        e.stopPropagation()
        if (more.disabled || !screen.contains(more)) return
        if (anchor === more && pinned) dismissTip()
        else show(more,0,true)
      }
    }
    metadata.set(more,data)
    more.disabled = data.disabled
    more.hidden = !data.attrs.tooltip
    attr(more,'aria-label','Help for '+(main.getAttribute('aria-label') || main.textContent))
    partStyle(more,data.node.parts?.help)
  }

  let pinned = false, leaveTimer, pointerTarget, snapshot
  function describeTip(el, id, visible) {
    const ids = new Set((el.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean))
    if (visible) ids.add(id)
    else ids.delete(id)
    attr(el,'aria-describedby',[...ids].join(' ') || null)
  }
  function dismissTip() {
    win.clearTimeout(delay)
    win.clearTimeout(leaveTimer)
    if (tooltip) {
      hide(tooltip)
      tooltip.remove()
      if (anchor) describeTip(anchor,tooltip.id,false)
    }
    if (anchor?.dataset.piece === 'help') anchor.setAttribute('aria-expanded','false')
    pinned = false
    tooltip = null
    anchor = null
    snapshot = null
  }

  const tipData = el => metadata.get(el)?.attrs
  const usable = el => Boolean(el && screen.contains(el) && !el.disabled && !el.closest('[hidden],[inert]'))
  function positionTip() {
    const side = tipData(anchor)['tooltip.placement']
    const rtl = win.getComputedStyle(anchor).direction === 'rtl'
    const preferred = side === 'start' ? rtl ? 'right' : 'left'
      : side === 'end' ? rtl ? 'left' : 'right' : side === 'bottom' ? 'bottom' : 'top'
    if (!surfaces.place(tooltip,anchor,{preferred,limit:280})) dismissTip()
  }

  function show(el,wait,pin=false) {
    const attrs = tipData(el)
    if (!attrs?.tooltip || !usable(el)) return
    dismissTip()
    anchor = el
    pinned = pin
    snapshot = attrs
    const open = () => {
      if (anchor !== el) return
      if (!usable(el)) { dismissTip(); return }
      tooltip = piece('span','tooltip')
      metadata.set(tooltip,{auxiliary:true})
      tooltip.setAttribute('role','tooltip')
      tooltip.id = 'jot-tip-'+instance+'-'+ ++serial
      if (attrs['tooltip.title']) {
        const heading = piece('strong','tooltip-title')
        heading.textContent = attrs['tooltip.title']
        tooltip.append(heading,doc.createTextNode(' '))
      }
      tooltip.append(doc.createTextNode(attrs.tooltip))
      partStyle(tooltip,metadata.get(el).node.parts?.tooltip)
      screen.append(tooltip)
      describeTip(el,tooltip.id,true)
      if (el.dataset.piece === 'help') el.setAttribute('aria-expanded','true')
      top(tooltip)
      positionTip()
    }
    if (wait) delay = win.setTimeout(open,wait)
    else open()
  }
  function leave(event) {
    if (!anchor || !anchor.contains(event.target) && !tooltip?.contains(event.target)) return
    const next = event.relatedTarget
    if (next?.nodeType && (anchor.contains(next) || tooltip?.contains(next))) return
    if (event.type === 'focusout') { dismissTip(); return }
    if (pinned || scope.activeElement === anchor) return
    if (!tooltip) { dismissTip(); return }
    // Give a pointer time to cross the gap to the help text.
    win.clearTimeout(leaveTimer)
    leaveTimer = win.setTimeout(dismissTip,180)
  }
  function enter(event) {
    if (event.pointerType === 'touch') return
    if (tooltip?.contains(event.target)) { win.clearTimeout(leaveTimer); return }
    const button = event.target.closest('button')
    const focus = event.type === 'focusin'
    if (!button || !screen.contains(button) || (focus && button === pointerTarget)) return
    if (anchor === button) {
      win.clearTimeout(leaveTimer)
      if (focus && !tooltip) show(button,0)
    } else if (!pinned) {
      show(button,focus ? 0 : tipData(button)?.['tooltip.delay'] ?? 350)
    }
  }
  function pointer(event) {
    const path = event.composedPath()
    pointerTarget = path.includes(screen) ? path.find(n=>n.localName === 'button') : null
    if (anchor && !path.includes(tooltip) && !(anchor.dataset.piece === 'help' && path.includes(anchor))) dismissTip()
  }
  function escape(event) {
    pointerTarget = null
    if (event.key === 'Escape' && anchor) {
      event.preventDefault()
      dismissTip()
    }
  }

  function create(el) {
    const surface = piece('div','notice')
    const body = piece('div','message'), close = piece('button','dismiss')
    close.dataset.variant = 'ghost'
    close.textContent = '×'
    surface.append(body,close)
    surface.hidden = true
    el.append(surface)
    const item = { el, surface, body, close, dismissed:false, visible:false, paused:new Set(), start:0, timer:0, remaining:0 }
    function stop() {
      if (!item.timer) return
      win.clearTimeout(item.timer)
      item.timer = 0
      item.remaining = Math.max(1,item.remaining-(time()-item.start))
    }
    function resume() {
      if (item.timer || item.paused.size || !item.visible || item.dismissed || !item.remaining || doc.hidden) return
      item.start = time()
      item.timer = win.setTimeout(dismiss,item.remaining)
    }
    function dismiss() {
      stop()
      if (item.dismissed || !screen.contains(el) || !item.visible) return
      const info = metadata.get(el)
      const event = info.node.on?.dismiss?.event
      if (event != null && !info.disabled) {
        const out = apply({op:'press',event,revision:revision()})
        if (!out.ok) return
      }
      item.dismissed = true
      refresh()
    }
    item.pause = (key,active) => {
      if (active) { item.paused.add(key); stop() }
      else { item.paused.delete(key); resume() }
    }
    item.visibleWhen = visible => {
      if (visible !== item.visible) {
        item.visible = visible
        if (visible) { surface.hidden = false; top(surface) }
        else { stop(); hide(surface); surface.hidden = true }
      }
      if (visible) resume()
    }
    item.reset = duration => {
      stop()
      item.remaining = duration
      item.dismissed = false
    }
    surface.onpointerenter = () => item.pause('pointer',true)
    surface.onpointerleave = () => item.pause('pointer',false)
    surface.onfocusin = () => item.pause('focus',true)
    surface.onfocusout = event => { if (!surface.contains(event.relatedTarget)) item.pause('focus',false) }
    close.onclick = event => { event.stopPropagation(); dismiss() }
    toasts.add(item)
    return item
  }

  function render(el,node,attrs,disabled) {
    if (node.tag !== 'toast') return false
    const item = metadata.get(el).notice ??= create(el)
    item.close.disabled = disabled
    item.surface.dataset.tone = node.variant || 'info'
    attr(item.close,'aria-label',attrs.dismiss || 'Dismiss notification')
    attr(item.body,'role',node.variant === 'error' ? 'alert' : 'status')
    attr(item.body,'aria-atomic',true)
    reconcile(item.body,node.children ?? [],disabled)
    const text = item.body.textContent
    const duration = attrs.duration ?? (item.body.querySelector('button,a') ? 0 : 5000)
    if (item.text !== text || item.duration !== duration) {
      item.reset(duration)
      item.text = text
      item.duration = duration
    }
    return true
  }

  function refresh() {
    if (anchor) {
      const now = tipData(anchor)
      if (!usable(anchor) || !now?.tooltip || snapshot.tooltip !== now.tooltip ||
          snapshot['tooltip.title'] !== now['tooltip.title'] || tooltip && !tooltip.isConnected) dismissTip()
      else if (tooltip) {
        describeTip(anchor,tooltip.id,true)
        partStyle(tooltip,metadata.get(anchor).node.parts?.tooltip)
        positionTip()
      }
    }
    if (!toasts.size) return
    const box = surfaces.bounds()
    let bottom = box.bottom - 16
    for (const item of [...toasts].reverse()) {
      if (!screen.contains(item.el)) {
        item.visibleWhen(false)
        toasts.delete(item)
        continue
      }
      item.visibleWhen(!item.dismissed && !item.el.closest('[hidden],[inert]') && box.bottom>box.top && box.right>box.left)
      if (!item.visible) continue
      const s = item.surface.style
      s.maxWidth = Math.max(0,box.right-box.left-24)+'px'
      const rect = item.surface.getBoundingClientRect()
      s.left = Math.round((box.left+box.right-rect.width)/2)+'px'
      s.top = Math.round(Math.max(box.top+8,bottom-rect.height))+'px'
      bottom -= rect.height+10
    }
  }

  function visibility() { for (const item of toasts) item.pause('document',doc.hidden) }
  function scroll(e) {
    if (tooltip && e.target?.nodeType && tooltip.contains(e.target)) return
    dismissTip()
    if (scope.host) refresh()
  }
  function listen(on) {
    const op = on ? 'addEventListener' : 'removeEventListener'
    screen[op]('pointerover',enter)
    screen[op]('pointerout',leave)
    screen[op]('focusin',enter)
    screen[op]('focusout',leave)
    doc[op]('pointerdown',pointer,true)
    win[op]('keydown',escape,true)
    win[op]('scroll',scroll,true)
    if (scope !== doc) scope[op]('scroll',scroll,true)
    doc[op]('visibilitychange',visibility)
  }
  listen(true)
  return {
    render, refresh, help,
    dispose() {
      listen(false)
      dismissTip()
      for (const item of toasts) item.visibleWhen(false)
      toasts.clear()
    },
  }
}
