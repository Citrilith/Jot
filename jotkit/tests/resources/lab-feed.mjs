  const accounts = [
    { id:'a', names:['Sam','Alex'], notice:'Maya shared a trail with you.', activity:'Saved Amber Dunes' },
    { id:'b', names:['Bea','Robin'], notice:'Eli joined your walking group.', activity:'Completed Harbor Loop' },
  ]
  let account = 0, alternate = false, plan, held, last, app, retrying = false
  const say = text => { el('report').textContent = text }
  function sync() {
    const active = last.session.active
    const pending = last.reads || []
    const loading = pending.some(q => q.resource === 'account.user')
    el('state').textContent = !active ? 'Signed out' : pending.length ? pending.length + ' pending' : retrying ? 'Refresh failed' : 'Ready'
    el('out').hidden = active
    el('logout').disabled = false
    el('logout').textContent = active ? 'Sign out' : 'Sign in'
    el('switch').disabled = !active
    el('hold').disabled = !held && (!active || loading)
    el('hold').textContent = held ? 'Release reply' : 'Hold reply'
    el('rename').disabled = el('fail').disabled = !active || loading
  }
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  async function load({ method, args }, signal) {
    const person = accounts[account]
    const name = person.names[Number(alternate)]
    const bump = id => { el(id).textContent = Number(el(id).textContent) + 1 }
    switch (method) {
      case 'app/api.getCurrentUser': {
        bump('profileCount')
        const mode = plan
        plan = undefined
        if (mode === 'hold') {
          // Deliberately ignore cancellation here. A reply from an adapter
          // that cannot stop must still be unable to cross account boundaries.
          return new Promise(resolve => {
            held = () => {
              resolve({ value: { id:person.id, name } })
              return signal.aborted
            }
            say('Reply held. Switch accounts before releasing it to test a late response.')
            sync()
          })
        }
        await wait(340)
        if (signal.aborted) return
        if (mode === 'fail') {
          say('This refresh failed. Your profile is still here. Choose “Retry profile” to reconnect.')
          return { error:{ code:'offline', message:'The profile service is offline.' } }
        }
        if (mode === 'rename') say('The new name arrived. Compare the list counts and your note.')
        else if (retrying) say('Profile recovered. Existing lists and edits stayed in place.')
        return { value:{ id:person.id, name } }
      }
      case 'app/api.notifications':
      case 'app/api.activity': {
        if (args[0] !== person.id) throw new Error('Invalid owner')
        const notices = method === 'app/api.notifications'
        bump(notices ? 'noticesCount' : 'activityCount')
        await wait(notices ? 240 : 380)
        return { value:[{ id:'one', title:notices ? person.notice : person.activity }] }
      }
      default: throw new Error('Unknown method')
    }
  }
  app = mount(el('mount'), send, {
    ownModel:true, load,
    onResponse(message, frame) {
      if (!frame.ok) { say('The model rejected this operation.'); return }
      if (!frame.view) return
      if (message.op === 'session') retrying = false
      if (last?.reads?.some(item => item.request === message.request && item.resource === 'account.user'))
        retrying = message.op === 'reject'
      last = frame
      sync()
    },
    onLoadError() { say('The adapter failed. Use Try again in the profile.') },
  })
  function switchTo(active, next) {
    account = next
    plan = undefined
    alternate = false
    app.changeSession(active)
    say(!active ? 'Signed out. The note and account data were cleared.'
      : held ? 'The new session has its own data. Release the old reply when ready.'
      : 'A new session loads the profile first, then both lists together.')
  }
  el('logout').onclick = () => switchTo(!last.session.active, account)
  el('switch').onclick = () => switchTo(true, 1 - account)
  function refresh(mode) {
    plan = mode
    if (mode === 'rename') alternate = !alternate
    app.refresh('account.user')
  }
  el('rename').onclick = () => refresh('rename')
  el('fail').onclick = () => refresh('fail')
  el('hold').onclick = () => {
    if (!held) return refresh('hold')
    const stale = held()
    held = undefined
    say(stale ? 'Old reply ignored. The previous session can no longer update this screen.'
      : 'Reply released to the same session. Your draft stays in place.')
    sync()
  }
  switchTo(true, 0)
