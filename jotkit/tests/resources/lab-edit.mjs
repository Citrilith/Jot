  const grouped = !!el('home')
  const http = document.body.hasAttribute('data-http')
  async function service(path, person, signal, body, reject=false) {
    if (location.hostname !== '127.0.0.1') throw Error('The sample service runs on loopback only.')
    const response = await fetch(path, {
      method:body ? 'PATCH' : 'GET',redirect:'error',credentials:'omit',cache:'no-store',signal,
      headers:{'x-jot-example':person.id,'content-type':'application/json',...(reject?{'x-jot-reject':'1'}:{})},
      body:body?JSON.stringify(body):undefined,
    })
    if (response.ok) return {value:await response.json()}
    if (response.status===409 || response.status===422) return {error:await response.json()}
    throw Error('Example service unavailable.')
  }
  const people = [{ id:'a', name:'Sam' }, { id:'b', name:'Bea' }]
  let account = 0, plan = 'confirm', held, last, app
  const say = text => { el('report').textContent = text }
  const bump = id => { el(id).textContent = Number(el(id).textContent) + 1 }
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  const modes = Array.from(document.querySelectorAll('[data-mode]'))
  function sync() {
    const active = last.session.active
    const pending = last.reads?.length || 0
    const busy = !!last.writes?.length
    el('state').textContent = !active ? 'Signed out' : busy ? 'Saving…' : pending ? 'Loading…' : 'Ready'
    el('out').hidden = active
    el('logout').disabled = false
    el('logout').textContent = active ? 'Sign out' : 'Sign in'
    el('switch').disabled = !active
    el('release').hidden = !held
    for (const b of modes) {
      b.disabled = !active || busy || !!pending || !!held && b.dataset.mode === 'hold'
      b.setAttribute('aria-pressed', String(plan === b.dataset.mode))
    }
  }
  async function load({method, args}, signal) {
    const person = people[account]
    if (method === 'app/api.getCurrentUser') {
      bump('profileCount')
      if (http) return service('/profile',person,signal)
      const value = {...person}
      await wait(260)
      return {value}
    }
    if (['app/api.notifications','app/api.activity'].includes(method) && args[0] === person.id) {
      bump('listsCount')
      if (http) return service(method.endsWith('.activity')?'/activity':'/notifications',person,signal)
      await wait(180)
      return {value:[{id:'1',title:'One item'}]}
    }
    throw new Error('Unknown read')
  }
  async function write({method,args},signal) {
    if (method !== 'app/api.updateUser') throw new Error('Unknown operation')
    const person = people[account]
    const name = args[0].name.replace(/\s+/gu,' ').trim()
    const mode = plan
    plan = 'confirm'
    bump('writeCount')
    sync()
    const reply = http && await service('/profile',person,signal,{name},mode==='reject')
    if (signal.aborted) return {uncertain:true}
    if (reply?.error) return reply
    const taken = !http && (mode === 'reject' || people.some(p=>p!==person && p.name.toLowerCase()===name.toLowerCase()))
    if (!http && (taken || Array.from(name).length < 2 || Array.from(name).length > 64)) {
      await wait(300)
      return {error:{code:'invalid',message: taken
        ? 'That name is taken. Try another.' : 'Enter a name with 2 to 64 characters.'}}
    }
    // Simulate the service accepting before we hear back. Capture a
    // complete value so the delayed reply cannot change with the session.
    if (!http) person.name = name
    const value = http ? reply.value : {...person}
    if (mode === 'hold') {
      await new Promise(resolve => {
        held = {resolve,signal}
        say('The service accepted the save. Edit the field again or switch accounts, then release the reply.')
        sync()
      })
    } else await wait(360)
    return mode === 'lost' ? {uncertain:true} : {value}
  }
  const attach = grouped ? mountGroup : mount
  const roots = grouped ? {profile:el('mount'),home:el('home'),settings:el('settings')} : el('mount')
  app = attach(roots, send, {
    ownModel:true, load, write,
    onResponse(message, frame) {
      if ((frame.screens?.profile ?? frame).error?.code === 'validation') say('Fix the highlighted field. No write was sent.')
      if (frame.error?.code === 'reconcile') say('Wait for the latest profile before saving again.')
      if (!frame.view && !frame.screens) return
      last = frame
      sync()
      if (!frame.ok) return
      if (message.op === 'confirm') {
        say('Saved. The service returned the complete profile. No extra reads were needed.')
      } else if (message.op === 'decline') {
        say('The service declined the change. Your profile and draft are still here. Edit the name and try again.')
      } else if (message.op === 'uncertain') {
        say('The reply was lost. JotKit checks the profile once. It never repeats the save.')
      }
    },
    onLoadError() { say('The service could not load. Try again in the profile.') },
  })
  const instructions = {
    confirm:grouped ? 'Try a personal note on Home. Save a new name and check that your note stays put.' : 'Enter a name and choose Save name. A confirmed save updates the heading immediately.',
    reject:'Save a new name. Look for the error in the form and check that your draft stays put.',
    lost:'Save a new name. The service will lose its reply. Watch the profile read count.',
    hold:'Save a new name. You can keep editing while the reply is on hold.',
  }
  for (const button of modes) button.onclick = () => {
    plan = button.dataset.mode
    say(instructions[plan])
    sync()
  }
  function open(active, next) {
    account = next
    plan = 'confirm'
    app.changeSession(active)
    say(held ? 'Release the old reply. It cannot change the new session.' : active ? instructions.confirm
      : 'Signed out. Private drafts have been cleared.')
  }
  el('logout').onclick = () => open(!last.session.active, account)
  el('switch').onclick = () => open(true, 1 - account)
  el('release').onclick = () => {
    if (!held) return
    const {resolve,signal} = held
    held = undefined
    resolve()
    if (signal.aborted) say('The old reply was ignored. The current session is untouched.')
    sync()
  }
  open(true,0)
