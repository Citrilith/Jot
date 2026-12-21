/** Opt-in JotWire preview for one session resource with a parameterless read
 * and one command record per write. The host authenticates and bounds HTTP
 * bodies before parsing. Never accept a group operation or watch from HTTP.
 *
 * read({after, signal}) returns {cursor, value}, or null when unchanged.
 * after === null always requests a complete, current snapshot.
 * write({request, command, signal}) returns {cursor, value} on commit or
 * {error:{code, message}} on a confirmed rejection. Throw if uncertain.
 * The request UUID is a server deduplication key, separate from the local
 * model token. Scope is a fresh opaque label, never a session credential.
 *
 * Mount without load/write handlers. Forward the group's onResponse to sync,
 * and dispose before replacing the signed-in owner or unmounting the group.
 */
export function observeGroup(group, {
  screen, resource, scope, layout, read, write, onStatus, interval = 500,
}) {
  if (!screen || !resource || ![scope,layout].every(validLabel) ||
      typeof read !== 'function' || !Number.isSafeInteger(interval) || interval <= 0) {
    throw new TypeError('Invalid observation settings.')
  }
  let generation, state, timer, pending, lastWrite
  let stopped = false, publishing = false, failures = 0, cursor = -1

  function status(next) {
    if (!stopped && state !== next) {
      state = next
      onStatus?.(state)
    }
  }

  // Match work by its runtime token. Every local edit produces a new frame
  // object, even when the service request itself hasn't changed.
  function task() {
    const {session,reads,writes,observations} = group.value
    if (!session.active || session.generation !== generation) return
    const command = writes.find(w => w.resource === resource)
    if (command) return {key:'write:'+command.request, command}
    const initial = reads.find(r => r.resource === resource)
    if (initial) return {key:'read:'+initial.request, initial}
    const row = observations?.find(o => o.resource === resource)
    if (row && row.watch.generation === generation && row.watch.scope === scope && row.watch.layout === layout) {
      return {key:'poll:'+row.watch.id+':'+row.cursor, row}
    }
  }

  function cancelTimer() {
    if (timer) clearTimeout(timer.id)
    timer = undefined
  }

  function schedule(key, delay) {
    cancelTimer()
    timer = {key, id:setTimeout(() => {
      timer = undefined
      sync()
    }, delay)}
  }

  function sync() {
    if (stopped || publishing) return
    const {session} = group.value
    if (generation === undefined && session.active) generation = session.generation
    if (generation === undefined) return
    if (!session.active || session.generation !== generation) return dispose()
    const next = task()
    if (next && (timer?.key === next.key || pending?.key === next.key)) return
    cancelTimer()
    const old = pending
    pending = undefined
    old?.controller.abort()
    if (!next || stopped || pending || task()?.key !== next.key) return
    if (next.initial && next.initial.args?.length !== 0) return status('error')
    // An adapter can attach to an already established watch. A command may
    // interrupt the first poll, so retain that committed revision now.
    if (next.row) cursor = Math.max(cursor,next.row.cursor)
    // A model rejecting even the uncertain transition must not cause a
    // second delivery of the same command with a new server-side identity.
    if (next.command && lastWrite === next.command.request) return status('error')
    pending = {...next, controller:new AbortController()}
    void run(pending)
  }

  function active(job) {
    return !stopped && pending === job && task()?.key === job.key
  }

  function accept(message) {
    if (!group.request(message).ok) throw new Error('Model rejected the response.')
  }

  function receive(job, reply) {
    const {command, initial, row} = job
    if (row && reply === null) return // the server has no newer revision
    if (command && rejection(reply)) {
      accept({op:'decline',request:command.request,error:reply.error})
      return
    }
    if (!snapshot(reply) || reply.cursor < cursor) {
      throw new Error('Invalid or obsolete snapshot.')
    }
    const {value} = reply
    if (command) {
      accept({op:'confirm',request:command.request,value})
    } else if (initial) {
      accept({op:'observe',request:initial.request,generation,scope,layout,cursor:reply.cursor,value})
    } else if (reply.cursor > row.cursor) {
      accept({op:'update',watch:row.watch,cursor:reply.cursor,value})
    }
    cursor = reply.cursor
  }

  async function run(job) {
    // Let mountGroup finish publishing the triggering frame first.
    await Promise.resolve()
    if (!active(job)) return
    const {command, row, controller:{signal}} = job
    if (command) status('saving')
    else if (!row && !failures) status('connecting')
    if (!active(job)) return
    let failure, reply
    try {
      if (command) {
        lastWrite = command.request
        if (!write || command.args?.length !== 1 || !record(command.args[0])) throw new TypeError()
        reply = await write({request:crypto.randomUUID(),command:command.args[0],signal})
      } else {
        reply = await read({after:row?.cursor ?? null,signal})
      }
    } catch {
      failure = 'offline'
    }
    if (!active(job)) return
    // Publishing synchronously calls onResponse. Only reschedule from the
    // final committed frame, after the watch has been retired or replaced.
    publishing = true
    try {
      if (!failure) receive(job,reply)
    } catch {
      failure = 'error'
    }
    try {
      if (command && failure && active(job)) {
        accept({op:'uncertain',request:command.request})
      }
      if (command && !stopped && !task() && group.value.session.generation === generation) {
        // Both confirm and decline retire the old watch. An uncertain
        // write normally already issued its own reconciliation read.
        if (!group.refresh(screen,resource).ok) failure = 'error'
        // A confirmed command already returned the complete, authorized
        // value plus its cursor. Attach the fresh watch to that snapshot.
        // A refusal or uncertain outcome still needs an authoritative read.
        const next = task()
        if (!failure && !stopped && !rejection(reply) && next?.initial?.args?.length === 0) {
          receive(next,reply)
        }
      }
    } catch {
      failure = 'error'
    } finally {
      publishing = false
      pending = undefined
    }
    if (stopped) return
    const next = task()
    if (failure && !command && next?.key === job.key) {
      const delay = Math.max(1000,interval) * 2 ** Math.min(failures++,5)
      schedule(next.key,Math.min(delay,30000))
    } else if (!failure) {
      failures = 0
      if (next?.row) schedule(next.key,interval)
    }
    if (failure) status(failure)
    else if (next?.row) status('live')
    sync()
  }

  function retry() {
    cancelTimer()
    sync()
  }

  function dispose() {
    if (stopped) return
    stopped = true
    cancelTimer()
    const flight = pending
    pending = undefined
    flight?.controller.abort()
    // A later adapter may reuse the group. Never replay an interrupted POST.
    if (flight?.command && lastWrite === flight.command.request && task()?.key === flight.key) {
      group.request({op:'uncertain',request:lastWrite})
    }
  }

  return {sync,retry,dispose}
}

const record = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const validLabel = v => typeof v === 'string' && /^[a-zA-Z0-9._:/-]{1,96}$/.test(v)
const fits = v => new TextEncoder().encode(JSON.stringify(v)).byteLength <= 64*1024

function snapshot(reply) {
  return record(reply) && Object.keys(reply).length === 2 && Object.hasOwn(reply,'value') &&
    Object.hasOwn(reply,'cursor') && Number.isSafeInteger(reply.cursor) && reply.cursor >= 0 &&
    reply.value !== undefined && fits(reply.value)
}

function rejection(reply) {
  const error = reply?.error
  return record(reply) && Object.keys(reply).length === 1 && record(error) &&
    Object.keys(error).length === 2 && typeof error.code === 'string' &&
    typeof error.message === 'string' && fits(error)
}
