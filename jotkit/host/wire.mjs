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
 * setOnline(false) stops polling immediately. setOnline(true) or retry()
 * checks the last accepted cursor before reporting live. Supply offlineError
 * matching the service's error type to decline new commands locally until
 * the check succeeds. A dispatched command always has an uncertain outcome
 * if the connection drops. Model commands are never implicitly queued.
 * An optional createOutbox instance drains separately authorized items
 * only while this watch is live. The caller owns its storage and disposal.
 *
 * Pass onIntent to handle local JotScript draft/enqueue/discard/leave calls.
 * Mount without load/write handlers. Forward both onResponse arguments to sync,
 * and dispose before replacing the signed-in owner or unmounting the group.
 */
export function observeGroup(group, {
  screen, resource, scope, layout, read, write, onStatus, interval = 500, offlineError, outbox,
  retryDelay, onIntent,
}) {
  if (!screen || !resource || ![scope,layout].every(validLabel) ||
      (outbox !== undefined && typeof outbox?.setOnline !== 'function') ||
      (offlineError !== undefined && !rejection({error:offlineError})) ||
      (onIntent !== undefined && typeof onIntent !== 'function') ||
      typeof read !== 'function' || !Number.isSafeInteger(interval) || interval <= 0) {
    throw new TypeError('Invalid observation settings.')
  }
  // An already-active group may change owners before the first sync.
  let generation = group.value?.session?.active ? group.value.session.generation : undefined
  let state, timer, pending, lastWrite, issue=''
  let stopped = false, publishing = false, failures = 0, cursor = -1
  let suspended = false, verified = false

  // Switching foreground actions, dropping a watch or changing owners
  // closes the delivery gate synchronously. An online signal alone never
  // starts a replay. Only a successfully installed watch may do that.
  let draining
  function drain(enabled) {
    if (!outbox || draining===enabled) return
    draining=enabled
    outbox.setOnline(enabled)
  }
  drain(false)

  function status(next) {
    drain(!stopped && !suspended && verified && next==='live')
    // Never export a transport exception or a server payload to JotScript.
    const error = next==='error' ? 'Could not verify the latest changes. Reconnect to retry.'
      : next==='offline' && !suspended ? 'Sync interrupted. Reconnect to retry.' : ''
    if (!stopped && (state !== next || issue !== error)) {
      state = next
      issue = error
      onStatus?.(state)
    }
  }

  function connection() {
    if (stopped || generation === undefined) return
    const {session} = group.value
    if (session.active && session.generation === generation) {
      return {generation,status:state ?? 'connecting',error:issue}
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

  // Only a committed local input can issue an intent. An observation, an old
  // frame and a subsequent sync of the current view cannot issue it again.
  const delivered = new WeakSet()
  function sync(message,frame) {
    if (stopped || publishing) return
    const {session} = group.value
    if (generation === undefined && session.active) generation = session.generation
    if (generation === undefined) return
    if (!session.active || session.generation !== generation) return dispose()
    if (onIntent && frame?.ok && frame === group.value && message?.op === 'screen' &&
        message.screen === screen && !delivered.has(frame) &&
        ['press','page','drop','edit','blur','focus','submit'].includes(message.message?.op)) {
      const page = frame.screens?.[screen]
      const intent = page?.wire
      if (page?.ok === true && !page.error && !page.actionError &&
          intent?.resource === resource && validIntent(intent)) {
        delivered.add(frame)
        onIntent(structuredClone(intent))
        if (stopped || group.value !== frame) return
      }
    }
    const next = task()
    if (!next?.row) drain(false)
    if (next && (timer?.key === next.key || pending?.key === next.key)) return
    cancelTimer()
    const old = pending
    pending = undefined
    old?.controller.abort()
    if (!next || stopped || pending || task()?.key !== next.key) return
    if (suspended && !next.command) return
    if (next.initial) verified = false
    if (next.initial && next.initial.args?.length !== 0) return status('error')
    // An adapter can attach to an already established watch. A command may
    // interrupt the first poll, so retain that committed revision now.
    if (next.row) cursor = Math.max(cursor,next.row.cursor)
    // A model rejecting even the uncertain transition must not cause a
    // second delivery of the same command with a new server-side identity.
    if (next.command && lastWrite === next.command.request) return status('error')
    // Capture eligibility now. An online signal between launch and the
    // dispatch microtask must never turn an offline edit into a queued write.
    const blocked = next.command && (suspended || (offlineError && !verified))
    pending = {...next, blocked, controller:new AbortController()}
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
    if (job.blocked) return interruptWrite(job)
    if (command) status('saving')
    else if (!verified && !failures) status('connecting')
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
    finish(job,reply,failure)
  }

  function interruptWrite(job) {
    // Only an operation which never reached the transport is known to
    // have failed. Otherwise roll back transient state and re-read.
    const unsent = lastWrite !== job.command.request
    lastWrite = job.command.request
    if (unsent && offlineError) finish(job,{error:offlineError})
    else finish(job,undefined,'offline')
  }

  function finish(job,reply,failure) {
    const {command} = job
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
    if (suspended) return sync()
    const next = task()
    verified = !failure && Boolean(next?.row)
    if (failure && !command && next?.key === job.key) {
      const base=Math.max(1000,interval)
      const delay=retryDelay ? retryDelay(failures,base) : base * 2 ** Math.min(failures,5)
      failures++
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
    if (stopped) return
    suspended = false
    // A sleeping tab can miss the offline event. An explicit check is a
    // revalidation boundary for hosts which opt in to the typed refusal.
    if (offlineError || outbox) verified = false
    drain(false)
    cancelTimer()
    sync()
  }

  function setOnline(value) {
    if (stopped) return
    if (typeof value !== 'boolean') throw new TypeError('Expected a connectivity flag.')
    if (value) return retry()
    suspended = true
    verified = false
    drain(false)
    cancelTimer()
    if (pending && !publishing) {
      const job = pending
      job.controller.abort()
      if (job.command && active(job)) interruptWrite(job)
      else if (pending === job) pending = undefined
    }
    status('offline')
    sync()
  }

  function dispose() {
    if (stopped) return
    stopped = true
    drain(false)
    cancelTimer()
    const flight = pending
    pending = undefined
    flight?.controller.abort()
    // A later adapter may reuse the group. Never replay an interrupted POST.
    if (flight?.command && task()?.key === flight.key) {
      const {request} = flight.command
      if (lastWrite === request || (flight.blocked && !offlineError)) {
        group.request({op:'uncertain',request})
      } else if (offlineError) {
        // A tab can lose its transport before run() gets its turn.
        // Retire the token before a new mount can observe and send it.
        const result = group.request({op:'decline',request,error:offlineError})
        if (!result.ok && task()?.key === flight.key) group.request({op:'uncertain',request})
        else if (!task() && group.value.session.generation === generation) group.refresh(screen,resource)
      }
    }
  }

  return {sync,retry,setOnline,dispose,connection}
}

const record = v => v !== null && typeof v === 'object' && !Array.isArray(v)
function validIntent(intent) {
  const fields = Object.keys(intent).length
  if (intent.action === 'leave') return fields === 2
  if (fields !== 3) return false
  const id = intent.action === 'discard' ? intent.id :
    ['draft','enqueue'].includes(intent.action) && record(intent.draft) ? intent.draft.id : null
  return typeof id === 'string' ? id.length > 0 : Number.isInteger(id) && id >= -2147483648 && id <= 2147483647
}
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
