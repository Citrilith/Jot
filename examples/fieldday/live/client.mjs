import {connectWire} from './host/wire-queue.mjs'
import {browserSessionRequest,createBrowserSession} from './host/wire-session.mjs'
import {openDrafts,openProgram,revision} from './draft.mjs'
import {openModel} from './host/wasm.mjs'
import {mountGroup} from './host/dom.mjs'

const byId = id => document.getElementById(id)
const profiles = [...document.querySelectorAll('[data-account]')]
const demo = location.protocol==='http:' && location.hostname==='127.0.0.1'
const label = {connecting:'Connecting…',live:'Live',saving:'Saving…',offline:'Offline',error:'Sync interrupted'}
const storageKey = 'fieldday:session'
let current, joining=false, pageGeneration=0
// Browser storage is already origin-specific. Keep authenticated drafts
// separate from legacy demo data even when upgrading an existing origin.
const namespace = demo ? 'fieldday:device:v2:' : 'fieldday:password:v1:'
const validEvent = value=>typeof value==='string' && /^[0-9a-f]{48}$/.test(value)
const expired = demo ? 'Your session ended. Choose a profile to reconnect.' : 'Your session ended. Sign in again to continue.'
const sessions = createBrowserSession({
  key:'fieldday:remember:v1',
  acceptAccount:account=>profiles.some(p=>p.dataset.account===account),
  post:(path,body)=>http(path,{body,persistent:true})
})
const changed = 'Your saved sign-in changed in another tab.'

function checkExpiry() {
  if (!current) return
  if (current.marker && !sessions.matches(current.marker)) return retire(current,changed)
  clearTimeout(current.expiry)
  const remaining = Math.min(current.identity.expires,current.idleUntil) - Date.now()
  if (!Number.isFinite(remaining) || remaining <= 0) leave(expired)
  else current.expiry = setTimeout(checkExpiry,remaining)
}

function localProfiles() {
  if (!demo) return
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
    if (demo && owner) sessionStorage.setItem(storageKey,JSON.stringify(owner))
    else sessionStorage.removeItem(storageKey)
  } catch { /* Tab storage is optional. */ }
}

async function http(path, {token,body,signal,persistent=false}={}) {
  const sent = Date.now()
  const controller = new AbortController()
  const cancel = () => controller.abort()
  if (signal?.aborted) cancel()
  signal?.addEventListener('abort',cancel,{once:true})
  const timeout = setTimeout(cancel,8000)
  try {
    const response = await fetch(new URL(path,location.origin),{
      method:body ? 'POST' : 'GET',
      signal:controller.signal, cache:'no-store', credentials:'omit', redirect:'error', mode:'same-origin',
      referrerPolicy:'no-referrer', keepalive:path==='/logout',
      headers:{...(token && {Authorization:'Bearer '+token}),...(body && {'Content-Type':'application/json'})},
      ...(persistent && browserSessionRequest(path)),
      body:body ? JSON.stringify(body) : undefined
    })
    // Revocation takes precedence over parsing. An empty or non-JSON
    // authentication response must also retire this owner's private view.
    if (response.status === 401 && token && current?.token === token) {
      leave(expired)
      throw Error('Session ended')
    }
    if (path==='/session/resume' && [400,401,403,404,410].includes(response.status)) throw Error('invalid-grant')
    if (!demo && ['/login','/session/resume'].includes(path)) {
      if ([400,401,403].includes(response.status)) throw Error('credentials')
      if (response.status===429) throw Error('rate-limit')
    }
    // A background poll, even one containing new changes, is not user
    // activity. Match the server's idle deadline without extending its cap.
    if (!demo && response.ok && token && current?.token===token &&
        ['/snapshot','/commit','/receipt'].includes(path)) {
      current.idleUntil = Math.max(current.idleUntil,sent + current.idleMs)
      checkExpiry()
    }
    if (response.status === 204 || path==='/logout' && response.status===401) return null
    if (path==='/session/forget') throw Error('Sign-out not confirmed')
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

function showSignIn() {
  const marker=sessions.read()
  byId('credentials').hidden=Boolean(marker)
  byId('saved-sign-in').hidden=!marker
  if (marker) {
    const resume=byId('resume-session')
    resume.textContent='Continue as '+marker.account
    resume.onclick=()=>join(marker.account,null,marker.event,null,{restore:marker})
    byId('forget-session').onclick=()=>{
      byId('error').textContent=''
      forget(marker)
      showSignIn()
      byId('account').focus()
    }
  }
  return marker
}

function forget(marker) {
  sessions.forget(marker).catch(()=>{
    if (current || joining) return
    if (sessions.matches(marker)) {
      byId('error').textContent='The saved sign-in could not be removed. Clear site data on this device.'
    } else if (!sessions.read() && !byId('error').textContent) {
      byId('error').textContent='Signed out here. The server could not confirm sign-out.'
    }
  })
}

function leave(message='',preserve=Boolean(message)) {
  const old = current
  current = undefined
  remember(null)
  clearTimeout(old?.expiry)
  if (!preserve && old?.marker) forget(old.marker)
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
  old?.wire?.dispose()
  old?.release?.()
  localProfiles()
  old?.group?.dispose()
  byId('app').replaceChildren()
  byId('workspace').hidden = true
  byId('welcome').hidden = false
  byId('error').textContent = message
  byId('who').textContent = ''
  document.title = 'Fieldday · Common Ground'
  if (demo) profiles[0].focus()
  else {
    byId('credentials').reset()
    byId(showSignIn() ? 'resume-session' : 'account').focus()
  }
  if (!preserve && old?.token) {
    http('/logout',{token:old.token,body:{}}).catch(()=>{
      if (!current && !message) byId('error').textContent = 'Signed out here. The server could not confirm sign-out.'
    })
  }
}

// Retire only the owner that made the request. A late reply must never
// revoke a replacement session or clear unpublished local work.
function retire(owner,message='') {
  if (!owner || current!==owner) return
  leave(message,true)
  if (owner.token) http('/logout',{token:owner.token,body:{}}).catch(()=>{})
}

async function join(account,saved,expectedEvent,password,{restore,persistent=false}={}) {
  if (current || joining || !demo && (saved || !(password || restore) || !byId('credentials'))) return
  const generation=pageGeneration
  joining=true
  const choices=document.querySelectorAll('#welcome button, #welcome input')
  for (const p of choices) p.disabled = true
  if (!demo) byId('sign-in').textContent='Signing in…'
  if (restore) byId('resume-session').textContent='Signing in…'
  byId('error').textContent = ''
  let model,issued
  try {
    const bytes = await fetch('/fieldday.wasm',{redirect:'error',credentials:'omit',mode:'same-origin',
      signal:AbortSignal.timeout(15000)}).then(r=>r.arrayBuffer())
    model = await openModel(bytes)
    if (generation!==pageGeneration) return model.close()
    const organizer = account==='desk' || account==='studio'
    const started=Date.now()
    const reply = saved || (restore ? await sessions.resume(restore) :
      await http('/login',{body:demo ? {account} : {account,password},persistent}))
    password=undefined
    const {id,organizer:role,token,name,event}=reply
    if (!saved) {
      if (!validEvent(token)) throw Error('Invalid session')
      issued=token
      if (id!==account || role!==organizer) throw Error(restore ? 'invalid-grant' : 'Unexpected login identity')
    }
    if (generation!==pageGeneration) throw Error('Page closed')
    const local=Boolean(saved?.local)
    if ((!token && !local) || typeof name!=='string' || !name || !validEvent(event) || token===event) throw Error('Missing session')
    if (expectedEvent && expectedEvent!==event) {
      throw Error('wrong-event')
    }
    const {expiresInSeconds,idleSeconds}=reply
    if (!demo && (!Number.isSafeInteger(expiresInSeconds) || expiresInSeconds<=0 || expiresInSeconds>43200 ||
        !Number.isSafeInteger(idleSeconds) || idleSeconds<=0 || idleSeconds>1800 || idleSeconds>expiresInSeconds)) {
      throw Error('Invalid lifetime')
    }
    const expires = saved?.expires ?? started+(demo ? 43200 : expiresInSeconds)*1000
    const identity={account,token,name,event,expires,local,paused:organizer && saved?.paused===true}
    const idleMs=demo ? Infinity : idleSeconds*1000
    const owner = current = {token,online:false,identity,idleMs,idleUntil:started+idleMs}
    const scope=namespace+account+':'+event
    const storage=organizer && await device(owner,scope)
    if (owner!==current || generation!==pageGeneration) {
      owner.release?.()
      return model.close()
    }
    if (Math.min(expires,owner.idleUntil)<=Date.now()) throw Error('Expired')
    if (restore || persistent) owner.marker=sessions.accept(reply,restore)
    checkExpiry()
    if (local && !storage) throw Error('Missing storage')
    const drafts=owner.drafts=organizer ? openDrafts(storage,scope,scope+':edits') : null
    const program=owner.program=storage ? openProgram(storage,scope) : null
    const delivery=byId('delivery')
    let issue
    function report(text='') {
      delivery.textContent=text
      delivery.hidden=!text
    }
    function reportError(source,message) {
      if (message) {
        issue={source,message}
        report(message)
      } else if (issue?.source===source) {
        issue=undefined
        reportQueue()
      } else return
      scheduleProps()
    }
    function reportQueue() {
      const items=owner.outbox?.items || []
      const waiting=items.filter(q=>!q.reason).length
      const review=items.length-waiting
      report([persistent && !owner.marker && 'Saved sign-in unavailable. You’ll need to sign in again next time.',
        waiting && waiting+' waiting to sync',review && review+' to review'].filter(Boolean).join(' · '))
    }
    let visible=null, queued=false
    function updateProps() {
      queued=false
      if (owner!==current || !owner.wire || !session.value.session.active) return
      const props={durable:Boolean(owner.outbox && drafts.durable),
        cached:owner.online ? [] : program?.events??[],
        saved:drafts?.saved??[],received:drafts?.received??null}
      if (!owner.wire.publishStatus(props,{error:issue?.message})) throw Error('Invalid editor inputs')
    }
    function scheduleProps() {
      if (!queued) {
        queued=true
        queueMicrotask(updateProps)
      }
    }
    function leaveEditor() {
      visible=null
      drafts.leaveEditor()
    }
    function onIntent({action,draft,id}) {
      if (owner!==current || !drafts) return
      const box=owner.outbox
      try {
        if (action==='leave') return leaveEditor()
        if (action==='discard') {
          if (id!==visible) throw Error('Inactive editor')
          try {
            if (box?.items.some(item=>item.id===String(id))) box.remove(String(id))
            if (!drafts.discard(id)) throw Error('Storage unavailable')
            reportError('editor')
          } finally { leaveEditor() }
          return
        }
        const row=revision(draft)
        const key=String(row.id)
        const pending=box?.items.find(item=>item.id===key)
        const saved=drafts.saved.find(item=>item.id===row.id)
        const unchanged=JSON.stringify(saved)===JSON.stringify(row)
        if (action==='draft') {
          visible=row.id
          if (pending && !pending.reason) return
          if (pending && !unchanged) box.remove(key)
          // Simply reopening a draft does not retry a failed queue write.
          if (!unchanged || !drafts.durable) {
            drafts.capture(row)
            reportError('editor',box && !drafts.durable ? 'Could not save your draft. Check device storage.' : '')
          }
          if (delivery.textContent==='Changes synced') reportQueue()
        } else if (action==='enqueue') {
          if (visible!==row.id || !unchanged || owner.online || !box || !drafts.durable || pending) {
            throw Error('Unavailable editor')
          }
          box.enqueue(row)
          reportError('editor')
        }
      } catch (error) {
        if (action==='discard') reportError('editor','Could not remove the saved draft. Check device storage.')
        else if (action==='draft') reportError('editor','Could not save your draft. Check device storage.')
        else reportError('editor',error.message==='Save already scheduled'
          ? 'Reconnect to check the previous save before scheduling another.'
          : 'Could not schedule sync. Check device storage and reconnect to save manually.')
      } finally { scheduleProps() }
    }
    function onResponse(message,frame) {
      if (owner!==current) return
      if (frame.ok && drafts) {
        if ((message.op==='observe' || message.op==='update') && program) {
          reportError('cache',program.update(message.value.events) ? '' : 'Program could not be saved for offline use.')
        }
      }
      owner.wire?.sync(message,frame)
      if (frame.ok && drafts && message.op==='confirm') leaveEditor()
    }
    const session = owner.group = mountGroup({fieldday:byId('app')},model,{
      ownModel:true,onResponse
    })
    async function receive(path,body,signal) {
      const reply = await http(path,{token,body,signal})
      if (reply!==null && !(path==='/commit' && reply.error) &&
          (reply.value?.id!==account || reply.value?.organizer!==organizer)) {
        retire(owner,'Your account or access changed. Sign in again to continue.')
        throw Error('Wrong account')
      }
      return reply
    }
    owner.wire = connectWire(session,{
      model,scope,storage,onIntent,screen:'fieldday',resource:'live.board',layout:'festival-v1',idType:'Int',
      call:(path,body,signal)=>path==='/receipt'
        ? http(path,{token,body,signal}) : receive(path,body,signal),
      draft:id=>drafts.saved.find(row=>String(row.id)===id)??null,
      manual:drafts && {
        store:drafts,
        id:command=>['create','edit'].includes(command.kind) ? String(command.id) : null,
        rowId:row=>String(row.id),
        onChange(status) {
          if (status==='refused') reportError('manual','A previous save could not be verified. Check your draft.')
          else if (status==='storage') reportError('manual','Check device storage. Save confirmation is still pending.')
          else reportError('manual')
          scheduleProps()
        },
      },
      onChange(e) {
        if (current!==owner) return
        reportQueue()
        if (e.type==='done') {
          if (!drafts.accept(e.item.command.original,visible)) {
            reportError('editor','Changes synced, but the draft could not be removed. Check device storage.')
          } else if (!owner.outbox.items.length) report('Changes synced')
        } else if (e.type==='retry') report('Sync interrupted · Retrying automatically')
        else if (e.type==='error') report('Sync paused · Check device storage and reload')
        scheduleProps()
      },
      offlineError:{code:'offline',message:'Reconnect and check the latest version before saving.'},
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
    owner.outbox=owner.wire.outbox
    reportQueue()
    byId('retry').textContent = local ? 'Sign in as '+name : 'Reconnect'
    byId('who').textContent = name
    byId('welcome').hidden = true
    byId('workspace').hidden = false
    if (!session.changeSession(true).ok) throw Error('Cannot start session')
    if (local || identity.paused || !navigator.onLine) owner.wire.setOnline(false)
    remember(identity)
    owner.wire.sync()
    updateProps()
  } catch (e) {
    if (issued) http('/logout',{token:issued,body:{}}).catch(()=>{})
    if (restore && ['invalid-grant','wrong-event'].includes(e.message)) {
      try { sessions.clear(restore) } catch { /* A rejected marker cannot open the workspace. */ }
    }
    leave(e.message==='writer-busy' ? 'This organizer is already editing in another tab. Use that tab or close it first.'
      : e.message==='session-changed' ? changed
      : e.message==='session-storage' ? 'Could not save this sign-in. Allow storage or sign in without remembering this device.'
      : e.message==='invalid-grant' ? expired
      : e.message==='wrong-event' ? 'The event changed. Your previous drafts remain on this device.'
      : e.message==='credentials' ? 'Check your account and password and try again.'
      : e.message==='rate-limit' ? 'Too many sign-in attempts. Wait a few minutes and try again.'
      : !demo ? 'Could not sign in. Check your connection and try again.'
      : 'Fieldday could not connect. Check the local server and device storage, then try again.')
    model?.close()
  } finally {
    password=undefined
    joining=false
    for (const p of choices) p.disabled = false
    if (!demo) {
      byId('sign-in').textContent='Sign in'
      if (!current && generation===pageGeneration && !showSignIn()) {
        byId('account').value=account
        byId('password').focus()
      }
    }
  }
}

byId('logout').onclick = ()=>{
  if ((current?.drafts?.saved.length || current?.drafts?.pending || current?.outbox?.items.length) &&
      !confirm('Sign out and remove unsynced changes and drafts from this device? Changes already sent may still publish.')) return
  leave()
}
function reconnect() {
  checkExpiry()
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
window.addEventListener('pageshow',e=>{
  if (!e.persisted) return
  reconnect()
  if (!demo && !current && !joining && byId('credentials') && showSignIn()) byId('resume-session').click()
})
document.addEventListener('visibilitychange',checkExpiry)

function openDemo() {
  byId('mode').textContent='Shared demo'
  byId('demo').hidden=false
  for (const p of profiles) p.onclick = ()=>join(p.dataset.account)
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/offline-worker.js').catch(()=>{
      byId('error').textContent='Offline reload is unavailable. Keep this tab open while editing.'
    })
  }
  localProfiles()
  let saved
  try { saved = JSON.parse(sessionStorage.getItem(storageKey)) } catch {}
  if ((saved?.token || saved?.local) && profiles.some(p=>p.dataset.account===saved.account)) {
    if (saved.expires && saved.expires<=Date.now()) leave(expired)
    else join(saved.account,saved)
  }
}

async function openSignIn() {
  const retry=byId('check-access')
  retry.hidden=true
  byId('error').textContent=''
  byId('mode').textContent='Connecting…'
  try {
    if ((await http('/auth-mode'))?.mode!=='password-v1') throw Error('Unsupported service')
  } catch {
    byId('mode').textContent='Unavailable'
    byId('error').textContent='Could not verify the sign-in service. Check your connection and try again.'
    retry.hidden=false
    retry.onclick=openSignIn
    return
  }
  byId('mode').textContent='Account access'
  byId('login-template').replaceWith(byId('login-template').content.cloneNode(true))
  window.addEventListener('storage',e=>{
    if (e.key!==sessions.key && e.key!==null) return
    if (current) checkExpiry()
    else if (!joining) {
      byId('credentials').reset()
      showSignIn()
    }
  })
  byId('credentials').onsubmit=event=>{
    event.preventDefault()
    const account=byId('account').value.trim().toLowerCase()
    const password=byId('password').value
    byId('password').value=''
    // Count Unicode scalars as the service does. Never truncate a password.
    const length=password.length>256 ? Infinity : [...password].length
    if (!profiles.some(p=>p.dataset.account===account) ||
        length<15 || length>128 || /[\ud800-\udfff]/u.test(password)) {
      byId('error').textContent='Check your account and password and try again.'
      byId('password').focus()
      return
    }
    if (!byId('remember').checked) return join(account,null,null,password)
    const generation=pageGeneration
    sessions.login(()=>{
      if (generation===pageGeneration) return join(account,null,null,password,{persistent:true})
    }).catch(error=>{
      if (current || joining || generation!==pageGeneration) return
      showSignIn()
      byId('error').textContent=error.message==='session-changed' ? changed
        : 'Could not save this sign-in. Try again without remembering this device.'
    })
  }
  window.addEventListener('pagehide',()=>{
    pageGeneration++
    byId('credentials').reset()
    retire(current)
  })
  if (showSignIn()) byId('resume-session').click()
}

if (demo) openDemo()
else {
  remember(null)
  byId('welcome').classList.add('password')
  if (location.protocol==='https:' && window.isSecureContext) openSignIn()
  else {
    byId('mode').textContent='Unavailable'
    byId('error').textContent='Use the HTTPS address provided by your event organizer.'
  }
}
