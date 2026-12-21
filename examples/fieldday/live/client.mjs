import {openDrafts} from './draft.mjs'
import {openModel} from './host/wasm.mjs'
import {mountGroup} from './host/dom.mjs'
import {observeGroup} from './host/wire.mjs'

const byId = id => document.getElementById(id)
const profiles = [...document.querySelectorAll('[data-account]')]
const label = {connecting:'Connecting…',live:'Live',saving:'Saving…',offline:'Offline',error:'Sync interrupted'}
const storageKey = 'fieldday:session'
let current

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
      if (path === '/commit' && [400,403,404,409,422,507].includes(response.status)) return {error:result}
      throw Error('Request failed')
    }
    return result
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort',cancel)
  }
}

function leave(message='') {
  const old = current
  current = undefined
  remember(null)
  clearTimeout(old?.expiry)
  old?.drafts?.clear()
  old?.wire?.dispose()
  old?.group?.dispose()
  byId('app').replaceChildren()
  byId('workspace').hidden = true
  byId('welcome').hidden = false
  byId('error').textContent = message
  byId('who').textContent = ''
  document.title = 'Fieldday · Common Ground'
  profiles[0].focus()
  if (!message && old?.token) {
    http('/logout',{token:old.token,body:{}}).catch(()=>{
      if (!current) byId('error').textContent = 'Signed out here. The server could not confirm sign-out.'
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

async function join(account,saved) {
  if (current) return
  for (const p of profiles) p.disabled = true
  byId('error').textContent = ''
  let model
  try {
    const bytes = await fetch('/fieldday.wasm',{redirect:'error'}).then(r=>r.arrayBuffer())
    model = await openModel(bytes)
    const {token,name} = saved || await http('/login',{body:{account}})
    if (!token || !name) throw Error('Missing session')
    const login = saved?.login || crypto.randomUUID()
    const expires = saved?.expires ?? Date.now()+12*3600*1000
    const organizer = account==='desk' || account==='studio'
    const identity={account,token,name,login,expires,paused:organizer && saved?.paused===true}
    const owner = current = {token,online:false,identity}
    owner.expiry = setTimeout(()=>leave('Your session ended. Choose a profile to reconnect.'),Math.max(0,expires-Date.now()))
    let storage
    try { storage = sessionStorage } catch {}
    const drafts = owner.drafts = organizer ? openDrafts(storage,account+':'+login) : null
    let lastProps, previous, queued=false, receipt, submitted, uncertain
    function updateProps() {
      queued=false
      if (owner!==current || !session.value.session.active) return
      const values={connected:owner.online,durable:drafts?.durable??false,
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
        const event=message.op==='screen' ? message.message : null
        if (event?.op==='edit' || event?.op==='press') {
          // Read the value accepted by the Jot model, never arbitrary DOM text.
          const edit=part(view,'draftBack')?.on.press.args[0]
          if (edit) drafts.capture(edit)
          else if (event.op==='press') {
            const discard=part(previous,'discard')?.on.press
            if (discard && discard.event===event.event) drafts.discard(discard.args[0])
          }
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
    byId('who').textContent = name
    byId('welcome').hidden = true
    byId('workspace').hidden = false
    if (!session.changeSession(true).ok) throw Error('Cannot start session')
    if (identity.paused || !navigator.onLine) owner.wire.setOnline(false)
    remember(identity)
    updateProps()
    owner.wire.sync()
  } catch {
    leave('Fieldday could not connect. Check the local server and try again.')
    model?.close()
  } finally {
    for (const p of profiles) p.disabled = false
  }
}

for (const p of profiles) p.onclick = ()=>join(p.dataset.account)
byId('logout').onclick = ()=>leave()
function reconnect() {
  byId('retry').disabled = !navigator.onLine
  current?.wire?.setOnline(navigator.onLine && !current.identity.paused)
}
function pauseSync(paused) {
  if (!current) return
  current.identity.paused=paused
  remember(current.identity)
  reconnect()
}
byId('pause').onclick = ()=>pauseSync(true)
byId('retry').onclick = ()=>pauseSync(false)
window.addEventListener('offline',reconnect)
window.addEventListener('online',reconnect)
window.addEventListener('pageshow',e=>{if (e.persisted) reconnect()})
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/offline-worker.js').catch(()=>{
    byId('error').textContent='Offline reload is unavailable. Keep this tab open while editing.'
  })
}
let saved
try { saved = JSON.parse(sessionStorage.getItem(storageKey)) } catch {}
if (saved?.token && profiles.some(p=>p.dataset.account===saved.account)) {
  if (saved.expires && saved.expires<=Date.now()) leave('Your session ended. Choose a profile to reconnect.')
  else join(saved.account,saved)
}
