// Only embedded by jot dev. A candidate interpreter or compiled Wasm module
// restores an in-memory, type-checked snapshot before replacing the sender.
// Deliberately no storage, network, dynamic code or replay of user actions.
export function devSession(initial, bytes, open, id, root) {
  const win = root.ownerDocument.defaultView
  const symbol = Symbol.for('jot.dev.session')
  const listeners = new win.AbortController()
  const capture = {signal:listeners.signal,capture:true}
  let live = initial, app, dirtyForm = false
  const composing = new Set()
  root.addEventListener('compositionstart',e=>composing.add(e.target),capture)
  root.addEventListener('compositionend',e=>composing.delete(e.target),capture)
  for (const event of ['input','change']) root.addEventListener(event,e=>{
    if (e.target.form) dirtyForm = true
  },capture)

  const send = message=>live(message)
  send.close = ()=>{
    listeners.abort()
    composing.clear()
    live.close()
    if (win[symbol]===update) delete win[symbol]
  }
  function portable(frame) {
    return frame?.ok && frame.view && !frame.session && !frame.reads && !frame.writes && !frame.needsProps
  }
  function editors(view) {
    const result = []
    function collect(nodes) {
      for (const node of nodes) {
        if (node.tag==='field') {
          const {key,id,name,type,value} = node.attrs ?? {}
          result.push([key,id,name,type,value])
        }
        collect(node.children || node.content || [])
      }
    }
    collect(view.children)
    return JSON.stringify(result)
  }

  async function update(model, current) {
    if (id!==model.id) return 'shell'
    let candidate
    try {
      candidate = await open(model.program ? bytes : Uint8Array.from(win.atob(model.wasm), c=>c.charCodeAt(0)))
      const start = model.program ? candidate({op:'load',program:model.program}) : candidate({op:'view'})
      if (!portable(start)) return 'owner'
      // A newer build might have finished while Wasm was being instantiated.
      // Sample state only after this final await so recent input is included.
      if (!await current() || listeners.signal.aborted) return 'retry'
      if ([...composing].some(el=>root.contains(el))) return 'retry'
      if (dirtyForm || root.querySelector('input[type=password],dialog[open]')) return 'draft'
      if (!portable(app.value)) return 'owner'
      const snapshot = live({op:'save'})
      if (!snapshot.ok) return 'owner'
      const outcome = candidate({op:'restore',saved:snapshot.saved})
      if (!portable(outcome)) return 'schema'
      if (editors(app.value.view)!==editors(outcome.view)) return 'draft'
      const previous = live
      live = candidate
      try {
        if (!app.request({op:'view'},false)?.ok) throw new Error('Cannot paint the new view.')
      } catch (error) {
        live = previous
        app.request({op:'view'},false)
        throw error
      }
      candidate = null
      previous.close()
      return 'updated'
    } finally {
      candidate?.close()
    }
  }

  return {
    send,
    start(mounted) {
      app = mounted
      win[symbol] = update
    },
  }
}
