/** Dispatch one write per committed operation token. A repeated frame is a
 * snapshot of outstanding work. Only the model can authorize a new write. */
export function createWrites(root, options, apply, send) {
  const { write, onWriteError } = options
  if (!write) return
  const flights = new Map()
  const Controller = root.ownerDocument.defaultView.AbortController

  function run({ request, resource, method, args }) {
    const flight = { controller:new Controller(), started:false, answered:false }
    flights.set(request, flight)
    const current = () => flights.get(request) === flight
    Promise.resolve().then(async () => {
      if (!current()) return
      flight.started = true
      const result = await write({request, resource, method, args}, flight.controller.signal)
      if (!current()) return
      flight.answered = true
      if (!result || typeof result !== 'object' || Object.keys(result).length !== 1) {
        throw new Error('A write must return { value }, { error } or { uncertain:true }.')
      }
      let message
      if (Object.hasOwn(result,'value') && result.value !== undefined) {
        message = {op:'confirm',request,value:result.value}
      } else if (Object.hasOwn(result,'error') && result.error !== undefined) {
        message = {op:'decline',request,error:result.error}
      } else if (Object.hasOwn(result,'uncertain') && result.uncertain === true) {
        message = {op:'uncertain',request}
      } else {
        throw new Error('Invalid write result.')
      }
      const out = apply(message)
      if (!out.ok && current()) throw new Error('The model rejected the write response.')
    }).catch(cause => {
      if (!current()) return
      // A transport exception or malformed response cannot prove that
      // nothing changed. Reconcile with a read. Never resend the operation.
      flight.answered = true
      try { apply({op:'uncertain',request}) }
      finally { onWriteError?.(cause,{request,resource,method}) }
    })
  }

  function sync(items = []) {
    const live = new Set(items.map(item => item.request))
    const retired = []
    for (const [request, flight] of flights) {
      if (live.has(request)) continue
      flights.delete(request)
      if (!flight.answered) retired.push(flight)
    }
    for (const item of items) if (!flights.has(item.request)) run(item)
    for (const flight of retired) flight.controller.abort()
  }

  function dispose() {
    // A caller may retain and remount a model. An interrupted transport
    // must not be invoked a second time by the new mount.
    if (!options.ownModel) for (const [request, flight] of flights) {
      if (flight.started && !flight.answered) send({op:'uncertain',request})
    }
    sync()
  }
  return {sync,dispose}
}
