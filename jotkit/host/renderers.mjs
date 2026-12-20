// Optional host extension. Only the embedding application registers code.
// An element's identity scopes its resources, even when two keys or part names
// recur in different lists, screens or application roots.
const owners = new WeakMap()

export function defineRenderer(definition) { return definition }

function assertData(value, rule, name) {
  const valid = typeof rule === 'function' ? rule(value) === true :
    rule === 'integer' ? Number.isSafeInteger(value) :
    rule === 'number' ? Number.isFinite(value) :
    (rule === 'boolean' || rule === 'string') && typeof value === rule
  if (!valid) throw new TypeError('Invalid renderer value for ' + name + '.')
}

function copy(value) {
  if (value == null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)) return value
  if (Array.isArray(value)) return Object.freeze(value.map(copy))
  if (typeof value !== 'object' || Object.prototype.toString.call(value) !== '[object Object]') {
    throw new TypeError('Renderer data must be plain values.')
  }
  return Object.freeze(Object.fromEntries(Object.entries(value).map(([k,v])=>[k,copy(v)])))
}

function properties(input, schema = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== Object.keys(schema).length) {
    throw new TypeError('Renderer properties do not match the declared interface.')
  }
  const props = copy(input)
  for (const [name,rule] of Object.entries(schema)) {
    if (!Object.hasOwn(props,name)) throw new TypeError('Missing renderer property ' + name + '.')
    assertData(props[name],rule,name)
  }
  return props
}

function same(a,b) {
  if (Object.is(a,b)) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(k=>Object.hasOwn(b,k) && same(a[k],b[k]))
}

function fallbackFor(element, name) {
  if (name == null) return
  return [...element.children].find(child=>child.dataset.part === name)
}

/** Enhance one trusted DOM element. Only the new root belongs to the renderer.
 * The optional direct fallback child is left in place until the first draw. */
export function mountRenderer(element, definition, options = {}) {
  if (!element?.ownerDocument || owners.has(element)) throw new Error('Expected an available renderer element.')
  if (typeof definition?.mount !== 'function') throw new TypeError('A renderer needs a mount function.')
  const doc = element.ownerDocument, win = doc.defaultView
  const { part = element.dataset.part, key = null, onEvent, onError, mark } = options
  const motion = win.matchMedia?.('(prefers-reduced-motion: reduce)')
  const request = f => win.requestAnimationFrame ? win.requestAnimationFrame(f) : win.setTimeout(()=>f(win.performance.now()),16)
  const cancel = id => win.cancelAnimationFrame ? win.cancelAnimationFrame(id) : win.clearTimeout(id)
  let input = options.props ?? {}, props, previous, size
  let run, status = 'waiting', disposed = false, visible = false, drawing = false
  let intersecting = !win.IntersectionObserver, frame, lastTime, resolution
  let fallback, shown = false, revealed = false

  function reveal(on) {
    revealed = on
    const poster = fallbackFor(element,definition.fallback)
    if (poster !== fallback) {
      if (shown) fallback.hidden = false
      fallback = poster
      shown = false
    }
    if (run) run.root.hidden = !on
    if (on && fallback && !fallback.hidden) {
      fallback.hidden = true
      shown = true
    } else if (!on && shown) {
      fallback.hidden = false
      shown = false
    }
  }
  function report(error) {
    // Never expose a stale error to the next screen at the same location.
    if (onError) queueMicrotask(()=>{ if (!disposed) onError({part,key,element,error}) })
  }
  function stopFrame() {
    if (frame != null) cancel(frame)
    frame = lastTime = undefined
  }
  function release(record) {
    stopFrame()
    reveal(false)
    if (!record) return
    run = undefined
    record.controller.abort()
    try { record.hooks?.dispose?.() } catch (error) { report(error) }
    record.root.remove()
  }
  function fail(record,error) {
    if (disposed || run !== record) return
    status = 'error'
    release(record)
    report(error)
  }
  function measure() {
    return Object.freeze({
      width:element.clientWidth, height:element.clientHeight,
      dpr:win.devicePixelRatio || 1, reducedMotion:!!motion?.matches,
    })
  }
  function draw(time) {
    frame = undefined
    const record = run
    if (!visible || !record?.hooks || disposed) return
    try {
      const now = measure(), hooks = record.hooks
      if (props !== previous) {
        const before = previous
        previous = props
        hooks.update?.(props,before)
      }
      if (record !== run) return
      if (!same(size,now)) {
        size = now
        hooks.resize?.(size)
      }
      if (record !== run) return
      const delta = lastTime == null ? 0 : Math.min(100,Math.max(0,time-lastTime))
      lastTime = time
      drawing = true
      const repeat = hooks.frame?.({time,delta,...size})
      drawing = false
      if (record !== run) return
      if (record.ready && !revealed) reveal(true)
      if (repeat === true && !size.reducedMotion) invalidate()
      else if (frame == null) lastTime = undefined
    } catch (error) { drawing = false; fail(record,error) }
  }
  function invalidate() {
    if (visible && run?.hooks && !disposed && frame == null) frame = request(draw)
  }

  function emit(record,type,payload) {
    if (disposed || run !== record || record.controller.signal.aborted || !element.isConnected) return false
    if (!Object.hasOwn(definition.events ?? {},type)) throw new TypeError('Undeclared renderer event.')
    const value = copy(payload)
    assertData(value,definition.events[type],type)
    onEvent?.({part,key,type,value,props,element})
    return true
  }

  async function start() {
    if (disposed || status !== 'waiting' || (!visible && !definition.eager)) return
    const root = doc.createElement('div')
    root.dataset.jotRenderer = part ?? ''
    root.setAttribute('data-control','')
    root.hidden = true
    mark?.(root)
    const controller = new win.AbortController()
    const record = run = {root,controller,ready:true}
    status = 'loading'
    size = undefined
    previous = props
    element.append(root)
    try {
      const hooks = await definition.mount({
        root, element, part, key, signal:controller.signal,
        get props() { return props },
        get visible() { return visible && record === run },
        emit:(type,value)=>emit(record,type,value),
        invalidate:()=>{ if (record === run) invalidate() },
        ready(value) {
          if (record !== run) return
          record.ready = !!value
          if (!value) reveal(false)
          else if (!drawing) invalidate()
        },
        fail:error=>fail(record,error),
      }) ?? {}
      if (record !== run) { hooks.dispose?.(); return }
      record.hooks = hooks
      status = 'mounted'
      if (visible) hooks.visible?.()
      invalidate()
    } catch (error) { fail(record,error) }
  }

  function visibility() {
    if (disposed) return
    const next = intersecting && doc.visibilityState !== 'hidden' && !element.closest('[hidden],[inert]')
    if (visible === next) return
    visible = next
    if (!visible) stopFrame()
    try {
      if (visible) { run?.hooks?.visible?.(); queueMicrotask(start); invalidate() }
      else run?.hooks?.hidden?.()
    } catch (error) { fail(run,error) }
  }

  function update(values) {
    if (disposed) return false
    const changed = !same(props,values)
    input = values
    if (changed) {
      try { props = properties(input,definition.props) }
      catch (error) { fail(run,error); return false }
    }
    reveal(revealed)
    visibility()
    if (changed) invalidate()
    return true
  }
  function monitorResolution() {
    resolution?.removeEventListener?.('change',monitorResolution)
    resolution = win.matchMedia?.('(resolution: '+(win.devicePixelRatio || 1)+'dppx)')
    resolution?.addEventListener?.('change',monitorResolution)
    invalidate()
  }
  const observer = win.IntersectionObserver && new win.IntersectionObserver(entries=>{
    intersecting = !!entries.at(-1)?.isIntersecting
    visibility()
  })
  const resize = win.ResizeObserver && new win.ResizeObserver(invalidate)
  const handle = {
    get status() { return disposed ? 'disposed' : status },
    update, invalidate,
    retry() {
      if (disposed || status !== 'error') return false
      status = 'waiting'
      if (!update(input)) return false
      queueMicrotask(start)
      return true
    },
    dispose() {
      if (disposed) return
      disposed = true
      observer?.disconnect()
      resize?.disconnect()
      resolution?.removeEventListener?.('change',monitorResolution)
      motion?.removeEventListener?.('change',invalidate)
      win.removeEventListener('resize',invalidate)
      doc.removeEventListener('visibilitychange',visibility)
      release(run)
      owners.delete(element)
    },
  }
  owners.set(element,handle)
  observer?.observe(element)
  resize?.observe(element)
  monitorResolution()
  motion?.addEventListener?.('change',invalidate)
  win.addEventListener('resize',invalidate)
  doc.addEventListener('visibilitychange',visibility)
  update(input)
  if (definition.eager) queueMicrotask(start)
  return handle
}

/** Registry for mount() and hydrate(). Registration is scoped to this host.
 * Props come from checked model data, never from serialized DOM attributes. */
export function createRenderers(definitions, options = {}) {
  const registry = new Map(definitions), instances = new WeakMap()
  for (const [name,def] of registry) {
    if (typeof name !== 'string' || !name || typeof def?.mount !== 'function') throw new TypeError('Invalid renderer registration.')
  }
  return {
    retry(element) { return instances.get(element)?.retry() ?? false },
    connect(mark) {
      const current = new Map()
      return {
        sync(nodes) {
          for (const [el,record] of current) {
            const next = nodes.get(el)
            if (!next || record.part !== next.part || record.key !== next.key) {
              record.handle.dispose()
              current.delete(el)
              instances.delete(el)
            }
          }
          for (const [el,{part,key,props}] of nodes) {
            const def = registry.get(part)
            if (!def) continue
            const record = current.get(el)
            if (record) record.handle.update(props)
            else {
              const handle = mountRenderer(el,def,{...options,props,key,part,mark})
              current.set(el,{handle,part,key})
              instances.set(el,handle)
            }
          }
        },
        dispose() {
          for (const [el,{handle}] of current) { handle.dispose(); instances.delete(el) }
          current.clear()
        },
      }
    },
  }
}
