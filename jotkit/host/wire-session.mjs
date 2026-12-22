// Opt-in JotWire password sessions for same-origin HTTPS hosts. Only the
// server can issue or read the persistent credential (an HttpOnly cookie).
// The local marker selects an expected identity. Never load a workspace,
// drafts or a queue from it until the server verifies the cookie and the
// host validates the fresh bearer, role, event and lifetime.
const identifier = value => typeof value==='string' && /^[0-9a-f]{48}$/.test(value)

export function browserSessionRequest(path) {
  if (!['/login','/session/resume','/session/forget'].includes(path) ||
      location.protocol!=='https:' || !window.isSecureContext) {
    throw Error('Secure session endpoint required')
  }
  // A no-referrer POST can send Origin: null. The server requires an exact
  // Origin match. Never follow a redirect with this body.
  return {method:'POST',credentials:'same-origin',mode:'same-origin',redirect:'error',
    referrerPolicy:'origin',cache:'no-store',keepalive:path==='/session/forget',
    headers:{'Content-Type':'application/json','X-JotWire-Session':'browser-v1'}}
}

/** post(path, body) uses browserSessionRequest, bounds the response and
 * rejects on failure. Use an application-specific key per service. */
export function createBrowserSession({key,acceptAccount,post,storage=()=>localStorage}) {
  function valid(value) {
    return typeof value?.account==='string' && acceptAccount(value.account) &&
      identifier(value.event) && identifier(value.sessionId) && value.event!==value.sessionId
  }
  function read() {
    try {
      const value=JSON.parse(storage().getItem(key))
      if (valid(value) && Object.keys(value).length===3) return value
    } catch { /* A missing, blocked or corrupt marker cannot authorize access. */ }
    return null
  }
  function matches(expected) {
    const value=read()
    return Boolean(value && expected && value.account===expected.account &&
      value.event===expected.event && value.sessionId===expected.sessionId)
  }
  function clear(expected) {
    if (!matches(expected)) return false
    storage().removeItem(key)
    if (matches(expected)) throw Error('session-storage')
    return true
  }
  // Only opt-in login and forget change the cookie. Sequence the *responses*
  // across tabs too, so a delayed cookie deletion can't erase a new login.
  async function exclusive(operation) {
    const locks=globalThis.navigator?.locks
    return locks ? locks.request(key,async()=>operation()) : operation()
  }
  function login(operation) {
    return exclusive(()=>{
      if (read()) throw Error('session-changed')
      return operation()
    })
  }
  async function forget(expected) {
    // Remove the local opt-in synchronously, even offline. A stale tab must
    // never send a replacement session's cookie to the revocation route.
    let blocked=false
    try { if (!clear(expected)) return }
    catch { blocked=true }
    await exclusive(()=>post('/session/forget',expected))
    if (blocked) throw Error('session-storage')
  }
  async function resume(expected) {
    if (!matches(expected)) throw Error('session-changed')
    return post('/session/resume',expected)
  }
  // Call only after validating the short login, immediately before opening
  // its workspace. A legacy login without a grant stays memory-only.
  function accept(reply,expected=null) {
    if (expected ? !matches(expected) : read()) throw Error('session-changed')
    const {id:account,event,sessionId,resumeSeconds,token}=reply
    if (!expected && sessionId===undefined && resumeSeconds===undefined) return null
    const value={account,event,sessionId}
    if (!valid(value) || token===sessionId || token===event ||
        !Number.isSafeInteger(resumeSeconds) || resumeSeconds<1 || resumeSeconds>2592000 ||
        expected && !matches(value)) throw Error('invalid-grant')
    if (!expected) {
      try { storage().setItem(key,JSON.stringify(value)) }
      catch {
        post('/session/forget',value).catch(()=>{})
        throw Error('session-storage')
      }
    }
    return value
  }
  return {key,read,matches,clear,login,forget,resume,accept}
}
