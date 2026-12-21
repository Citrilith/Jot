/**
 * Storage, transport and cancellation for the Rust JotWire outbox.
 * The host holds the exclusive storage lock. The Rust endpoint selects the
 * head, constructs write bodies and decides every durable queue transition.
 */
export function queueStep(model,scope,items,action,fields={}) {
  const result=model({...fields,op:'outbox',scope,items,action})
  if (!result?.ok) throw Error(result?.error || 'Queue operation failed')
  return result
}

// The service sees the exact same command for a receipt and a commit. A
// confirmed race starts over with a fresh snapshot and another receipt.
// Return the final transition *input* so the owner can apply it to the
// latest queue even if other edits arrived while awaiting observation.
export async function exchange(state,signal,{step,call,draft}) {
  const {next,body,needsSnapshot}=state
  const request=next.request
  signal.throwIfAborted()
  const snapshot=needsSnapshot ? await call('/snapshot',undefined,signal) : null
  signal.throwIfAborted()
  const receipt=await call('/receipt',body,signal)
  signal.throwIfAborted()
  const fields={request,snapshot,receipt,draft:draft(next.id),fresh:crypto.randomUUID()}
  const decision=step('receipt',fields)
  if (decision.status!=='send') return {action:'receipt',fields,decision}
  const reply=await call('/commit',body,signal)
  signal.throwIfAborted()
  const committed={request,after:decision.cursor,reply}
  return {action:'commit',fields:committed,decision:step('commit',committed)}
}

export function createWireQueue({model,scope,storage,key,call,draft,observe,onChange}) {
  let raw=storage.getItem(key), active, timer, failures=0, online=false, disposed=false
  let rows=[]
  if (raw!==null) {
    // Bound input before parsing. Rust enforces UTF-8 item and queue budgets.
    if (raw.length>660000) throw Error('Invalid saved outbox')
    const old=JSON.parse(raw)
    if (old?.version!==1 || Object.keys(old).length!==2 || !Array.isArray(old.items)) {
      throw Error('Invalid saved outbox')
    }
    rows=old.items
  }
  let state=queueStep(model,scope,rows,'read')
  function step(action,fields) {
    return queueStep(model,scope,state.items,action,fields)
  }
  function current() {
    if (disposed || storage.getItem(key)!==raw) throw Error('Outbox owner changed')
  }
  function publish(result) {
    current()
    const encoded=result.items.length ? JSON.stringify({version:1,items:result.items}) : null
    if (encoded===null) storage.removeItem(key)
    else storage.setItem(key,encoded)
    raw=encoded
    state=result
  }
  function notify(type,item) {
    try { onChange?.({type,item:item && structuredClone(item)}) }
    catch(error) { queueMicrotask(()=>{ throw error }) }
  }
  function cancel() {
    const job=active
    active=undefined
    clearTimeout(timer)
    timer=undefined
    failures=0
    job?.abort()
  }
  function pump() {
    if (disposed || !online || timer!==undefined || active || !state.next) return
    const job=active=new AbortController()
    queueMicrotask(()=>run(job))
  }
  function retry() {
    const {delayMs}=step('retry',{failures:failures++})
    timer=setTimeout(()=>{ timer=undefined; pump() },delayMs)
  }
  async function run(job) {
    if (active!==job) return
    const item=state.next
    try {
      current()
      notify('sending',item)
      let result
      try {
        const dispatch=async (path,body,signal)=>{
          signal.throwIfAborted()
          current()
          return call(path,body,signal)
        }
        const {action,fields,decision}=await exchange(state,job.signal,{step,call:dispatch,draft})
        if (decision.status==='retry') throw Error('Refresh the published version')
        if (decision.cursor!==undefined) await observe(decision.cursor,job.signal)
        if (active!==job) return
        result=step(action,fields)
      } catch {
        if (active!==job) return
        current()
        active=undefined
        retry()
        notify('retry',item)
        return
      }
      publish(result)
      active=undefined
      if (result.status==='replace') {
        if (failures) retry()
        else failures++
        notify('change',item)
      } else {
        failures=0
        notify(result.status,item)
      }
      pump()
    } catch {
      // A persistence failure after a server commit must leave the old
      // request recoverable. Wait for explicit revalidation before retry.
      online=false
      cancel()
      notify('error',item)
    }
  }
  function change(action,fields) {
    const result=step(action,fields)
    const removed=state.next && state.next.request!==result.next?.request
    try { publish(result) }
    catch(error) {
      if (removed) { online=false; cancel() }
      throw error
    }
    if (removed) cancel()
    notify('change')
    pump()
  }
  return {
    get items(){return structuredClone(state.items)},
    enqueue(draft){change('enqueue',{draft,request:crypto.randomUUID()})},
    remove(id){change('remove',{id})},
    clear(){change('clear')},
    setOnline(value){
      if (disposed) return
      online=value===true
      if (online) pump()
      else cancel()
    },
    dispose(){disposed=true; cancel()},
  }
}
