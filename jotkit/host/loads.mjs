/** The model owns demand. The host maps explicit service methods to I/O.
 * Repainting, typing or reading from another boundary never repeats a pending call. */
export function createLoads(root, options, apply) {
  const { load, onLoadError } = options
  if (!load) return
  const doc = root.ownerDocument
  const flights = new Map()
  const warning = doc.createElement('div')
  warning.className = 'jot-load-notice'
  warning.setAttribute('role', 'alert')
  const retry = doc.createElement('button')
  retry.type = 'button'
  retry.textContent = 'Try again'
  retry.onclick = () => retryFailed()
  warning.append('Couldn’t load data. ', retry)

  function updateNotice() {
    if ([...flights.values()].some(f => f.failed)) {
      if (!warning.parentElement) root.append(warning)
    } else warning.remove()
  }

  function run(item) {
    const { request, method, resource, args } = item
    const controller = new doc.defaultView.AbortController()
    const flight = { item, controller, failed: false, done: false }
    const current = () => flights.get(request) === flight
    flights.set(request, flight)
    // Establish the full committed screen before starting any host callback.
    Promise.resolve().then(async () => {
      if (!current()) return
      const reply = await load({ request, method, resource, args }, controller.signal)
      if (!current()) return
      flight.done = true
      const ok = reply && Object.hasOwn(reply, 'value')
      const failed = reply && Object.hasOwn(reply, 'error')
      if (!reply || ok === failed || (ok ? reply.value : reply.error) === undefined) {
        throw new Error('A loader must return either { value } or { error }.')
      }
      const out = apply(ok ? { op:'resolve', request, value:reply.value }
        : { op:'reject', request, error:reply.error }, false)
      if (!out.ok && current()) throw new Error('The model rejected the service reply.')
    }).catch(cause => {
      if (!current()) return
      // A thrown exception is not a typed service rejection. Never display
      // its text or start another request without an explicit retry.
      flight.failed = true
      updateNotice()
      onLoadError?.(cause, { request, method, resource })
    })
  }

  function retryFailed() {
    for (const flight of [...flights.values()]) if (flight.failed) run(flight.item)
    updateNotice()
  }

  function sync(items = []) {
    const live = new Set(items.map(x => x.request))
    const retired = []
    for (const [request, flight] of flights) {
      if (live.has(request)) continue
      flights.delete(request)
      if (!flight.done && !flight.failed) retired.push(flight)
    }
    for (const item of items) if (!flights.has(item.request)) run(item)
    updateNotice()
    // An abort listener can be reentrant. Retire all old tokens first.
    for (const flight of retired) flight.controller.abort()
  }

  return { sync, retryFailed, dispose: () => sync([]) }
}
