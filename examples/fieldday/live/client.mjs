import {createOutbox} from './host/outbox.mjs'
import {allowed,deliverEdit,intent} from './sync.mjs'
import {openDrafts,openProgram} from './draft.mjs'
import {openModel} from './host/wasm.mjs'
import {mountGroup} from './host/dom.mjs'
import {observeGroup} from './host/wire.mjs'

const byId = id => document.getElementById(id)
const profiles = [...document.querySelectorAll('[data-account]')]
const choices = [...document.querySelectorAll('#welcome button')]
const label = {connecting:'Connecting…',live:'Live',saving:'Saving…',offline:'Offline',error:'Sync interrupted'}
const storageKey = 'fieldday:session'
let current
const namespace = 'fieldday:device:v2:'
const validEvent = value=>typeof value==='string' && /^[0-9a-f]{48}$/.test(value)

function localProfiles() {
  for (const account of ['desk','studio']) {
    const button=byId('local-'+account)
    button.hidden=true
    try {
      const prefix=namespace+account+':'
      const keys=Object.keys(localStorage).filter(k=>k.startsWith(prefix) &&
        validEvent(k.slice(prefix.length,prefix.length+48)))
      const key=keys.find(k=>k.endsWith(':edits'))??keys.find(k=>k.endsWith(':program'))
      if (!key) continue
      const event=key.slice(prefix.length,prefix.length+48)
      button.hidden=false
      button.onclick=()=>join(account,{event,name:account==='desk'?'Organizer':'Studio',local:true})
    } catch { /* Private browsing can disable storage. */ }
  }
}

// Keep this lock for the lifetime of the writer. A tab crash releases it.
// Do not emulate mutual exclusion with a read then write of localStorage.
async function device(owner,scope) {
  try {
    if (!navigator.locks) return
    localStorage.getItem(scope)
  } catch { return }
  const acquired=await new Promise((resolve,reject)=>{
    navigator.locks.request(scope,{ifAvailable:true},lock=>{
      resolve(Boolean(lock))
      if (lock) return new Promise(release=>{owner.release=release})
    }).catch(reject)
  })
  if (!acquired) throw Error('writer-busy')
  return localStorage
}

function remember(owner) {
  try {
    if (owner) sessionStorage.setItem(storageKey,JSON.stringify(owner))
    else sessionStorage.removeItem(storageKey)
  } catch { /* Tab storage is optional. */ }
}

async function http(path, {token,body,signal}={}) {
  const controller = new AbortController()
  const cancel = () => controller.abort()
  if (signal?.aborted) cancel()
  signal?.addEventListener('abort',cancel,{once:true})
  const timeout = setTimeout(cancel,8000)
  try {
    const response = await fetch(path,{
      method:body ? 'POST' : 'GET',
      signal:controller.signal, cache:'no-store', credentials:'omit', redirect:'error',
      headers:{...(token && {Authorization:'Bearer '+token}),...(body && {'Content-Type':'application/json'})},
      body:body ? JSON.stringify(body) : undefined
    })
    // Revocation takes precedence over parsing. An empty or non-JSON
    // authentication response must also retire this owner's private view.
    if (response.status === 401 && token && current?.token === token) {
      leave('Your session ended. Choose a profile to reconnect.')
      throw Error('Session ended')
    }
    if (response.status === 204) return null
    const length = Number(response.headers.get('Content-Length'))
    if (!Number.isSafeInteger(length) || length <= 0 || length > 66560 ||
        !response.headers.get('Content-Type')?.startsWith('application/json')) throw Error('Bad response')
    const result = await response.json()
    if (!response.ok) {
      if (['/commit','/receipt'].includes(path) && [400,403,404,409,422,507].includes(response.status)) return {error:result}
      throw Error('Request failed')
    }
    return result
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort',cancel)
  }
}

function leave(message='',preserve=Boolean(message)) {
  const old = current
  current = undefined
  remember(null)
  clearTimeout(old?.expiry)
  if (!preserve && old?.drafts) {
    // Clear the automatic intent before removing its draft. A failed clear
    // must be visible to the organizer, even if sign-out is offline.
    try {
      old.outbox?.clear()
      old.drafts.clear()
      old.program?.clear()
      if (old.outbox && !old.drafts.durable) throw Error()
    } catch { message='Signed out. Device storage could not be cleared. Clear site data on this device.' }
  }
  old?.outbox?.dispose()
  old?.release?.()
  localProfiles()
  old?.wire?.dispose()
  old?.group?.dispose()
  byId('app').replaceChildren()
  byId('workspace').hidden = true
  byId('welcome').hidden = false
  byId('error').textContent = message
  byId('who').textContent = ''
  document.title = 'Fieldday · Common Ground'
  profiles[0].focus()
  if (!preserve && old?.token) {
    http('/logout',{token:old.token,body:{}}).catch(()=>{
      if (!current && !message) byId('error').textContent = 'Signed out here. The server could not confirm sign-out.'
    })
  }
}

function part(node,name) {
  if (node?.attrs?.part===name) return node
  for (const child of node?.children??[]) {
    const result=part(child,name)
    if (result) return result
  }
}

async function join(account,saved,expectedEvent) {
  if (current || profiles[0].disabled) return
  for (const p of choices) p.disabled = true
  byId('error').textContent = ''
  let model,issued
  try {
    const bytes = await fetch('/fieldday.wasm',{redirect:'error'}).then(r=>r.arrayBuffer())
    model = await openModel(bytes)
    const {token,name,event} = saved || await http('/login',{body:{account}})
    if (!saved) issued=token
    const local=Boolean(saved?.local)
    if ((!token && !local) || !name || !validEvent(event)) throw Error('Missing session')
    if (expectedEvent && expectedEvent!==event) {
      throw Error('wrong-event')
    }
    const expires = saved?.expires ?? Date.now()+12*3600*1000
    const organizer = account==='desk' || account==='studio'
    const identity={account,token,name,event,expires,local,paused:organizer && saved?.paused===true}
    const owner = current = {token,online:false,identity}
    owner.expiry = setTimeout(()=>leave('Your session ended. Choose a profile to reconnect.'),Math.max(0,expires-Date.now()))
    const scope=namespace+account+':'+event
    const storage=organizer && await device(owner,scope)
    if (local && !storage) throw Error('Missing storage')
    const drafts=owner.drafts=organizer ? openDrafts(storage,scope,scope+':edits') : null
    const program=owner.program=storage ? openProgram(storage,scope) : null
    const delivery=byId('delivery')
    function report(text='') {
      delivery.textContent=text
      delivery.hidden=!text
    }
    function reportQueue() {
      const items=owner.outbox?.items || []
      const waiting=items.filter(q=>!q.reason).length
      const review=items.length-waiting
      report([waiting && waiting+' waiting to sync',review && review+' to review'].filter(Boolean).join(' · '))
    }
    // Keep the queued editor frozen until Jot has observed the authority's
    // revision. A receipt alone could unlock a stale view for another edit.
    let observed=-1, barrier
    async function deliver(item,signal) {
      const result=await deliverEdit(item,signal,{drafts,call:(path,body,signal)=>
        path==='/receipt' ? http(path,{token,body,signal}) : receive(path,body,signal)})
      signal.throwIfAborted()
      if (result.cursor>observed) await new Promise((resolve,reject)=>{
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
        barrier=()=>{if (observed>=result.cursor) finish()}
      })
      return result
    }
    if (storage) {
      owner.outbox=createOutbox({
        storage,key:scope+':sync',
        validate:item=>allowed(scope,item),
        deliver,
        onChange(e) {
          if (current!==owner) return
          reportQueue()
          if (e.type==='done') {
            const visible=part(previous,'draftBack')?.on.press.args[0]?.id
            drafts.accept(e.item.command.original,visible??null)
            if (!owner.outbox.items.length) report('Changes synced')
          } else if (e.type==='retry') report('Sync interrupted · Retrying automatically')
          else if (e.type==='error') report('Sync paused · Check device storage and reload')
          scheduleProps()
        },
      })
    }
    reportQueue()
    let lastProps, previous, queued=false, receipt, submitted, uncertain
    function updateProps() {
      queued=false
      if (owner!==current || !session.value.session.active) return
      const values={connected:owner.online,durable:Boolean(owner.outbox && drafts.durable),
        deliveries:owner.outbox?.items.map(item=>({id:Number(item.id),reason:item.reason||''}))??[],
        cached:owner.online ? [] : program?.events??[],
        saved:drafts?.saved??[],received:drafts?.received??null}
      const key=JSON.stringify(values)
      if (key===lastProps) return
      lastProps=key
      const revision=session.value.screens.fieldday.revision
      const result=session.request({op:'screen',screen:'fieldday',message:{op:'props',revision,values}})
      if (!result.ok) throw Error('Invalid editor inputs')
    }
    function scheduleProps() {
      if (!queued) {
        queued=true
        queueMicrotask(updateProps)
      }
    }
    function onResponse(message,frame) {
      if (owner!==current) return
      if (frame.ok && drafts) {
        const view=frame.screens.fieldday.view
        if (message.op==='observe' || message.op==='update') {
          if (program && !program.update(message.value.events)) {
            report('Program could not be saved for offline use.')
          }
          observed=message.cursor
          barrier?.()
        }
        const event=message.op==='screen' ? message.message : null
        if (event?.op==='edit' || event?.op==='press') {
          // Read the value accepted by the Jot model, never arbitrary DOM text.
          if (event.op==='edit' && delivery.textContent==='Changes synced') reportQueue()
          const edit=part(view,'draftBack')?.on.press.args[0]
          const pressed=name=>event.op==='press' && part(previous,name)?.on.press?.event===event.event
          const box=owner.outbox
          if (edit) {
            const id=String(edit.id)
            const pending=box?.items.find(item=>item.id===id)
            if (!pending || pending.reason) drafts.capture(edit)
            try {
              if (pending?.reason && (event.op==='edit' || pressed('merge') || pressed('latest'))) box.remove(id)
              if (pressed('saveOffline') && !owner.online && box && drafts.durable && !pending) {
                const prior=drafts.pending
                if (prior && prior.command.id===edit.id) {
                  report('Reconnect to check the previous save before scheduling another.')
                } else {
                  box.enqueue(intent(scope,edit))
                }
              }
            } catch { report('Could not schedule sync. Check device storage and reconnect to save manually.') }
          } else if (pressed('discard')) {
            const id=part(previous,'discard').on.press.args[0]
            try {
              box?.remove(String(id))
              drafts.discard(id)
            } catch { report('Could not remove the saved draft. Check device storage.') }
          }
          if (!edit) drafts.leaveEditor()
          scheduleProps()
        }
        // The runtime token identifies this exact continuation. A later
        // pause or check-in must never settle an unanswered editor request.
        if (submitted && message.request===submitted.model) {
          if (message.op==='uncertain') {
            uncertain=submitted
            submitted=null
          } else if (message.op==='confirm' || message.op==='decline') {
            drafts.finish(submitted.request,message.op==='confirm')
            submitted=null
            scheduleProps()
          }
        }
        if (receipt && (message.op==='observe'||message.op==='update') && message.cursor>=receipt.cursor) {
          if (uncertain?.request===receipt.request) session.acknowledgeWrite('fieldday',uncertain.model)
          uncertain=null
          drafts.finish(receipt.request,true)
          receipt=null
          submitted=null
          scheduleProps()
        }
        previous=view
      }
      owner.wire?.sync()
    }
    const session = owner.group = mountGroup({fieldday:byId('app')},model,{
      ownModel:true,onResponse
    })
    async function receive(path,body,signal) {
      const reply = await http(path,{token,body,signal})
      if (reply && !reply.error && (reply.value?.id !== account ||
          reply.value.organizer !== organizer)) throw Error('Wrong account')
      return reply
    }
    owner.wire = observeGroup(session,{
      screen:'fieldday',resource:'live.board',scope:crypto.randomUUID(),layout:'festival-v1',
      outbox:token ? owner.outbox : undefined,
      offlineError:{code:'offline',message:'Reconnect and check the latest version before saving.'},
      async read({after,signal}) {
        // A lost response is not a refusal. Verify the original command
        // without submitting it a second time, then read the current board.
        const pending=drafts?.pending
        const snapshot=()=>receive(after===null?'/snapshot':'/snapshot?after='+after,undefined,signal)
        // Do not send the pending payload again on every quiet poll.
        const changed=after===null ? undefined : await snapshot()
        if (changed===null) return null
        if (pending) {
          const answer=await http('/receipt',{token,body:pending,signal})
          if (signal.aborted || owner!==current) throw Error('Expired read')
          if (answer?.error) {
            drafts.finish(pending.request,false)
            receipt=null
            report('A previous save could not be verified. Check your draft.')
            scheduleProps()
            return changed ?? snapshot()
          }
          if (typeof answer?.applied!=='boolean'||!Number.isSafeInteger(answer.cursor)) throw Error('Invalid receipt')
          receipt=answer.applied?{request:pending.request,cursor:answer.cursor}:null
        }
        // A write might have committed between the head check and the receipt.
        if (changed && receipt && changed.cursor<receipt.cursor) return receive('/snapshot',undefined,signal)
        return changed ?? snapshot()
      },
      write({request,command,signal}) {
        if (drafts && ['create','edit'].includes(command.kind)) {
          const write=session.value.writes.find(w=>w.resource==='live.board')
          if (!write) throw Error('Retired command')
          const deferred=owner.outbox?.items.find(item=>item.id===String(command.id))
          if (deferred && !deferred.reason) throw Error('Save already scheduled')
          if (deferred) owner.outbox.remove(deferred.id)
          request=drafts.stage(request,command)
          submitted={model:write.request,request}
        }
        return receive('/commit',{request,command},signal)
      },
      onStatus:state=>{
        if (current !== owner) return
        owner.online=state==='live' || state==='saving'
        scheduleProps()
        byId('status').dataset.state = state
        byId('status').textContent = label[state]
        byId('pause').hidden = !organizer || state!=='live'
        byId('retry').hidden = state !== 'offline' && state !== 'error'
        byId('retry').disabled = !navigator.onLine
        byId('logout').disabled = state === 'saving'
      }
    })
    byId('retry').textContent = local ? 'Sign in as '+name : 'Reconnect'
    byId('who').textContent = name
    byId('welcome').hidden = true
    byId('workspace').hidden = false
    if (!session.changeSession(true).ok) throw Error('Cannot start session')
    if (local || identity.paused || !navigator.onLine) owner.wire.setOnline(false)
    remember(identity)
    updateProps()
    owner.wire.sync()
  } catch (e) {
    if (issued) http('/logout',{token:issued,body:{}}).catch(()=>{})
    leave(e.message==='writer-busy' ? 'This organizer is already editing in another tab. Use that tab or close it first.'
      : e.message==='wrong-event' ? 'The event changed. Your previous drafts remain on this device.'
      : 'Fieldday could not connect. Check the local server and device storage, then try again.')
    model?.close()
  } finally {
    for (const p of choices) p.disabled = false
  }
}

for (const p of profiles) p.onclick = ()=>join(p.dataset.account)
byId('logout').onclick = ()=>{
  if (current?.outbox?.items.some(row=>!row.reason) &&
      !confirm('Sign out and remove unsynced changes and drafts from this device? Changes already sent may still publish.')) return
  leave()
}
function reconnect() {
  byId('retry').disabled = !navigator.onLine
  if (current?.token) current.wire?.setOnline(navigator.onLine && !current.identity.paused)
}
function pauseSync(paused) {
  if (!current) return
  current.identity.paused=paused
  remember(current.identity)
  reconnect()
}
byId('pause').onclick = ()=>pauseSync(true)
byId('retry').onclick = ()=>{
  if (!current?.identity.local) return pauseSync(false)
  if (!current.drafts?.durable) {
    byId('delivery').hidden=false
    byId('delivery').textContent='Cannot sign in safely. Copy your unsaved edits or free up device storage first.'
    return
  }
  const {account,event}=current.identity
  leave('',true)
  join(account,null,event)
}
window.addEventListener('offline',reconnect)
window.addEventListener('online',reconnect)
window.addEventListener('pageshow',e=>{if (e.persisted) reconnect()})
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/offline-worker.js').catch(()=>{
    byId('error').textContent='Offline reload is unavailable. Keep this tab open while editing.'
  })
}
localProfiles()
let saved
try { saved = JSON.parse(sessionStorage.getItem(storageKey)) } catch {}
if ((saved?.token || saved?.local) && profiles.some(p=>p.dataset.account===saved.account)) {
  if (saved.expires && saved.expires<=Date.now()) leave('Your session ended. Choose a profile to reconnect.')
  else join(saved.account,saved)
}
