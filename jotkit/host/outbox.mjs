/**
 * Explicit, persistent JotWire writes for an idempotent service. Give one
 * authenticated writer exclusive ownership of an account-specific storage
 * key. Only call setOnline(true) after revalidating that account. The host
 * must verify the receipt for this exact request before returning "done".
 *
 * validate({id,request,command}) must allowlist the command and return true.
 * deliver(item,signal) may throw for a transient failure, return "blocked"
 * with a reason, or "replace" with a fresh request after a safe rebase.
 * Never put authentication material or a complete snapshot in a command.
 */
export function createOutbox({storage,key,validate,deliver,onChange,retryMs=1000}) {
  if (!storage || !['getItem','setItem','removeItem'].every(k=>typeof storage[k]==='function') ||
      typeof key!=='string' || !key || key.length>256 ||
      typeof validate!=='function' || typeof deliver!=='function' ||
      (onChange!==undefined && typeof onChange!=='function') ||
      !Number.isSafeInteger(retryMs) || retryMs<1 || retryMs>30000) {
    throw TypeError('Invalid outbox settings.')
  }
  let online=false, disposed=false, flight, timer, failures=0
  let raw=storage.getItem(key)
  let rows=[]
  if (raw!==null) {
    bound(raw,queueBudget+maxRows*reasonBudget)
    const saved=JSON.parse(raw)
    if (!record(saved) || saved.version!==1 || Object.keys(saved).length!==2 ||
        !Array.isArray(saved.items) || saved.items.length>maxRows) throw Error('Invalid saved outbox.')
    for (const item of saved.items) rows.push(check(item,true))
    encode(rows)
  }

  function check(input,restoring=false) {
    const item=copy(input)
    if (!record(item)) throw TypeError('Invalid outbox item.')
    const {id,request,command,reason}=item
    if (typeof id!=='string' || !/^[a-zA-Z0-9._:/-]{1,128}$/.test(id) ||
        typeof request!=='string' || !/^[a-zA-Z0-9-]{1,128}$/.test(request) ||
        !record(command) || Object.keys(item).length!==(reason===undefined ? 3 : 4) ||
        (reason!==undefined && !(restoring && validReason(reason))) ||
        rows.some(row=>row.request===request)) throw TypeError('Invalid outbox item.')
    const payload=JSON.stringify({id,request,command})
    bound(payload,65536)
    if (validate(JSON.parse(payload))!==true) throw TypeError('Unsupported outbox command.')
    if (restoring && rows.some(row=>row.id===id)) throw Error('Duplicate saved item.')
    return item
  }

  function current() {
    if (disposed) throw Error('Outbox disposed.')
    // Detect a lost lock or externally cleared storage. This is an extra
    // guard, not an atomic replacement for the host's exclusive writer.
    if (storage.getItem(key)!==raw) throw Error('Outbox changed in another context.')
  }

  // Publish in memory only after one atomic storage operation succeeds.
  function save(next) {
    current()
    if (next.length>maxRows) throw RangeError('Outbox is full.')
    const encoded=next.length ? encode(next) : null
    if (encoded===null) storage.removeItem(key)
    else storage.setItem(key,encoded)
    raw=encoded
    rows=next
  }

  function emit(type,item,extra) {
    if (!onChange) return
    const event=item ? {type,item:copy(item),...extra} : {type}
    // UI failures must never be interpreted as transport failures.
    try { onChange(event) }
    catch (error) { queueMicrotask(()=>{ throw error }) }
  }

  function stop() {
    online=false
    clearTimeout(timer)
    timer=undefined
    failures=0
    const old=flight
    flight=undefined
    old?.controller.abort()
  }

  function pump() {
    if (!online || disposed || flight || timer!==undefined) return
    const item=rows.find(row=>row.reason===undefined)
    if (!item) return
    const job=flight={item,controller:new AbortController()}
    queueMicrotask(()=>run(job))
  }

  function delay() {
    timer=setTimeout(()=>{
      timer=undefined
      pump()
    },Math.min(30000,retryMs * 2 ** Math.min(failures++,15)))
  }

  function replace(item,input) {
    const fresh=check(input)
    if (fresh.id!==item.id) throw Error('Cannot change outbox item identity.')
    save(rows.map(row=>row===item ? fresh : row))
  }

  async function run(job) {
    if (flight!==job) return
    const {item,controller}=job
    try {
      emit('sending',item)
      if (flight!==job) return
      current()
      let result
      try {
        result=await deliver(copy(item),controller.signal)
      } catch {
        if (flight!==job) return
        flight=undefined
        delay()
        emit('retry',item)
        return
      }
      if (flight!==job) return
      if (result?.status==='done') {
        save(rows.filter(row=>row!==item))
        failures=0
        emit('done',item,{value:result.value})
      } else if (result?.status==='blocked' && validReason(result.reason)) {
        const blocked={...item,reason:result.reason}
        save(rows.map(row=>row===item ? blocked : row))
        failures=0
        emit('blocked',blocked,{reason:result.reason})
      } else if (result?.status==='replace') {
        replace(item,result.item)
        // One immediate rebase. Throttle repeated races on a hot record.
        if (failures) delay()
        else failures++
        emit('change')
      } else throw Error('Invalid outbox delivery result.')
    } catch (error) {
      // In particular, a quota error after delivery cannot be retried as
      // a transport error. Keep the original durable receipt identity.
      if (flight!==job) return
      stop()
      emit('error',item,{error})
      return
    }
    if (flight===job) flight=undefined
    pump()
  }

  function change(next,removed) {
    // A failed discard must not leave the scheduler free to send that
    // item. Surface the storage failure while retaining the durable copy.
    try { save(next) }
    catch (error) {
      if (next.length<rows.length) stop()
      throw error
    }
    if (removed) {
      const wasOnline=online
      stop()
      online=wasOnline
    }
    emit('change')
    pump()
  }

  return {
    get items(){return rows.map(copy)},
    enqueue(input) {
      const item=check(input)
      if (rows.some(row=>row.id===item.id)) throw Error('Item already queued.')
      change([...rows,item])
    },
    replaceBlocked(input) {
      const item=rows.find(row=>row.id===input?.id && row.reason!==undefined)
      if (!item) throw Error('No such blocked item.')
      replace(item,input)
      emit('change')
      pump()
    },
    remove(id) {
      const next=rows.filter(row=>row.id!==id)
      if (next.length===rows.length) return false
      change(next,flight?.item.id===id || (timer!==undefined && rows.find(row=>!row.reason)?.id===id))
      return true
    },
    clear() { change([],true) },
    setOnline(value) {
      if (disposed) return
      if (typeof value!=='boolean') throw TypeError('Expected a connectivity flag.')
      if (!value) return stop()
      online=true
      pump()
    },
    dispose() {
      disposed=true
      stop()
    },
  }
}

const maxRows=64, maxReason=1024, queueBudget=256*1024
const record=value=>value!==null && typeof value==='object' && !Array.isArray(value)
const validReason=value=>typeof value==='string' && value.trim().length>0 && value.length<=maxReason

// Even a full queue needs room to mark conflicts so other items can proceed.
// JSON may escape each UTF-16 unit as six bytes.
const reasonBudget=',"reason":""'.length+6*maxReason
function encode(items) {
  const raw=JSON.stringify({version:1,items})
  const commands=items.some(row=>row.reason!==undefined)
    ? JSON.stringify({version:1,items:items.map(({id,request,command})=>({id,request,command}))})
    : raw
  bound(commands,queueBudget)
  return raw
}

function bound(raw,max) {
  if (typeof raw!=='string' || raw.length>max || new TextEncoder().encode(raw).byteLength>max) {
    throw RangeError('Outbox data exceeds the storage budget.')
  }
}

// Reject values that would silently change on a JSON round trip. Never
// expose the mutable command kept against a particular request ID.
function copy(value) {
  const encoded=JSON.stringify(value,function(k,v) {
    if (v!==this[k]) throw TypeError('Expected JSON in outbox.')
    if (v===null || typeof v==='string' || typeof v==='boolean' || Number.isFinite(v)) return v
    if (typeof v==='object' && (Array.isArray(v) || Object.getPrototypeOf(v)===Object.prototype ||
        Object.getPrototypeOf(v)===null)) return v
    throw TypeError('Expected JSON in outbox.')
  })
  // Restored items and UI copies may also carry a bounded rejection reason.
  bound(encoded,65536+reasonBudget)
  return JSON.parse(encoded)
}
