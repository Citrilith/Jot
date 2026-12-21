import {openModel} from './host/wasm.mjs'
import {mountGroup} from './host/dom.mjs'
import {observeGroup} from './host/wire.mjs'

const byId = id => document.getElementById(id)
const profiles = [...document.querySelectorAll('[data-account]')]
const label = {connecting:'Connecting…',live:'Live',saving:'Saving…',offline:'Reconnecting…',error:'Sync interrupted'}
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
    const owner = current = {token}
    const session = owner.group = mountGroup({fieldday:byId('app')},model,{
      ownModel:true,onResponse:()=>owner.wire?.sync()
    })
    async function receive(path,body,signal) {
      const reply = await http(path,{token,body,signal})
      if (reply && !reply.error && (reply.value?.id !== account ||
          reply.value.organizer !== (account === 'desk'))) throw Error('Wrong account')
      return reply
    }
    owner.wire = observeGroup(session,{
      screen:'fieldday',resource:'live.board',scope:crypto.randomUUID(),layout:'festival-v1',
      read:({after,signal})=>receive(after===null?'/snapshot':'/snapshot?after='+after,undefined,signal),
      write:({request,command,signal})=>receive('/commit',{request,command},signal),
      onStatus:state=>{
        if (current !== owner) return
        byId('status').dataset.state = state
        byId('status').textContent = label[state]
        byId('retry').hidden = state !== 'offline' && state !== 'error'
        byId('logout').disabled = state === 'saving'
      }
    })
    byId('who').textContent = name
    byId('welcome').hidden = true
    byId('workspace').hidden = false
    if (!session.changeSession(true).ok) throw Error('Cannot start session')
    owner.wire.sync()
    remember({account,token,name})
  } catch {
    leave('Fieldday could not connect. Check the local server and try again.')
    model?.close()
  } finally {
    for (const p of profiles) p.disabled = false
  }
}

for (const p of profiles) p.onclick = ()=>join(p.dataset.account)
byId('logout').onclick = ()=>leave()
byId('retry').onclick = ()=>current?.wire.retry()
window.addEventListener('online',()=>current?.wire.retry())
window.addEventListener('pageshow',()=>current?.wire.retry())
let saved
try { saved = JSON.parse(sessionStorage.getItem(storageKey)) } catch {}
if (saved?.token && profiles.some(p=>p.dataset.account===saved.account)) join(saved.account,saved)
