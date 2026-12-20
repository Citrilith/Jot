// The host owns local files and storage. Every task, view, undo operation
// and validation rule lives in the compiled launch.jot model.
import { mount, systemTheme } from '../host/dom.mjs'
import { openModel } from '../host/wasm.mjs'
import { readBoard } from './project-save.mjs'

systemTheme()
const data = JSON.parse(document.getElementById('payload').textContent)
const bytes = value => Uint8Array.from(atob(value), c => c.charCodeAt(0))
const root = document.getElementById('app')
const status = document.getElementById('notice')
const toggle = document.getElementById('remember')
const question = document.getElementById('forget')
const key = 'jot:launch:' + location.pathname

function explain(text) { status.textContent = text }
function switchTo(on) {
  toggle.setAttribute('aria-checked', String(on))
  toggle.title = on ? 'Stop saving and remove this browser’s copy' : 'Keep this board, drafts and undo history in this browser'
}
function pause(text) {
  toggle.disabled = true
  switchTo(false)
  explain(text)
}
document.getElementById('source').onclick = () => {
  const link = document.createElement('a')
  link.download = 'launch.jot'
  link.href = URL.createObjectURL(new Blob([bytes(data.source)], { type:'text/plain' }))
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(link.href), 15000)
}

async function start() {
  const send = await openModel(bytes(data.wasm))
  let previous = null, canceled = false
  function fresh() {
    if (localStorage.getItem(key) === previous) return true
    pause('Another tab changed this board. Saving paused. Reopen the file to see the saved version.')
    return false
  }
  function write(snapshot) {
    if (!fresh()) return
    localStorage.setItem(key, snapshot)
    previous = snapshot
    switchTo(true)
  }
  const adapter = {
    getItem() {
      previous = localStorage.getItem(key)
      if (previous !== null) switchTo(true)
      return readBoard(previous)
    },
    setItem(_, value) {
      if (!toggle.disabled && previous !== null) write(value)
    },
  }
  function unavailable() {
    pause('Couldn’t save or restore this board here. The current session still works. Any earlier copy is unchanged.')
  }
  toggle.disabled = false
  switchTo(false)
  const live = mount(root, send, {
    ownModel:true, offline:true,
    storage:adapter, storageKey:key, onStorageError:unavailable,
    onResponse(_, reply) {
      if (!reply.ok && reply.error?.code !== 'validation') return
      const heading = root.querySelector('h1')?.textContent
      if (root.dataset.heading && heading !== root.dataset.heading) window.scrollTo(0, 0)
      if (heading) root.dataset.heading = heading
    },
  })
  toggle.onclick = () => {
    if (previous !== null) {
      canceled = false
      question.showModal()
      return
    }
    try {
      const out = send({op:'save'})
      if (!out.ok) return unavailable()
      write(JSON.stringify(out.saved))
      if (!toggle.disabled) explain('This browser will keep your tasks, drafts and undo history for this file.')
    } catch { unavailable() }
  }
  question.addEventListener('cancel', () => { canceled = true })
  question.addEventListener('close', () => {
    if (canceled || question.returnValue !== 'remove' || toggle.disabled) return
    try {
      if (!fresh()) return
      localStorage.removeItem(key)
      previous = null
      switchTo(false)
      explain('Saved copy removed. Current changes will last until you close or reload this page.')
    } catch { unavailable() }
  })
  window.addEventListener('storage', event => {
    if (!toggle.disabled && (event.key === key || event.key === null)) {
      try { fresh() } catch { unavailable() }
    }
  })
  window.addEventListener('pagehide', event => {
    if (!event.persisted) live.dispose()
  })
  document.body.dataset.ready = ''
}
start().catch(() => pause('Couldn’t load this build. Open the original file in a browser with WebAssembly enabled.'))
