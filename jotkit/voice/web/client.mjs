// One compiled Jot screen, fed by either the local Wasm room or the Mac.
const $ = id => document.getElementById(id)
systemTheme()
const from64 = value => Uint8Array.from(atob(value), c => c.charCodeAt(0))
const localFile = location.protocol === 'file:'
const offline = localFile ? await openModel(from64('%%DEMO_WASM%%')) : null
const send = await openModel(bytes)
let ws, frame, online = false, live = false, code = '', retry, paused = false
let nextDelay = 800
const screen = mount($('surface'), send, { onEffect(effect) {
  if (effect.action !== 'server.post') return
  const [name, rev, block, row] = effect.args
  if (rev !== frame?.screen.revision) return
  if (name === '/tap') change({ op: 'tap', block, row })
  if (name === '/undo') change({ op: 'undo' })
  if (name === '/clear') change({ op: 'clear' })
}})

function info(text) {
  $('message').textContent = text
}

function signal(text, ok = false) {
  $('signal').textContent = text
  $('signal').dataset.ok = String(ok)
}

function controls() {
  for (const element of document.querySelectorAll('[data-ask]')) element.disabled = !online
  $('suggestions').hidden = live
  $('draft').disabled = !online
  $('submit').disabled = !online || !$('draft').value.trim()
  $('draft').placeholder = live ? 'Ask for a screen' : 'Try “Add item ice”'
  $('mode').textContent = live ? 'Soniox' : 'Demo'
  voiceControls()
}

function write(obj) {
  if (offline) {
    const response = offline(obj)
    queueMicrotask(() => receive(response))
    return true
  }
  if (ws?.readyState !== WebSocket.OPEN) return false
  ws.send(JSON.stringify(obj))
  return true
}

function change(action) {
  if (!online || !frame) return false
  return write({ type:'change', request:{ session:frame.session, revision:frame.screen.revision, action } })
}

function show(next) {
  if (next?.version !== 1 || !next.session || !Number.isSafeInteger(next.screen?.revision)) {
    throw Error('Invalid frame')
  }
  if (next.session === frame?.session && next.screen.revision < frame.screen.revision) return
  if (!screen.replaceProps(next.screen).ok) throw Error('Incompatible screen')
  frame = next
  online = true
  nextDelay = 800
  $('pair').hidden = true
  signal(offline ? 'Offline demo' : 'Connected', true)
  controls()
  info(next.reply)
}

function receive(msg) {
  switch (msg.type) {
    case 'hello':
      live = msg.live === true
      controls()
      if (msg.pair) {
        if (code) write({ type:'join', token:code })
        else {
          $('pair').hidden = false
          signal('Pairing')
          info('Enter the pairing code from Terminal. Never enter an API key here.')
        }
      }
      break
    case 'screen':
      show(msg.frame)
      break
    case 'error':
      info(msg.message)
      break
    case 'denied':
      code = ''
      $('pair').hidden = false
      info('The pairing code was declined. Check Terminal and try again.')
      break
    default:
      voiceEvent(msg)
      break
  }
}

function connect() {
  clearTimeout(retry)
  if (offline) return receive(offline({type:'open'}))
  if (paused) return
  const url = new URL('/session', location.href)
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  const link = new WebSocket(url)
  ws = link
  link.onmessage = e => {
    if (link !== ws) return
    try { receive(JSON.parse(e.data)) }
    catch {
      info('This response cannot be displayed. Check the server version.')
      link.close()
    }
  }
  link.onclose = () => {
    if (link !== ws) return
    permission = null
    if ($('confirm').open) $('confirm').close('cancel')
    if (conversation) finishVoice('Voice disconnected. The microphone is off.')
    online = false
    if (frame) screen.replaceProps({...frame.screen, enabled:false})
    signal('Reconnecting')
    controls()
    if (!paused) retry = setTimeout(connect, nextDelay)
    nextDelay = Math.min(6500, nextDelay * 2)
  }
}

$('pair').onsubmit = e => {
  e.preventDefault()
  code = $('token').value.trim()
  $('token').value = ''
  if (!code) return
  if (!write({type:'join', token:code})) connect()
}
function turn(text) {
  if (!text.trim() || !online) return false
  if (/^(clear( (the )?(screen|ui))?|start over)[.!]?$/i.test(text.trim())) return change({op:'clear'})
  if (live) {
    if (!conversation) authorize(text.trim())
    else if (conversation.ready && !conversation.stopping) return write({type:'text', text:text.trim()})
    return false
  }
  return change({op:'turn', text:text.trim()})
}
$('ask').onsubmit = e => {
  e.preventDefault()
  if (turn($('draft').value)) $('draft').value = ''
  controls()
}
$('draft').oninput = controls
for (const el of document.querySelectorAll('[data-ask]')) el.onclick = () => turn(el.dataset.ask)
addEventListener('pagehide', () => {
  paused = true
  clearTimeout(retry)
  ws?.close()
})
addEventListener('pageshow', e => {
  if (e.persisted && !offline) { paused = false; connect() }
})
/* LIVE */
controls()
connect()
