// Presentation belongs to this mounted screen. A menu never outlives its opener.
// DOM nodes and real button/dialog semantics also work inside a shadow root.
export function createSurfaces({ root, screen, instance, metadata, attr, reconcile, changed, dialogHref }) {
  const doc = root.ownerDocument, win = doc.defaultView
  const scope = root.getRootNode()
  const stack = []
  let next = 0
  const id = () => 'jot-' + instance + '-layer-' + ++next
  function piece(tag, name) {
    const el = doc.createElement(tag)
    el.setAttribute('data-piece', name)
    el.setAttribute('part', name)
    if (tag === 'button') {
      el.type = 'button'
      el.setAttribute('data-control','')
    }
    return el
  }

  // Constrain the panel to its preview host when it is one of several devices.
  function bounds() {
    const v = win.visualViewport
    const left = v?.offsetLeft || 0, top = v?.offsetTop || 0
    const right = left + (v?.width || win.innerWidth), bottom = top + (v?.height || win.innerHeight)
    const r = scope.host?.getBoundingClientRect()
    if (r && r.width && r.height) {
      return { left:Math.max(left,r.left), top:Math.max(top,r.top), right:Math.min(right,r.right), bottom:Math.min(bottom,r.bottom) }
    }
    return { left, top, right, bottom }
  }

  // Measure without a pointer first. A short viewport can use all the space
  // for scrolling instead of sacrificing a row to an arrow with no clear target.
  function place(panel, trigger, { preferred='bottom', limit=Infinity }={}) {
    const box = bounds(), a = trigger.getBoundingClientRect()
    if (a.right < box.left || a.left > box.right || a.bottom < box.top || a.top > box.bottom) return false
    const s = panel.style, inset = 8, gap = 12
    panel.removeAttribute('data-pointer')
    const width = Math.max(0,Math.min(limit,box.right-box.left-2*inset))
    const height = Math.max(0,box.bottom-box.top-2*inset)
    s.maxWidth = width+'px'
    s.maxHeight = height+'px'
    const r = panel.getBoundingClientRect()
    const cx = a.left + a.width/2, cy = a.top + a.height/2
    const room = {
      top:a.top-box.top, bottom:box.bottom-a.bottom,
      left:a.left-box.left, right:box.right-a.right,
    }
    const order = preferred === 'top' ? ['top','bottom']
      : preferred === 'left' ? ['left','right','top','bottom']
      : preferred === 'right' ? ['right','left','top','bottom']
      : ['bottom','top']
    const fit = order.find(side => room[side] >= gap+inset+(['top','bottom'].includes(side) ? r.height : r.width))
    const side = fit || (room.top > room.bottom ? 'top' : 'bottom')
    const vertical = side === 'top' || side === 'bottom'
    const x = side === 'left' ? a.left-r.width-gap : side === 'right' ? a.right+gap : cx-r.width/2
    const y = side === 'top' ? a.top-r.height-gap : side === 'bottom' ? a.bottom+gap : cy-r.height/2
    const left = Math.max(box.left+inset,Math.min(box.right-inset-r.width,x))
    const top = Math.max(box.top+inset,Math.min(box.bottom-inset-r.height,y))
    s.left = left+'px'
    s.top = top+'px'
    panel.dataset.placement = side
    const offset = vertical ? cx-left : cy-top, span = vertical ? r.width : r.height
    if (fit && span >= 48 && panel.scrollHeight <= panel.clientHeight+1 && panel.scrollWidth <= panel.clientWidth+1) {
      s.setProperty('--jot-pointer',Math.max(22,Math.min(span-22,offset))+'px')
      panel.dataset.pointer = ''
    }
    return true
  }

  function position(layer) {
    const { trigger, panel, modal } = layer
    if (!layer.open) return
    if (modal) {
      const box = bounds(), s = panel.style
      // showModal owns focus and the top layer. Only a host that explicitly acts
      // as a device viewport limits the presentation to its visible intersection.
      const width = box.right - box.left, height = box.bottom - box.top
      if (scope.host?.hasAttribute('data-jot-viewport') && width >= 220 && height >= 256) {
        panel.dataset.contained = ''
        s.setProperty('--jot-frame', [box.top, win.innerWidth - box.right, win.innerHeight - box.bottom, box.left].map(n=>n+'px').join(' '))
        s.setProperty('--jot-vw', width+'px')
        s.setProperty('--jot-vh', height+'px')
      } else if (panel.hasAttribute('data-contained')) {
        delete panel.dataset.contained
        for (const key of ['--jot-frame','--jot-vw','--jot-vh']) s.removeProperty(key)
      }
      return
    }
    if (!place(panel,trigger)) layer.close(false)
  }

  function reposition() {
    for (const layer of [...stack]) {
      if (!screen.contains(layer.trigger) || layer.trigger.disabled || layer.trigger.closest('[hidden],[inert]')) layer.close(false)
      else position(layer)
    }
  }

  function outside(event) {
    const path = event.composedPath()
    for (const layer of [...stack].reverse()) {
      if (layer.modal || path.includes(layer.panel) || path.includes(layer.trigger)) break
      layer.close(false)
    }
  }

  function keys(event) {
    const top = stack.at(-1)
    if (!top || event.defaultPrevented || event.isComposing) return
    // Escape inside a nested image viewer dismisses the top dialog only.
    if (event.composedPath().some(el => el.dataset?.piece === 'viewer')) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      top.close()
      return
    }
    if (top.modal || !event.composedPath().includes(top.panel)) return
    const actions = [...top.body.querySelectorAll('button:enabled,a[href]')].filter(el => !el.closest('[hidden]'))
    const i = actions.indexOf(scope.activeElement)
    if (i < 0) return
    const last = actions.length - 1
    const move = { ArrowDown:i === last ? 0 : i+1, ArrowUp:i === 0 ? last : i-1, Home:0, End:last }
    if (Object.hasOwn(move,event.key)) {
      event.preventDefault()
      actions[move[event.key]].focus()
    }
  }

  function observe(enabled) {
    const op = enabled ? 'addEventListener' : 'removeEventListener'
    doc[op]('pointerdown',outside,true)
    doc[op]('focusin',outside,true)
    doc[op]('keydown',keys,true)
    win[op]('scroll',reposition,true)
    if (scope !== doc) scope[op]('scroll',reposition,true)
    win.visualViewport?.[op]('resize',reposition)
    win.visualViewport?.[op]('scroll',reposition)
  }

  function popup(container, kind, populate, existing) {
    const modal = kind === 'dialog' || kind === 'drawer'
    const trigger = existing ?? piece('button',kind === 'move' ? 'handle' : 'trigger')
    const panel = piece(modal ? 'dialog' : 'div','panel')
    const title = piece('h3','title')
    const body = piece('div','content')
    const cancel = piece('button','dismiss')
    panel.dataset.layer = kind
    panel.id = id()
    panel.tabIndex = -1
    panel.hidden = true
    if (!modal) {
      panel.setAttribute('role','dialog')
      if (panel.showPopover) panel.setAttribute('popover','manual')
    }
    title.id = id()
    trigger.setAttribute('aria-haspopup','dialog')
    trigger.setAttribute('aria-controls',panel.id)
    trigger.setAttribute('aria-expanded','false')
    panel.append(title,body,cancel)
    // Re-appending a focused fallback link would blur it.
    if (!existing) container.append(trigger)
    container.append(panel)
    const layer = {
      trigger, panel, modal, title, body, cancel, open:false,
      update(label, description, heading, dismiss, disabled, variant, size) {
        if (label !== null && trigger.textContent !== label) trigger.textContent = label
        trigger.disabled = disabled
        attr(trigger,'aria-label',description || null)
        attr(trigger,'data-variant',variant)
        attr(trigger,'data-size',size)
        title.hidden = !heading
        title.textContent = heading || ''
        attr(panel,'aria-labelledby',heading ? title.id : null)
        attr(panel,'aria-label',heading ? null : description || label)
        cancel.textContent = dismiss || (kind === 'dialog' ? 'Cancel' : 'Close')
        cancel.dataset.variant = 'ghost'
        const compact = !dismiss && kind !== 'dialog'
        attr(cancel,'data-compact',compact ? '' : null)
        attr(cancel,'aria-label',compact ? cancel.textContent : null)
        if (layer.open && disabled) layer.close(false)
      },
      show() {
        if (layer.open || trigger.disabled || !screen.contains(trigger)) return
        if (populate && populate(layer) === false) return
        const parent = stack.at(-1)
        if (parent && !parent.panel.contains(trigger)) parent.close(false)
        if (!stack.length) observe(true)
        stack.push(layer)
        layer.open = true
        trigger.setAttribute('aria-expanded','true')
        panel.hidden = false
        if (modal) {
          if (panel.showModal) panel.showModal()
          else panel.setAttribute('open','')
        } else panel.showPopover?.()
        position(layer)
        changed()
        // The safe dismissal, never a destructive choice, gets initial modal focus.
        const first = modal ? cancel : body.querySelector('button:enabled,a[href],input:enabled,[tabindex="0"]')
        ;(first || cancel).focus({preventScroll:true})
      },
      close(restore = true) {
        if (!layer.open) return
        while (stack.at(-1) !== layer) stack.at(-1).close(false)
        stack.pop()
        if (!stack.length) observe(false)
        layer.open = false
        trigger.setAttribute('aria-expanded','false')
        if (modal) {
          if (panel.open && panel.close) panel.close()
          else panel.removeAttribute('open')
        } else if (panel.isConnected && panel.hidePopover) panel.hidePopover()
        panel.hidden = true
        changed()
        if (restore && trigger.isConnected && !trigger.disabled) trigger.focus({preventScroll:true})
      },
    }
    trigger.onclick = event => {
      if (trigger.localName === 'a') {
        if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        event.preventDefault()
      }
      event.stopPropagation()
      if (layer.open) layer.close()
      else layer.show()
    }
    trigger.onkeydown = event => {
      if (trigger.localName === 'a' && (event.key === ' ' || (event.key === 'Enter' && !trigger.hasAttribute('href')))) {
        event.preventDefault()
        if (!event.repeat) trigger.click()
      }
      if (!modal && event.key === 'ArrowDown') { event.preventDefault(); layer.show() }
    }
    cancel.onclick = event => { event.stopPropagation(); layer.close() }
    panel.oncancel = event => { event.preventDefault(); layer.close() }
    if (modal) {
      let backdrop = false
      const outsideRect = event => {
        const r = panel.getBoundingClientRect()
        return event.target === panel && (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom)
      }
      panel.onpointerdown = event => { backdrop = outsideRect(event) }
      panel.onclick = event => { if (backdrop && outsideRect(event)) layer.close() }
    }
    return layer
  }

  function disclosure(el, initial) {
    const native = el.localName === 'details'
    const existing = native && el.firstElementChild
    const trigger = existing || piece(native ? 'summary' : 'button','trigger')
    const body = existing ? el.lastElementChild : piece('div','content')
    if (native) trigger.setAttribute('data-control','')
    body.id = id()
    trigger.setAttribute('aria-controls', body.id)
    if (!existing) el.append(trigger,body)
    const state = { trigger, body, set(open) {
      if (native) el.open = open
      else body.hidden = !open
      trigger.setAttribute('aria-expanded', String(open))
    } }
    if (existing) trigger.setAttribute('aria-expanded', String(el.open))
    else state.set(initial)
    if (native) el.ontoggle = () => {
      if (!screen.contains(el)) return
      trigger.setAttribute('aria-expanded', String(el.open))
      changed()
    }
    trigger.onclick = event => {
      event.stopPropagation()
      if (trigger.disabled) { event.preventDefault(); return }
      if (native) event.preventDefault()
      const opening = native ? !el.open : body.hidden
      const parent = el.parentElement
      if (opening && parent.dataset.jot === 'accordion' && !metadata.get(parent)?.attrs.multiple) {
        for (const other of parent.children) if (other !== el) metadata.get(other)?.disclosure?.set(false)
      }
      state.set(opening)
      changed()
    }
    trigger.onkeydown = e => {
      if (el.parentElement.dataset.jot !== 'accordion') return
      const all = Array.from(el.parentElement.children, item => metadata.get(item)?.disclosure?.trigger).filter(t => t && !t.disabled)
      const i = all.indexOf(trigger)
      const move = { ArrowDown:(i+1)%all.length, ArrowUp:(i+all.length-1)%all.length, Home:0, End:all.length-1 }
      if (Object.hasOwn(move,e.key)) { e.preventDefault(); all[move[e.key]]?.focus() }
    }
    return state
  }

  function render(el, node, attrs, disabled) {
    if (!['popover','dialog','drawer','disclosure'].includes(node.tag)) return false
    const info = metadata.get(el)
    const custom = node.children?.find(n => n.tag === 'slot' && n.variant === 'trigger')
    const content = node.children?.filter(n => n !== custom) ?? []
    const description = node.aria?.label || (custom ? attrs.label : null)
    if (node.tag === 'disclosure') {
      const state = info.disclosure ??= disclosure(el, Boolean(attrs.open))
      const { trigger, body } = state
      trigger.disabled = disabled
      if (trigger.localName === 'summary') {
        attr(trigger,'inert',disabled ? '' : null)
        attr(trigger,'aria-disabled',disabled ? true : null)
      }
      if (custom) reconcile(trigger,[custom],disabled)
      else if (trigger.textContent !== attrs.label) trigger.textContent = attrs.label
      attr(trigger,'aria-label',description)
      attr(trigger,'data-variant',node.variant)
      attr(trigger,'data-size',attrs.size)
      el.removeAttribute('aria-label')
      reconcile(body,content,disabled)
      return true
    }
    const layer = info.layer ??= popup(el,node.tag,undefined,info.trigger)
    if (layer.trigger.localName === 'a') {
      const href = disabled ? null : dialogHref(node)
      attr(layer.trigger,'role','button')
      attr(layer.trigger,'aria-disabled',disabled)
      attr(layer.trigger,'tabindex',disabled ? -1 : 0)
      if (!href || layer.trigger.href !== href) attr(layer.trigger,'href',href)
    }
    el.removeAttribute('aria-label')
    attr(layer.panel,'data-edge',attrs.edge)
    if (node.tag === 'drawer') {
      layer.keepOpen = attrs.keepOpen === true
      attr(layer.panel,'data-presentation',attrs.presentation)
      if (Number.isFinite(attrs.width) && attrs.width > 0) layer.panel.style.setProperty('--jot-panel-width', attrs.width+'px')
      else layer.panel.style.removeProperty('--jot-panel-width')
    }
    if (custom) reconcile(layer.trigger,[custom],disabled)
    layer.update(custom ? null : attrs.label,description,attrs.title,attrs.cancel,disabled,node.variant,attrs.size)
    reconcile(layer.body,content,disabled)
    return true
  }

  return {
    render, popup, piece, reposition, bounds, place,
    owner(el) { return [...stack].reverse().find(layer => layer.panel.contains(el)) },
    dispose() { while (stack.length) stack.at(-1).close(false) },
  }
}
