// Local camera/gesture state. The owner decides which semantic changes to
// publish. Do not route pointer samples through model dispatch.
const attached = new WeakSet()
const controls = 'a,button,input,textarea,select,[contenteditable],[role=button],[role=slider]'
const point = event => ({x:event.clientX,y:event.clientY})
const middle = (a,b) => ({x:(a.x+b.x)/2,y:(a.y+b.y)/2})
const distance = (a,b) => Math.hypot(a.x-b.x,a.y-b.y)
const angle = (a,b) => Math.atan2(b.y-a.y,b.x-a.x)

export function bindInteractions(element, options = {}) {
  const {
    axis = 'horizontal', transform = false, keyboardStep = 16, resumeDelay = 2500,
    onTransform, onSwipe, onReset, onPlaying, onRunning, onHover, onDrag,
    onFullscreen, onFullscreenError, dragFrom, signal,
  } = options
  if (!element?.ownerDocument || attached.has(element) || signal?.aborted) throw new TypeError('Expected a live, available surface.')
  if (!['horizontal','vertical','both'].includes(axis) || !Number.isFinite(resumeDelay) || resumeDelay < 0 ||
    !Number.isFinite(keyboardStep) || keyboardStep <= 0) throw new TypeError('Invalid interaction options.')
  const doc = element.ownerDocument, win = doc.defaultView, scope = element.getRootNode()
  const region = options.fullscreen === true ? element : options.fullscreen
  if (region && (!region.contains?.(element) || region.ownerDocument !== doc)) throw new TypeError('Fullscreen needs a containing element.')
  const motion = win.matchMedia?.('(prefers-reduced-motion: reduce)')
  const active = new Map()
  const listeners = new win.AbortController()
  let contact
  const events = {signal:listeners.signal}
  const horizontal = axis !== 'vertical', vertical = axis !== 'horizontal'
  const gestures = !!(onTransform || onSwipe)
  const touch = [!vertical && 'pan-y',!horizontal && 'pan-x',!transform && 'pinch-zoom'].filter(Boolean).join(' ') || 'none'
  const priorTouch = element.style.touchAction
  const focusable = !element.hasAttribute('tabindex') && element.tabIndex < 0
  const addLabel = options.label && !element.hasAttribute('aria-label') && !element.hasAttribute('aria-labelledby')
  const addRole = addLabel && !element.hasAttribute('role')
  let disposed = false, suppressed = false, resumed, clearSuppression, pendingFullscreen = false
  let dragging = false, multiple = false, running = false, start
  let playing = !!options.playing && !motion?.matches
  let hover = !!win.matchMedia?.('(hover: hover)').matches && element.matches(':hover')
  const fullscreen = () => !!region && scope.fullscreenElement === region
  const available = () => !disposed && element.isConnected && !element.closest('[inert],[hidden],[aria-disabled=true]')
  function motionState() {
    const value = playing && !disposed && !active.size && !hover && resumed == null && doc.visibilityState !== 'hidden'
    if (running !== value) { running = value; onRunning?.(value) }
  }
  function pauseUntilIdle(wait = true) {
    win.clearTimeout(resumed)
    resumed = undefined
    if (playing && wait && resumeDelay && !active.size && !hover && !disposed) {
      resumed = win.setTimeout(()=>{ resumed = undefined; motionState() },resumeDelay)
    }
    motionState()
  }
  function setPlaying(value) {
    if (disposed) return
    if (playing !== !!value) { playing = !!value; onPlaying?.(playing) }
    pauseUntilIdle(false)
  }
  function setHover(value) {
    if (hover === value) return
    hover = value
    onHover?.(value)
    pauseUntilIdle()
  }
  function emit(source, origin, dx, dy, scale = 1, rotation = 0) {
    if (!onTransform || !available()) return
    const rect = element.getBoundingClientRect()
    const x = origin ? origin.x-rect.left : rect.width/2
    const y = origin ? origin.y-rect.top : rect.height/2
    onTransform({source,dx,dy,scale,rotation,x,y,width:rect.width,height:rect.height,pointers:active.size})
  }
  function capture(id) {
    try { element.setPointerCapture?.(id) } catch { /* Window listeners still track this contact. */ }
  }
  function pointerDown(event) {
    if (!available() || event.button !== 0 || active.has(event.pointerId)) return
    const control = event.target.closest?.(controls)
    if (control && control !== element && element.contains(control) && !dragFrom?.(control)) return
    if (active.size && (!transform || active.size >= 2)) { cancel(); return }
    if (!active.size && event.isPrimary === false) return
    active.set(event.pointerId,point(event))
    suppressed = false
    if (active.size === 1) {
      start = point(event)
      multiple = false
      contact = new win.AbortController()
      const track = { signal:contact.signal, capture:true }
      win.addEventListener('pointermove',pointerMove,track)
      win.addEventListener('pointerup',pointerUp,track)
      win.addEventListener('pointercancel',e=>{if (active.has(e.pointerId)) cancel()},track)
      // Preserve a pin's tap. Capture moves to the surface once it is a drag.
      if (!control || control === element) capture(event.pointerId)
    } else {
      multiple = true
      for (const id of active.keys()) capture(id)
    }
    pauseUntilIdle(false)
  }
  function pointerMove(event) {
    const id = event.pointerId
    if (!active.has(id)) return
    if (!available()) { cancel(); return }
    const before = [...active.values()]
    const current = point(event)
    active.set(id,current)
    if (active.size === 1) {
      const from = dragging ? before[0] : start
      const dx = current.x-from.x, dy = current.y-from.y
      if (!dragging) {
        if (Math.hypot(dx,dy) < 4) return
        if ((!vertical && Math.abs(dy)>Math.abs(dx)) || (!horizontal && Math.abs(dx)>Math.abs(dy))) {
          cancel()
          return
        }
        capture(id)
        dragging = true
        onDrag?.(true)
      }
      emit('drag',current,horizontal ? dx : 0,vertical ? dy : 0)
    } else {
      if (!dragging) { dragging = true; onDrag?.(true) }
      const [a,b] = active.values(), [u,v] = before
      const first = middle(u,v), next = middle(a,b), turn = angle(a,b)-angle(u,v)
      const old = distance(u,v), now = distance(a,b)
      const stable = old>1 && now>1
      emit('transform',next,next.x-first.x,next.y-first.y,stable ? now/old : 1,
        stable ? Math.atan2(Math.sin(turn),Math.cos(turn)) : 0)
    }
  }
  function release(id) {
    active.delete(id)
    if (element.hasPointerCapture?.(id)) element.releasePointerCapture(id)
  }
  function finish() {
    contact?.abort()
    contact = undefined
    if (dragging) {
      dragging = false
      suppressed = true
      win.clearTimeout(clearSuppression)
      clearSuppression = win.setTimeout(()=>{suppressed=false},500)
      onDrag?.(false)
    }
    pauseUntilIdle()
  }
  function cancel() {
    if (!active.size) return
    for (const id of active.keys()) release(id)
    finish()
  }
  function pointerUp(event) {
    if (!active.has(event.pointerId)) return
    const end = point(event)
    release(event.pointerId)
    if (active.size) { start = active.values().next().value; return }
    if (event.pointerType !== 'touch') {
      const rect = element.getBoundingClientRect()
      setHover(end.x>=rect.left && end.x<=rect.right && end.y>=rect.top && end.y<=rect.bottom)
    }
    const swipe = dragging && !multiple
    finish()
    if (!swipe || !onSwipe || !available()) return
    const dx=end.x-start.x,dy=end.y-start.y
    if (horizontal && Math.abs(dx)>Math.max(36,Math.abs(dy)*1.4)) onSwipe(dx<0 ? 'left' : 'right')
    else if (vertical && Math.abs(dy)>Math.max(36,Math.abs(dx)*1.4)) onSwipe(dy<0 ? 'up' : 'down')
  }
  function wheel(event) {
    if (!available() || scope.activeElement !== element || event.defaultPrevented || event.metaKey ||
        event.ctrlKey || event.altKey || !event.deltaY || event.target.closest?.(controls)) return
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientHeight : 1
    event.preventDefault()
    pauseUntilIdle()
    emit('wheel',point(event),0,0,Math.exp(-Math.max(-1,Math.min(1,event.deltaY*unit/500))))
  }
  async function toggleFullscreen() {
    if (!region || pendingFullscreen || !available()) return false
    pendingFullscreen = true
    try {
      if (fullscreen()) await doc.exitFullscreen()
      else {
        if (!region.requestFullscreen) throw new Error('Fullscreen is unavailable.')
        await region.requestFullscreen()
        if (disposed && fullscreen()) await doc.exitFullscreen()
      }
      return !disposed
    } catch (error) {
      if (!disposed) onFullscreenError?.(error)
      return false
    } finally { pendingFullscreen=false }
  }
  function keydown(event) {
    if (!available() || event.target !== element || event.defaultPrevented || event.isComposing ||
        event.altKey || event.ctrlKey || event.metaKey) return
    const step = keyboardStep*(event.shiftKey ? 5 : 1)
    let action
    switch (event.key) {
      case 'ArrowLeft': if (horizontal && onTransform) action=()=>emit('keyboard',null,-step,0); break
      case 'ArrowRight': if (horizontal && onTransform) action=()=>emit('keyboard',null,step,0); break
      case 'ArrowDown': if (vertical && onTransform) action=()=>emit('keyboard',null,0,step); break
      case 'ArrowUp': if (vertical && onTransform) action=()=>emit('keyboard',null,0,-step); break
      case '+': case '=': if (onTransform && (transform || options.wheel)) action=()=>emit('keyboard',null,0,0,1.2); break
      case '-': if (onTransform && (transform || options.wheel)) action=()=>emit('keyboard',null,0,0,1/1.2); break
      case 'Home': action=onReset; break
      case ' ': if (onPlaying || onRunning) action=()=>{if (!event.repeat) setPlaying(!playing)}; break
      case 'f': case 'F': if (region) action=()=>{ if (!event.repeat) void toggleFullscreen() }; break
      case 'Escape': if (fullscreen()) action=()=>{void toggleFullscreen()}; break
    }
    if (!action) return
    event.preventDefault()
    event.stopPropagation()
    pauseUntilIdle()
    action()
  }
  function visibility() {
    if (doc.visibilityState === 'hidden') { cancel(); setHover(false) }
    motionState()
  }
  function preference() { if (motion.matches) setPlaying(false) }
  function dispose() {
    if (disposed) return
    disposed=true
    cancel()
    win.clearTimeout(resumed)
    win.clearTimeout(clearSuppression)
    listeners.abort()
    motion?.removeEventListener?.('change',preference)
    signal?.removeEventListener('abort',dispose)
    if (gestures && element.style.touchAction === touch) element.style.touchAction = priorTouch ?? ''
    if (focusable && element.tabIndex===0) element.removeAttribute('tabindex')
    if (addLabel && element.getAttribute('aria-label')===options.label) element.removeAttribute('aria-label')
    if (addRole && element.getAttribute('role')==='group') element.removeAttribute('role')
    if (!pendingFullscreen && fullscreen()) doc.exitFullscreen().catch(()=>{})
    attached.delete(element)
    motionState()
  }
  attached.add(element)
  if (focusable) element.tabIndex=0
  if (addLabel) element.setAttribute('aria-label',options.label)
  if (addRole) element.setAttribute('role','group')
  if (gestures) {
    element.style.touchAction=touch
    element.addEventListener('pointerdown',pointerDown,events)
    element.addEventListener('lostpointercapture',e=>{if (e.target===element && active.has(e.pointerId)) cancel()},events)
    element.addEventListener('click',e=>{
      if (suppressed && e.detail) { suppressed=false; e.preventDefault(); e.stopImmediatePropagation() }
    },{...events,capture:true})
  }
  if (options.wheel && onTransform) element.addEventListener('wheel',wheel,{...events,passive:false})
  element.addEventListener('keydown',keydown,events)
  element.addEventListener('pointerenter',e=>{if (e.pointerType!=='touch') setHover(true)},events)
  element.addEventListener('pointerleave',e=>{if (e.pointerType!=='touch') setHover(false)},events)
  doc.addEventListener('visibilitychange',visibility,events)
  win.addEventListener('blur',()=>{ cancel(); setHover(false) },events)
  if (region) doc.addEventListener('fullscreenchange',()=>onFullscreen?.(fullscreen()),events)
  motion?.addEventListener?.('change',preference)
  signal?.addEventListener('abort',dispose,{once:true})
  motionState()
  return {
    get playing() { return playing },
    get running() { return running },
    get dragging() { return dragging },
    get fullscreen() { return fullscreen() },
    setPlaying, toggleFullscreen, dispose,
  }
}
