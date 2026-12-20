// Pointer capture stays within one mounted document. No clipboard, HTML drag data
// or cross-window transfer. A click on the grip uses the same typed drop route.
export function createDrag({ screen, root, metadata, attr, surfaces, apply, revision, reconcile }) {
  const doc = root.ownerDocument, win = doc.defaultView
  const scope = root.getRootNode()
  const info = el => metadata.get(el)
  let gesture, scrollFrame, suppressed, suppressTimer, status
  const label = el => info(el).node.aria.label
  const source = el => info(el)?.node.drag
  const target = el => info(el)?.node.drop
  const usable = el => el && info(el) && !info(el).disabled && screen.contains(el) && !el.closest('[hidden],[inert]')
  const list = selector => [...screen.querySelectorAll(selector)].filter(usable)

  function matches(el) {
    if (!usable(el) || !source(el)) return []
    return list('[data-drop]').filter(t => !t.contains(el) && !el.contains(t) && target(t).kind === source(el).kind)
  }

  function announce(text) {
    if (!status) {
      status = surfaces.piece('div','announcement')
      status.setAttribute('role','status')
      root.append(status)
    }
    status.textContent = text
  }

  function drop(el, zone, rev, focus) {
    if (rev !== revision() || !matches(el).includes(zone)) return
    const item = source(el), dest = target(zone)
    const name = label(el), key = info(el).attrs.key, destination = label(zone)
    const out = apply({ op:'drop', revision:rev, source:item.id, target:dest.id })
    if (!out.ok) return
    announce('Moved ' + name + ' to ' + destination + '.')
    const moved = list('[data-drag]').find(n => source(n)?.kind === item.kind &&
      (key != null ? info(n).attrs.key === key : label(n) === name) && zone.contains(n))
    if (moved && win.matchMedia?.('(prefers-reduced-motion: no-preference)').matches) {
      moved.animate?.([{ opacity:.65, translate:'0 -5px' }, { opacity:1, translate:'0 0' }], { duration:180, easing:'ease-out' })
    }
    if (focus) {
      const handle = info(moved || el)?.move?.trigger
      if (handle?.isConnected) handle.focus()
      else if (zone.isConnected) { zone.tabIndex = -1; zone.focus() }
    }
  }

  function menu(el, layer) {
    const targets = matches(el), rev = revision()
    const extra = info(el).node.children?.find(n => n.tag === 'slot' && n.variant === 'actions')
    if (!targets.length && !extra) { announce('No available destinations.'); return false }
    layer.body.replaceChildren()
    for (const zone of targets) {
      const button = surfaces.piece('button','destination')
      button.dataset.variant = 'ghost'
      button.textContent = label(zone)
      button.onclick = event => {
        event.stopPropagation()
        layer.close()
        drop(el,zone,rev,true)
      }
      layer.body.append(button)
    }
    if (extra) {
      const slot = surfaces.piece('div','actions')
      layer.body.append(slot)
      reconcile(slot,[extra],false)
    }
  }

  function render(el, node, disabled) {
    const data = info(el)
    attr(el,'data-drop',node.drop && !disabled ? '' : null)
    attr(el,'data-drag',node.drag && !disabled ? '' : null)
    const summary = node.drag && node.tag === 'flex' && data.attrs.dir !== 'row' && data.attrs.gap == null
      ? (node.children ?? []).filter(n => n.tag !== 'slot') : []
    attr(el,'data-drag-card',summary.length === 2 && summary.every(n => n.tag === 'text' && !n.on?.press) ? '' : null)
    if (!node.drag) {
      if (data.move) {
        data.move.close(false)
        data.move.trigger.parentNode.remove()
        delete data.move
      }
      return
    }
    if (!data.move) {
      const holder = surfaces.piece('span','move')
      metadata.set(holder,{ auxiliary:true })
      el.append(holder)
      data.move = surfaces.popup(holder,'move', layer => menu(el,layer))
      // Six complete circles, independent of the button's padding and radius.
      const svg = 'http://www.w3.org/2000/svg'
      const grip = doc.createElementNS(svg,'svg')
      grip.setAttribute('viewBox','0 0 14 20')
      grip.setAttribute('width','14')
      grip.setAttribute('height','20')
      grip.setAttribute('aria-hidden','true')
      grip.setAttribute('focusable','false')
      grip.setAttribute('fill','currentColor')
      for (const y of [4,10,16]) for (const x of [4,10]) {
        const dot = doc.createElementNS(svg,'circle')
        dot.setAttribute('cx',String(x))
        dot.setAttribute('cy',String(y))
        dot.setAttribute('r','1.55')
        grip.append(dot)
      }
      // A smaller painted grip sits inside a stable, full-size target.
      const face = doc.createElement('span')
      face.setAttribute('data-grip','')
      face.append(grip)
      data.move.face = face
      data.move.trigger.append(face)
    }
    const move = data.move
    move.update('', 'Move ' + label(el), 'Move “' + label(el) + '”', null, disabled, 'ghost', 'sm')
    move.trigger.title = 'Drag the card or choose a destination'
    if (move.revision !== revision()) move.close(false)
    move.revision = revision()
  }

  function zoneAt(g) {
    const hit = (scope.elementFromPoint ? scope : doc).elementFromPoint(g.x,g.y)
    return g.targets.findLast(zone => zone.contains(hit))
  }

  function autoScroll(g) {
    const element = (scope.elementFromPoint ? scope : doc).elementFromPoint(g.x,g.y)
    for (let el = element; el; el = el.parentElement ?? el.getRootNode().host) {
      const main = el === doc.scrollingElement
      if (el.scrollHeight <= el.clientHeight || !main && !/(auto|scroll)/.test(win.getComputedStyle(el).overflowY)) continue
      const { top,bottom } = main ? { top:0, bottom:win.innerHeight } : el.getBoundingClientRect()
      const edge = Math.min(54,(bottom-top)/4)
      const speed = (Math.max(0,g.y-bottom+edge) - Math.max(0,top+edge-g.y)) * 0.28
      if (!speed) return false
      const old = el.scrollTop
      el.scrollTop += Math.sign(speed) * Math.ceil(Math.abs(speed))
      if (el.scrollTop !== old) return true
    }
    return false
  }

  function highlight(g) {
    const next = zoneAt(g)
    if (next !== g.zone) {
      g.zone?.removeAttribute('data-over')
      next?.setAttribute('data-over','')
      g.zone = next
    }
  }

  function tick() {
    const g = gesture
    scrollFrame = undefined
    if (!g?.ghost) return
    if (autoScroll(g)) { highlight(g); scrollFrame = win.requestAnimationFrame(tick) }
  }

  // A horizontal swipe moves a card between lanes. A quick vertical
  // motion still scrolls. Holding the card lets it move in any direction.
  function touchMove(event) {
    const g = gesture
    if (!g || !g.onCard || event.touches.length !== 1 || !event.cancelable) return
    const finger = event.touches[0]
    const dx = Math.abs(finger.clientX-g.fromX), dy = Math.abs(finger.clientY-g.fromY)
    if (g.ghost || g.hold || (dx >= 6 && dx > dy)) event.preventDefault()
  }

  function contextMenu(event) {
    if (gesture?.onCard && gesture.el.contains(event.target)) event.preventDefault()
  }

  function move(event) {
    const g = gesture
    if (!g || event.pointerId !== g.id) return
    if (!usable(g.el) || g.rev !== revision()) { finish(); return }
    const x = g.x = event.clientX, y = g.y = event.clientY
    if (!g.ghost) {
      if (!g.hold && Math.hypot(x-g.fromX, y-g.fromY) < 6) return
      if (g.onCard && !g.hold && Math.abs(y-g.fromY) >= Math.abs(x-g.fromX)) { finish(); return }
      win.clearTimeout(g.timer)
      info(g.el).move.close(false)
      g.el.setPointerCapture?.(g.id)
      g.el.setAttribute('data-lifted','')
      for (const t of g.targets) t.setAttribute('data-can-drop','')
      g.ghost = surfaces.piece('div','preview')
      metadata.set(g.ghost, { auxiliary:true })
      g.ghost.setAttribute('aria-hidden','true')
      g.ghost.textContent = label(g.el)
      const box = surfaces.bounds()
      g.ghost.style.maxWidth = Math.max(0, Math.min(260,box.right-box.left-20))+'px'
      if (g.ghost.showPopover) g.ghost.setAttribute('popover','manual')
      screen.append(g.ghost)
      g.ghost.showPopover?.()
      announce('Moving ' + label(g.el) + '. Release over a highlighted destination or press Escape.')
    }
    event.preventDefault()
    const r = g.ghost.getBoundingClientRect()
    const frame = surfaces.bounds()
    const top = y - r.height - 14 < frame.top ? y + 14 : y - r.height - 14
    g.ghost.style.left = Math.max(frame.left+10, Math.min(frame.right-r.width-10, x-r.width/2)) + 'px'
    g.ghost.style.top = Math.max(frame.top+8, Math.min(frame.bottom-r.height-8, top)) + 'px'
    highlight(g)
    if (!scrollFrame && win.requestAnimationFrame) scrollFrame = win.requestAnimationFrame(tick)
  }

  function finish(event) {
    const g = gesture
    if (!g || event?.pointerId != null && event.pointerId !== g.id) return
    if (event?.type === 'lostpointercapture' && event.target !== g.el) return
    gesture = null
    win.clearTimeout(g.timer)
    listeners(false)
    if (scrollFrame) win.cancelAnimationFrame(scrollFrame)
    scrollFrame = undefined
    if (!g.ghost) return
    g.el.removeAttribute('data-lifted')
    for (const el of g.targets) {
      el.removeAttribute('data-can-drop')
      el.removeAttribute('data-over')
    }
    g.ghost.remove()
    if (g.el.hasPointerCapture?.(g.id)) g.el.releasePointerCapture(g.id)
    // A pointerup following a drag may synthesize a click, even on a nested button.
    suppressed = g.id
    win.clearTimeout(suppressTimer)
    suppressTimer = win.setTimeout(() => { suppressed = null }, 400)
    if (event?.type === 'pointerup') {
      g.x = event.clientX
      g.y = event.clientY
      const zone = zoneAt(g)
      if (zone) { drop(g.el,zone,g.rev,false); return }
    }
    announce('Move cancelled.')
  }
  function escape(e) {
    if (e.key === 'Escape' && gesture) {
      e.preventDefault()
      e.stopPropagation()
      finish()
    }
  }
  function listeners(on) {
    const op = on ? 'addEventListener' : 'removeEventListener'
    win[op]('pointermove',move,true)
    win[op]('pointerup',finish,true)
    win[op]('pointercancel',finish,true)
    win[op]('keydown',escape,true)
    win[op]('blur',finish)
    screen[op]('lostpointercapture',finish,true)
    screen[op]('touchmove',touchMove,{capture:true,passive:false})
    screen[op]('contextmenu',contextMenu,true)
  }
  function start(event) {
    if (gesture || event.button !== 0 || !event.isPrimary) return
    suppressed = null
    const el = event.target.closest('[data-drag]')
    if (!el || !usable(el) || event.target.closest('input,textarea,select,a,[data-layer],[contenteditable]')) return
    const grip = event.target.closest('[data-piece=handle]')
    const onCard = event.pointerType === 'touch' && !grip
    const targets = matches(el)
    if (!targets.length) return
    const g = gesture = { id:event.pointerId, fromX:event.clientX, fromY:event.clientY, el, rev:revision(), targets, onCard }
    if (onCard) {
      g.timer = win.setTimeout(() => {
        if (gesture !== g) return
        g.hold = true
        move({ pointerId:g.id, clientX:g.fromX, clientY:g.fromY, preventDefault() {} })
      },300)
    }
    listeners(true)
  }
  function click(event) {
    if (suppressed == null || event.detail === 0) return
    suppressed = null
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  screen.addEventListener('pointerdown',start,true)
  screen.addEventListener('click',click,true)
  return {
    render,
    refresh() {
      if (gesture && (gesture.rev !== revision() || !usable(gesture.el))) finish()
    },
    dispose() {
      finish()
      win.clearTimeout(suppressTimer)
      status?.remove()
      screen.removeEventListener('pointerdown',start,true)
      screen.removeEventListener('click',click,true)
    },
  }
}
