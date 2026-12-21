// Only organizer form data crosses this boundary. No session model, ticket,
// event handles, identity credentials or raw server response is persisted.
const keys = ['id','version','title','time','place','kind','seats','detail']
const integer = x => Number.isSafeInteger(x) && x >= 0 && x <= 2147483647
const equal = (a,b) => keys.every(k=>a[k]===b[k])

function edit(value) {
  if (!value || !integer(value.id) || !integer(value.version) || !integer(value.seats) ||
      ['title','place','detail','time','kind'].some(k=>typeof value[k]!=='string'||value[k].length>4096)) {
    throw Error('Invalid event draft')
  }
  return Object.fromEntries(keys.map(k=>[k,value[k]]))
}

function revision(row) {
  const base=edit(row.base), local=edit(row.local)
  if (row.id!==base.id || local.id!==base.id || local.version!==base.version) throw Error('Mixed drafts')
  return {id:base.id,base,local}
}

function payload(s) {
  return {kind:s.id===0?'create':'edit',id:s.id,version:s.version,name:'',email:'',
    title:s.title.trim(),place:s.place.trim(),time:s.time,category:s.kind,seats:s.seats,detail:s.detail.trim()}
}

export function openDrafts(storage,scope) {
  const key='fieldday:edits:v1'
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
  function persist() {
    try {
      const raw=JSON.stringify({scope,rows:[...entries.values()],sent})
      if (raw.length>131072) throw Error('Draft budget reached')
      if (entries.size || sent) storage.setItem(key,raw)
      else storage.removeItem(key)
      durable=true
    } catch { durable=false }
  }
  function capture(value) {
    const row=revision(value)
    if (received && equal(row.local,received.local)) return
    if (equal(row.base,row.local)) entries.delete(row.id)
    else entries.set(row.id,row)
    persist()
  }
  function discard(id) {
    entries.delete(id)
    if (sent?.revision.id===id) sent=null
    persist()
  }
  function stage(request,command) {
    const row=entries.get(command.id)
    if (!row) return request
    const expected=payload(row.local)
    if (!Object.keys(expected).every(k=>expected[k]===command[k])) throw Error('Draft changed before submission')
    if (sent && equal(sent.revision.local,row.local)) return sent.request
    sent={request,revision:row}
    received=null
    persist()
    return request
  }
  function finish(request,applied) {
    if (sent?.request!==request) return
    const row=sent.revision
    if (applied && entries.has(row.id) && equal(entries.get(row.id).local,row.local)) {
      entries.delete(row.id)
      received=row
    }
    sent=null
    persist()
  }
  function clear() {
    entries.clear()
    received=null
    sent=null
    persist()
  }
  return {
    capture,discard,stage,finish,clear,
    get saved(){return [...entries.values()]},
    get durable(){return durable},
    get received(){return received},
    get pending(){return sent && {request:sent.request,command:payload(sent.revision.local)}},
  }
}
