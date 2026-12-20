import { mount, systemTheme } from './dom.mjs'
import { openModel } from './wasm.mjs'

systemTheme()
const byId = id => document.getElementById(id)
const signal = byId('signal')
const note = byId('note')
const surface = byId('surface')
const reset = byId('reset')
const inspect = byId('inspect')
let active
let pending
let lastStatus
let requested = 0

function status(phase, label) {
  signal.dataset.state = phase
  signal.textContent = label
}

function problem(message) {
  byId('summary').textContent = active ? 'Showing the last working build' : 'Check your source'
  byId('diagnostic').textContent = message
  byId('report').hidden = !message
}

function tree() {
  if (!active || byId('inspector').hidden) return
  const value = active.ui.value
  byId('tree').textContent = JSON.stringify(value.view, null, 2)
  byId('revision').textContent = 'Revision ' + value.revision
}

function resize() {
  byId('width').textContent = surface.offsetWidth + ' px'
  window.dispatchEvent(new Event('resize'))
}
new ResizeObserver(resize).observe(surface)
for (const option of document.querySelectorAll('[data-size]')) {
  option.addEventListener('click', () => {
    for (const button of document.querySelectorAll('[data-size]')) button.setAttribute('aria-pressed', String(button === option))
    surface.style.setProperty('--device', option.dataset.size === '0' ? '100%' : option.dataset.size + 'px')
    resize()
  })
}
inspect.addEventListener('click', () => {
  const pane = byId('inspector')
  pane.hidden = !pane.hidden
  inspect.setAttribute('aria-pressed', String(!pane.hidden))
  if (pane.hidden) byId('tree').textContent = ''
  tree()
})
reset.addEventListener('click', () => {
  active?.ui.request({ op: 'reset' })
  note.textContent = 'The model has been reset.'
})

async function update(message) {
  const id = message.session + ':' + message.revision
  if (!message.revision || id === active?.id || pending === id) return
  const request = ++requested
  pending = id
  let send
  try {
    const response = await fetch('/screen-' + message.revision + '.wasm')
    if (!response.ok) throw new Error('This build is no longer available. Waiting for the latest update.')
    send = await openModel(await response.arrayBuffer())
    if (request !== requested) return
    const previous = active?.send({ op: 'save' })
    const kept = previous?.ok && send({ op: 'restore', saved: previous.saved }).ok
    const initial = send({ op: 'view' })
    if (!initial.ok) throw new Error(initial.error?.detail || 'Cannot mount this view.')
    const container = document.createElement('div')
    const ui = mount(container, send, {
      ownModel: true,
      width: () => surface.offsetWidth,
      onResponse() { queueMicrotask(tree) },
      onEffect(effect) { note.textContent = 'A host adapter is needed for ' + effect.action + '.' },
    })
    if (active) note.textContent = kept ? 'View updated. Model state kept.' : 'Script changed. A fresh model is running.'
    else note.textContent = 'Save a change in your editor to update this preview.'
    active?.ui.dispose()
    active = { id, ui, send }
    send = null
    surface.replaceChildren(container)
    reset.disabled = false
    if (lastStatus?.phase === 'ready') problem('')
    tree()
  } catch (error) {
    if (request !== requested) return
    status('error', 'Preview issue')
    problem(error.message)
  } finally {
    send?.close()
    if (pending === id) pending = null
  }
}

const stream = new EventSource('/events')
stream.onmessage = event => {
  const message = JSON.parse(event.data)
  lastStatus = message
  document.title = message.file + ' · JotKit'
  byId('source').textContent = message.file
  if (message.phase === 'error') {
    status('error', 'Build failed')
    problem(message.message)
  } else if (message.phase === 'building') status('building', 'Building…')
  else {
    status('ready', 'Live · ' + message.message)
    problem('')
  }
  update(message)
}
stream.onerror = () => status('building', 'Reconnecting…')
