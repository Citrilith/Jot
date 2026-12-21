import {observeGroup} from './wire.mjs'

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

export function createWireQueue({model,scope,storage,key,call,draft,observe,onChange,pending}) {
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
    enqueue(draft){change('enqueue',{draft,request:crypto.randomUUID(),pending:pending?.()})},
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

// A manual save is never runnable work. Store only its original draft and
// stable request ID. The Rust policy projects the exact command on restore.
export function createWireSaves({model,scope,store,items=()=>[],draft}) {
  const step=(action,fields)=>queueStep(model,scope,items(),action,{...fields,pending:store.pending})
  return {
    get pending(){ return store.pending ? step('pending').manual : null },
    stage(request,command,row) {
      const {manual}=step('stage',{request,command,draft:row})
      store.stage({request:manual.request,draft:row})
      return manual
    },
    verify(request,reply) {
      return step('verify',{request,reply})
    },
    recover(request,receipt,observed) {
      return step('recover',{request,receipt,observed})
    },
    finish(request,applied) {
      const pending=store.pending
      if (pending?.request!==request) return false
      const {clearDraft}=step('settle',{request,applied,draft:draft(pending.draft)??null})
      return store.finish(request,clearDraft)!==false
    },
  }
}

/**
 * Connect one group observation to a receipt-aware service. The host owns
 * the authenticated call and exclusive storage lease. Forward accepted group
 * responses to sync(message,frame) and dispose before releasing that lease.
 * manual is optional. Its id(command) selects only explicitly tracked writes.
 * Use publishStatus(props?, {error?}) after sync and on local status changes
 * to update a JotScript screen. Only supply an error safe to show the user.
 * Set idType to 'Int' for an integer draft key. String keys stay opaque.
 */
export function connectWire(group, {
  model,scope,storage,key=scope+':sync',call,draft,manual,onChange,
  screen,resource,layout,idType='String',...options
}) {
  if (idType!=='Int' && idType!=='String') throw TypeError('Expected an Int or String JotWire ID.')
  let observed=null, barrier, submitted, uncertain, checking, retrySettlement=false
  function observe(cursor,signal) {
    signal.throwIfAborted()
    if (observed!==null && observed>=cursor) return
    return new Promise((resolve,reject)=>{
      const cancel=()=>finish(signal.reason)
      const timeout=setTimeout(()=>finish(Error('Observation timed out')),10000)
      function finish(error) {
        barrier=null
        clearTimeout(timeout)
        signal.removeEventListener('abort',cancel)
        if (error) reject(error)
        else resolve()
      }
      signal.addEventListener('abort',cancel,{once:true})
      barrier=()=>{ if (observed>=cursor) finish() }
    })
  }
  let deliveryError
  function changed(event) {
    if (event.type==='error' || event.type==='retry') {
      deliveryError={request:event.item.request,message:event.type==='retry'
        ? 'Sync interrupted · Retrying automatically'
        : 'Sync paused · Check device storage and reload'}
    } else if (deliveryError && !outbox.items.some(item=>!item.reason && item.request===deliveryError.request)) {
      deliveryError=undefined
    }
    onChange?.(event)
  }
  const outbox=storage ? createWireQueue({model,scope,storage,key,call,draft,observe,onChange:changed,
    pending:()=>manual?.store.pending}) : undefined
  const saves=manual && createWireSaves({model,scope,store:manual.store,
    items:()=>outbox?.items??[],draft:row=>draft(manual.rowId(row))})

  // Fetch the latest board once and check only the exact pending request.
  // No receipt operation may POST the command to /commit, even after restart.
  async function read({after,signal}) {
    const snapshot=()=>call('/snapshot',undefined,signal)
    // Snapshot first. If a write lands just after a negative receipt,
    // the next conditional poll must still see that new revision.
    const changed=await (after===null || retrySettlement ? snapshot() : call('/snapshot?after='+after,undefined,signal))
    signal.throwIfAborted()
    if (changed===null) return null
    const body=saves?.pending
    checking=undefined
    if (!body) {
      retrySettlement=false
      return changed
    }
    const receipt=await call('/receipt',body,signal)
    signal.throwIfAborted()
    const result=saves.recover(body.request,receipt,changed?.cursor??null)
    if (result.status==='refused') {
      if (!settle(body.request,false,'refused')) throw Error('Could not persist refusal')
    } else if (result.status!=='wait') {
      checking={request:body.request,receipt}
    }
    const board=result.status==='refresh' ? await snapshot() : changed
    signal.throwIfAborted()
    // Do not install an older replica and wait forever on a quiet poll.
    if (checking && saves.recover(body.request,receipt,board?.cursor??null).status!=='done') {
      throw Error('Waiting for the confirmed revision')
    }
    // A previously installed revision does not trigger an update callback
    // when retrying the local file transaction after a storage failure.
    if (checking && after!==null && board.cursor===after && observed===after) confirm()
    return board
  }
  async function write({request,command,signal}) {
    const id=manual?.id(command)
    if (id==null) return call('/commit',{request,command},signal)
    const write=group.value.writes.find(w=>w.resource===resource)
    if (!write) throw Error('Retired command')
    let body
    try {
      const held=outbox?.items.find(item=>item.id===id)
      if (held && !held.reason) throw Error('Save already scheduled')
      const row=draft(id)
      if (!row) throw Error('Check your draft before saving.')
      if (held) outbox.remove(id)
      body=saves.stage(request,command,row)
    } catch (error) {
      // No request has been dispatched. Never show an uncertain result
      // or look up a nonexistent receipt for a local storage failure.
      return {error:{code:'storage',message:error.message || 'Could not stage this save.'}}
    }
    submitted={model:write.request,request:body.request}
    checking=undefined
    const reply=await call('/commit',body,signal)
    signal.throwIfAborted()
    saves.verify(body.request,reply)
    return reply
  }
  function settle(request,applied,status) {
    if (manual.store.pending?.request!==request) return false
    retrySettlement=!saves.finish(request,applied)
    manual.onChange?.(retrySettlement ? 'storage' : status)
    return !retrySettlement
  }
  function confirm() {
    const {request,receipt}=checking
    checking=undefined
    if (manual.store.pending?.request!==request) return
    if (saves.recover(request,receipt,observed).status==='done' && settle(request,true,'settled')) {
      if (uncertain?.request===request) group.acknowledgeWrite(screen,uncertain.model)
      uncertain=null
    }
  }
  function accepted(message) {
    if (submitted && message.request===submitted.model) {
      if (message.op==='uncertain') {
        uncertain=submitted
        submitted=null
      } else if (message.op==='confirm'||message.op==='decline') {
        const {request}=submitted
        submitted=null
        settle(request,message.op==='confirm','settled')
      }
    }
    if (message.op!=='observe' && message.op!=='update') return
    if (message.op==='observe' && message.scope!==watchScope) return
    if (message.op==='update' && message.watch?.scope!==watchScope) return
    observed=message.cursor
    barrier?.()
    if (checking) confirm()
  }
  const watchScope=crypto.randomUUID()
  const wire=observeGroup(group,{...options,screen,resource,layout,scope:watchScope,
    read,write,outbox,retryDelay:(failures,baseMs)=>
      queueStep(model,scope,[],'retry',{failures,baseMs}).delayMs})
  // Project only the queue's public summary. Keep commands, receipts, request
  // IDs and owner credentials outside the model. A status update may itself
  // synchronously invoke onResponse, so deduplicate before sending.
  let published
  function publishStatus(props,{error=''}={}) {
    const current=wire.connection()
    if (!current) return false
    if (props!==undefined && (!props || typeof props!=='object' || Array.isArray(props))) return false
    if (typeof error!=='string' || error.length>1024 || (error && !error.trim())) return false
    const {status,generation}=current
    const revision=group.value.screens?.[screen]?.revision
    if (!Number.isSafeInteger(revision)) return false
    const changes=[], ids=new Set()
    function add(key,state,reason='') {
      if (typeof key!=='string' && !(idType==='Int' && typeof key==='number')) return false
      const id=idType==='Int' ? Number(key) : key
      if (idType==='Int' && (String(id)!==String(key) || !Number.isInteger(id) || id < -2147483648 || id > 2147483647)) return false
      if (ids.has(id)) return false
      ids.add(id)
      changes.push({id,state,reason})
      return true
    }
    for (const item of outbox?.items??[]) {
      if (!add(item.id,item.reason ? 'blocked' : 'queued',item.reason)) return false
    }
    const pending=manual?.store.pending
    if (pending && !add(manual.rowId(pending.draft),'confirming')) return false
    const values={status,changes,error:error || deliveryError?.message || current.error}
    const message={op:'wireStatus',generation,revision,resource,values}
    if (props!==undefined) message.props=props
    const key=JSON.stringify([values,props])
    if (key===published) return true
    const previous=published
    published=key
    let accepted=false
    try {
      const result=group.request({op:'screen',screen,message})
      accepted=result.ok && result.screens?.[screen]?.ok!==false
      return accepted
    } finally {
      if (!accepted && published===key) published=previous
    }
  }
  return {
    ...wire,outbox,publishStatus,
    sync(message,frame) {
      if (message && frame?.ok && wire.connection()) accepted(message)
      wire.sync(message,frame)
    },
    dispose() { outbox?.dispose(); wire.dispose() },
  }
}
