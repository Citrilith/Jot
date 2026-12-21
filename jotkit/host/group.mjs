/** One mounted Rust SessionGroup is the sole owner of service work. Each
 * view retains its own event revision, focus and draft. The panel adapter
 * cannot dispatch account transitions or transport replies on its own. */
import { createLoads } from './loads.mjs'
import { createWrites } from './writes.mjs'

export function coordinate(mountView, roots, send, options) {
  const entries = Object.entries(roots)
  if (!entries.length) throw new Error('A session needs at least one screen.')
  const root = options.noticeRoot ?? entries[0][1]
  const live = new Map()
  let frame, disposed = false

  function validate(out) {
    if (typeof out?.session?.active !== 'boolean' || !Number.isSafeInteger(out.revision) ||
        !Array.isArray(out.reads) || !Array.isArray(out.writes)) {
      throw new Error('Expected a session group response.')
    }
    for (const [id] of entries) {
      const value = out.screens?.[id]
      if (!Object.hasOwn(out.screens ?? {},id) || value?.session?.active !== out.session.active ||
          !Number.isSafeInteger(value.revision) || value.view?.jotl !== '0.6' ||
          !Array.isArray(value.view.children)) {
        throw new Error('Missing or incompatible session screen: ' + id)
      }
    }
    return out
  }

  // Do not clear a root before checking that all the supplied targets exist
  // and that mounting one cannot remove a sibling.
  for (const [id, element] of entries) {
    if (!id || !element?.ownerDocument || element.ownerDocument !== root?.ownerDocument ||
        entries.some(([other, candidate]) => other !== id && element.contains(candidate))) {
      throw new Error('Choose separate elements in one document for the session screens.')
    }
  }
  const loads = createLoads(root, options, request)
  const writes = createWrites(root, options, request, send)
  function sync(next) {
    // A cancellation listener may synchronously start a new session.
    if (!disposed && frame === next) loads?.sync(next.reads)
    if (!disposed && frame === next) writes?.sync(next.writes)
  }

  function request(message) {
    if (disposed) throw new Error('This session has been unmounted.')
    const next = send(message)
    const target = message.op === 'screen' ? message.screen : undefined
    if (!next.ok && !(next.session?.active === false && next.error?.code === 'session-start-failed')) {
      // A bad or stale request never replaces a valid view. Reconcile the
      // source control only, using its last accepted value on failed edits.
      if (target) live.get(target)?.publish(message.message, {ok:false,error:next.error})
      options.onResponse?.(message,next)
      return next
    }
    frame = validate(next)
    for (const [id, entry] of live) {
      if (disposed || frame !== next) break
      const page = next.screens[id]
      const source = target === id
      const local = source ? message.message : target ? {op:'view'} : message
      // A failed login must remove the old owner before showing the error.
      if (!next.ok) entry.publish(local, {...page,ok:false,error:next.error})
      else if (source || entry.control.value.revision !== page.revision ||
               entry.control.value.session.generation !== page.session.generation ||
               page.actionError || page.effect || page.error) entry.publish(local,page)
    }
    sync(next)
    if (!disposed && frame === next) options.onResponse?.(message,next)
    if (!disposed && frame === next && target && next.screens[target]?.effect) {
      options.onEffect?.(next.screens[target].effect, target)
    }
    return next
  }

  function dispose() {
    if (disposed) return
    disposed = true
    loads?.dispose()
    writes?.dispose()
    for (const {control} of live.values()) control.dispose()
    live.clear()
    if (options.ownModel) send.close?.()
  }

  try {
    frame = validate(send({op:'view'}))
    for (const [id, element] of entries) {
      // Storage for a single screen has no account identity. Keep these
      // mounts in memory and run shared transport callbacks only here.
      const child = {
        initial:frame.screens[id],
        request(message) {
          const result = request({op:'screen',screen:id,message})
          return result.ok ? result.screens[id] : {ok:false,error:result.error}
        },
        publish:undefined,
      }
      const control = mountView(element, undefined, {
        offline:options.offline, parts:options.parts, describeError:options.describeError,
        width:options.width && (()=>options.width(id,element)),
      }, child)
      live.set(id, {control,publish:child.publish,acknowledgeWrite:child.acknowledgeWrite})
    }
    sync(frame)
  } catch (error) {
    dispose()
    throw error
  }
  return {
    get value() { return frame },
    request,
    changeSession: active => request({op:'session',revision:frame.revision,active}),
    refresh(screen, resource, revision = frame.screens[screen]?.revision) {
      return request({op:'screen',screen,message:{op:'refresh',resource,revision}})
    },
    acknowledgeWrite: (screen,request) => live.get(screen)?.acknowledgeWrite(request) ?? false,
    retryLoads: () => loads?.retryFailed(),
    resize: () => { for (const {control} of live.values()) control.resize() },
    dispose,
  }
}
