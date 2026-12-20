// Intentionally no static imports. Loading this module should never start a
// screen, import a host or download Wasm for an unrelated part of the page.
const owners = new WeakSet()
const intent = ['pointerover', 'pointerdown', 'focusin', 'keydown', 'input', 'click']

/** A same-origin Wasm loader for an unbundled ESM host. Modules are shared
 * by the browser, model handles and application state stay separate. */
export function wasmScreen(url) {
  return async ({signal}) => {
    const [response, {openModel}, {hydrate}] = await Promise.all([
      fetch(url, {signal, mode:'same-origin'}),
      import('./wasm.mjs'),
      import('./dom.mjs'),
    ])
    if (!response.ok) throw new Error('Screen request failed (' + response.status + ').')
    const bytes = await response.arrayBuffer()
    signal.throwIfAborted()
    return {hydrate, send:await openModel(bytes)}
  }
}

/** One independent prerendered fragment, one fresh model. The loader returns
 * {hydrate, send} and transfers ownership of send to this controller. */
export function hydrateWhen(root, load, {
  when = 'visible', rootMargin = '160px', signal, onError, options = {},
} = {}) {
  const win = root?.ownerDocument?.defaultView
  const screen = root?.firstElementChild
  if (!win || screen?.dataset?.jotHydrate !== '1' || typeof load !== 'function') {
    throw new TypeError('Expected an unclaimed Jot fragment and a model loader.')
  }
  if (!['visible','interaction','now'].includes(when)) throw new TypeError('Unknown hydration trigger.')
  if (options.storage || options.offline) throw new TypeError('Use mount for restored or offline-only screens.')
  if (owners.has(root) || root.closest('[data-jot-hydrate]') || screen.querySelector('[data-jot-hydrate]')) {
    throw new Error('Each Jot fragment needs its own disjoint root.')
  }
  let state = 'idle', error, observer, task, request, app, release, composing, resume
  const controller = {
    get state() { return state },
    get error() { return error },
    get app() { return app },
    start,
    dispose,
  }

  function disarm() {
    observer?.disconnect()
    for (const type of intent) root.removeEventListener(type, activate, true)
  }
  function editing(event) {
    if (event.type === 'compositionstart') composing = event.target
    else if (event.target === composing) {
      composing = undefined
      resume?.()
    }
  }
  function stopEditing() {
    for (const type of ['compositionstart','compositionend','focusout']) root.removeEventListener(type, editing, true)
    composing = undefined
    resume?.()
    resume = undefined
  }
  function dispose() {
    if (state === 'disposed') return
    state = 'disposed'
    disarm()
    stopEditing()
    signal?.removeEventListener('abort', dispose)
    owners.delete(root)
    request?.abort()
    try { app?.dispose() } finally { release?.() }
  }
  function activate() {
    // Never cancel a native action, synthesize a submit or replay an event.
    if (state === 'idle') start().catch(() => {})
  }
  function start() {
    if (state === 'disposed') return Promise.reject(new win.DOMException('Fragment disposed.', 'AbortError'))
    if (state !== 'idle' && state !== 'failed') return task
    disarm()
    state = 'loading'
    error = undefined
    request = new win.AbortController()
    task = Promise.resolve().then(() => open(request.signal)).catch(cause => {
      release?.()
      if (state !== 'disposed') {
        state = 'failed'
        error = cause
        request.abort()
        onError?.(cause)
      }
      throw cause
    })
    return task
  }
  async function open(signal) {
    signal.throwIfAborted()
    const model = await load({signal})
    const send = model?.send
    let closed = false
    release = () => {
      if (closed) return
      closed = true
      send?.close?.()
    }
    signal.throwIfAborted()
    if (typeof send !== 'function' || typeof model.hydrate !== 'function') throw new TypeError('Expected {hydrate, send}.')
    // Let a browser IME finish before reading values or touching selection.
    while (composing && !signal.aborted) await new Promise(resolve => { resume = resolve })
    signal.throwIfAborted()
    if (!root.isConnected || screen !== root.firstElementChild || screen.dataset.jotHydrate !== '1') {
      throw new Error('The original Jot fragment is no longer available.')
    }
    const next = model.hydrate(root, send, {...options, ownModel:false})
    stopEditing()
    // A synchronous onResponse callback may remove the surrounding page.
    if (signal.aborted) {
      next.dispose()
      signal.throwIfAborted()
    }
    state = 'ready'
    app = next
    return app
  }

  if (when === 'visible' && win.IntersectionObserver) {
    observer = new win.IntersectionObserver(entries => {
      if (entries.some(entry => entry.target === root && entry.isIntersecting)) activate()
    }, {rootMargin})
  }
  owners.add(root)
  if (signal?.aborted) {
    dispose()
    return controller
  }
  signal?.addEventListener('abort', dispose, {once:true})
  for (const type of ['compositionstart','compositionend','focusout']) root.addEventListener(type, editing, true)
  for (const type of intent) root.addEventListener(type, activate, {capture:true,passive:true})
  if (when === 'now' || (when === 'visible' && !observer) || root.contains(root.getRootNode().activeElement)) activate()
  else observer?.observe(root)
  return controller
}
