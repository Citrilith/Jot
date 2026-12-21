// Domain policy for the opt-in JotWire outbox. Neither the board nor login
// credentials belong in the durable editor log. Only session edits go here.
import {edit,revision,payload} from './draft.mjs'

const fields=['title','place','detail','kind','seats','time']
const same=(a,b)=>a.id===b.id && a.version===b.version && fields.every(k=>a[k]===b[k])
const normalized=value=>({...value,title:value.title.trim(),place:value.place.trim(),detail:value.detail.trim()})
const record=(v,keys)=>v && typeof v==='object' && !Array.isArray(v) &&
  Object.keys(v).length===keys.length && keys.every(k=>Object.hasOwn(v,k))
const safeRow=row=>record(row,['id','base','local']) &&
  [row.base,row.local].every(v=>record(v,['id','version',...fields])) &&
  (row.id===0 ? row.base.version===0 : row.base.version>0)
const blocked=reason=>({status:'blocked',reason})

export function intent(scope,row,request=crypto.randomUUID()) {
  return {id:String(row.id),request,command:{scope,original:revision(row),change:revision(row)}}
}

// A recovered command can never choose a route, command kind, owner or role.
export function allowed(scope,{id,command}) {
  try {
    if (!record(command,['scope','original','change']) || command.scope!==scope ||
        !safeRow(command.change) || !safeRow(command.original)) return false
    const original=revision(command.original), change=revision(command.change)
    if (id!==String(original.id) || original.id!==change.id ||
        change.base.version<original.base.version || same(original.base,original.local)) return false
    // Recovery must not convert a modified outbox body into an edit the
    // organizer never asked for. A rebase only carries their own changes.
    if (change.base.version===original.base.version) {
      if (!same(original.base,change.base) || !same(original.local,change.local)) return false
    } else {
      const mine=normalized(original.local)
      if (fields.some(k=>mine[k]===original.base[k]
        ? change.local[k]!==change.base[k]
        : change.local[k]!==mine[k] || (change.base[k]!==original.base[k] && change.base[k]!==mine[k]))) return false
    }
    const {title,place,detail}=normalized(change.local)
    return Boolean(title && place && detail &&
      [1,6,12,24,60,120].includes(change.local.seats) &&
      ['Music','Workshop','Outdoors'].includes(change.local.kind))
  } catch { return false }
}

export function reconcile(item,server) {
  // A previous rebase may already have matched one requested field. A
  // second race on that field must still compare with the user's intent.
  const {base,local}=item.command.original
  if (!server) return blocked('This session is no longer available. Your draft is still here.')
  const latest=edit(server)
  if (latest.id!==base.id || latest.version<=item.command.change.base.version) throw Error('Obsolete snapshot')
  const mine=normalized(local), merged={...latest}
  for (const key of fields) {
    if (mine[key]===base[key]) continue
    if (latest[key]!==base[key] && mine[key]!==latest[key]) {
      return blocked('Two edits overlap. Review the published version and your draft before saving.')
    }
    merged[key]=mine[key]
  }
  // Identical changes on two devices need only one server revision.
  if (same(merged,latest)) return {status:'done'}
  const change={id:latest.id,base:latest,local:merged}
  return {status:'replace',item:{id:item.id,request:crypto.randomUUID(),command:{...item.command,change}}}
}

export async function deliverEdit(item,signal,{call,drafts}) {
  const {original,change}=item.command
  const body={request:item.request,command:payload(change.local)}
  // Read the current version *before* the receipt. If the command was
  // already stale at that point, it cannot be applied after this check.
  const fresh=change.id ? await call('/snapshot',undefined,signal) : null
  signal.throwIfAborted()
  const receipt=await call('/receipt',body,signal)
  signal.throwIfAborted()
  if (receipt?.error) return blocked(receipt.error.message)
  if (typeof receipt?.applied!=='boolean' || !Number.isSafeInteger(receipt.cursor) ||
      receipt.cursor<(fresh?.cursor??1)) throw Error('Invalid receipt')
  if (receipt.applied) return {status:'done',cursor:receipt.cursor}
  const saved=drafts.saved.find(row=>row.id===original.id)
  if (!saved || !same(original.local,saved.local) || !same(original.base,saved.base)) {
    return blocked('This draft changed on this device. Review it before saving.')
  }
  const inspect=snapshot=>{
    const server=snapshot.value.events.find(s=>s.id===change.id)
    if (server?.version===change.base.version) {
      if (!same(edit(server),change.base)) return blocked('The saved version could not be verified. Review your draft.')
      return null
    }
    return {...reconcile(item,server),cursor:snapshot.cursor}
  }
  if (fresh) {
    const next=inspect(fresh)
    if (next) return next
  }
  const result=await call('/commit',body,signal)
  signal.throwIfAborted()
  if (result?.error) {
    if (result.error.code!=='stale-version') return blocked(result.error.message)
    // The authority rejected this request. Never change an uncertain body
    // under its old id, or infer acceptance from a matching field alone.
    const fresh=await call('/snapshot',undefined,signal)
    signal.throwIfAborted()
    const next=inspect(fresh)
    if (!next) throw Error('Stale read')
    return next
  }
  if (!Number.isSafeInteger(result?.cursor) || result.cursor<=receipt.cursor ||
      !Array.isArray(result.value?.events) || !Array.isArray(result.value.tickets) ||
      !result.value.events.some(event=>change.id
        ? event.id===change.id && event.version>change.base.version
        : event.version>0 && event.time===body.command.time && event.title===body.command.title)) {
    throw Error('Invalid commit confirmation')
  }
  return {status:'done',cursor:result.cursor}
}
