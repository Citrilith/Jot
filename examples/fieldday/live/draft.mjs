// Only organizer form data crosses this boundary. No session model, ticket,
// event handles, identity credentials or raw server response is persisted.
const keys = ['id','version','title','time','place','kind','seats','detail']
const integer = x => Number.isSafeInteger(x) && x >= 0 && x <= 2147483647
const equal = (a,b) => keys.every(k=>a[k]===b[k])

export function edit(value) {
  if (!value || !integer(value.id) || !integer(value.version) || !integer(value.seats) ||
      ['title','place','detail','time','kind'].some(k=>typeof value[k]!=='string'||value[k].length>4096)) {
    throw Error('Invalid event draft')
  }
  return Object.fromEntries(keys.map(k=>[k,value[k]]))
}

export function revision(row) {
  const base=edit(row.base), local=edit(row.local)
  if (row.id!==base.id || local.id!==base.id || local.version!==base.version) throw Error('Mixed drafts')
  return {id:base.id,base,local}
}

export function openDrafts(storage,scope,key='fieldday:edits:v1') {
  const entries=new Map()
  let durable=Boolean(storage), sent=null, received=null
  try {
    const raw=storage?.getItem(key)
    if (raw && raw.length<=131072) {
      const saved=JSON.parse(raw)
      if (saved.scope===scope) {
        for (const item of saved.rows) {
          const row=revision(item)
          entries.set(row.id,row)
        }
        if (saved.sent) {
          const {request,revision:row}=saved.sent
          if (typeof request!=='string'||!/^[A-Za-z0-9-]{1,128}$/.test(request)) throw Error('Invalid receipt')
          sent={request,revision:revision(row)}
        }
      }
    }
  } catch { entries.clear(); durable=false }
  // Typing updates memory immediately. Destructive edits and receipt changes
  // take effect only once the device accepts the entire replacement.
  function persist({remove=null,next=sent}={}) {
    if (storage) {
      try {
        const rows=[...entries.values()].filter(row=>row.id!==remove)
        const raw=JSON.stringify({scope,rows,sent:next})
        if (raw.length>131072) throw Error('Draft budget reached')
        if (rows.length || next) storage.setItem(key,raw)
        else storage.removeItem(key)
        durable=true
      } catch {
        durable=false
        return false
      }
    }
    if (remove!==null) entries.delete(remove)
    sent=next
    return true
  }
  function capture(value) {
    const row=revision(value)
    if (received && equal(row.local,received.local)) return
    if (equal(row.base,row.local)) entries.delete(row.id)
    else entries.set(row.id,row)
    persist()
  }
  function discard(id) {
    return persist({remove:id,next:sent?.revision.id===id ? null : sent})
  }
  // The v1 storage adapter only persists the original revision and ID.
  // Rust projects and validates every service command, including on reload.
  function stage({request,draft}) {
    if (!persist({next:{request,revision:draft}})) {
      throw Error('Could not save the request on this device')
    }
    received=null
  }
  // Queued saves have their own receipt per session. A completion must
  // compare against the actual draft, even after an automatic rebase.
  function accept(row,visible=row.id) {
    const current=entries.get(row.id)
    if (current && equal(current.local,row.local) && equal(current.base,row.base)) {
      if (!persist({remove:row.id})) return false
      if (visible===row.id) received=row
    }
    return true
  }
  function finish(request,clearDraft) {
    if (sent?.request!==request) return false
    const row=sent.revision
    if (!persist({remove:clearDraft ? row.id : null,next:null})) return false
    if (clearDraft) received=row
    return true
  }
  function clear() {
    entries.clear()
    received=null
    sent=null
    persist()
  }
  return {
    capture,discard,stage,finish,accept,clear,
    get saved(){return [...entries.values()]},
    get durable(){return durable},
    get received(){return received},
    leaveEditor(){received=null},
    get pending(){return sent && {request:sent.request,draft:sent.revision}},
  }
}

// The offline program is a public list of editable session fields. Do not use
// it as a resource snapshot, an attendance count, or evidence of a login.
export function openProgram(storage,scope) {
  const key=scope+':program'
  let rows=[]
  function project(events) {
    const projected=events.map(edit)
    const ids=new Set()
    for (const row of projected) {
      if (row.id===0 || row.version===0 || ids.has(row.id)) throw Error('Invalid program')
      ids.add(row.id)
    }
    return projected
  }
  try {
    const raw=storage?.getItem(key)
    if (raw && raw.length<=65536) {
      const saved=JSON.parse(raw)
      if (saved.scope===scope) rows=project(saved.events)
    }
  } catch { /* A bad cache must not prevent recovery of pending edits. */ }
  return {
    get events(){return rows},
    update(events) {
      rows=project(events)
      const data=JSON.stringify({scope,events:rows})
      if (!storage || data.length>65536) return false
      try {
        if (storage.getItem(key)!==data) storage.setItem(key,data)
        return true
      } catch { return false }
    },
    clear() {
      rows=[]
      storage?.removeItem(key)
    },
  }
}
