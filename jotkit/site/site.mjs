import { connectTheme } from './appearance.mjs'
import { anchors, assess } from './lessons.mjs'
import { mount, paintTheme } from '../host/dom.mjs'
import { openModel } from '../host/wasm.mjs'
import { bytes } from './demo.mjs'
import { checker, download, saveApp } from './playground.mjs'
import { element, highlight, codeEditor } from './editor.mjs'

const boot = JSON.parse(document.getElementById('payload').textContent)
const site = document.getElementById('site')
const $part = key => site.querySelector('[data-part="' + key + '"]')
const mobile = matchMedia('(max-width: 780px)')
const reduce = matchMedia('(prefers-reduced-motion: reduce)')
const drafts = new Map(Object.entries(boot.samples))
// One live model per lesson for this tab. A failed edit leaves the last
// successful run available, including after visiting another lesson.
const runs = new Map()
const passed = new Set()
const outcome = element('div', null, 'outcome')
outcome.setAttribute('role', 'status')
const progress = element('div', null, 'completion')
const dots = element('span', null, 'pips')
dots.setAttribute('aria-hidden','true')
const completed = element('span')
progress.append(dots, completed)
let pendingExercise = false
function resetResult(sample) {
  outcome.textContent = ''
  delete outcome.dataset.result
  delete site.dataset.solved
  pendingExercise = false
  passed.delete(sample)
  courseProgress()
}
function courseProgress() {
  dots.replaceChildren(...Array.from(drafts.keys(), sample => {
    const dot = element('i')
    if (passed.has(sample)) dot.className = 'passed'
    else if (sample === state.example) dot.className = 'current'
    const button = $part(sample + '-tab')
    if (button) button.toggleAttribute('data-passed', passed.has(sample))
    return dot
  }))
  completed.textContent = passed.size + ' of ' + drafts.size + ' challenges complete'
}
function result(kind, message) {
  site.dataset.solved = String(kind === 'ok')
  outcome.textContent = message
  outcome.dataset.result = kind
}
async function verify() {
  const sample = state.example, source = editor.input.value
  if (!last || last.id !== sample || last.source !== source) {
    pendingExercise = true
    result('pending','Checking the latest edit…')
    check()
    return
  }
  const id = version
  result('pending', 'Trying the program on a fresh copy…')
  try {
    const detail = await assess(await compiler.engine, last.program, sample)
    if (id !== version) return
    passed.add(sample)
    courseProgress()
    result('ok', 'Passed. ' + detail)
    if (state.step === 2) $part('graduate')?.focus({preventScroll:true})
  } catch (error) {
    if (id === version) result('retry', error.message || 'Run your change and try again.')
  }
}
const compiler = checker(boot)
const siteSource = element('pre', null, 'source')
siteSource.tabIndex = 0
highlight(siteSource, new TextDecoder().decode(bytes(boot.source)))
const syntax = element('code', '> text: &glasses <', 'sample')
const terminal = element('pre', null, 'terminal')
terminal.tabIndex = 0
for (const command of ['./jot init hello --example counter', './jot dev hello/main.jot']) {
  const code = element('code', command)
  terminal.append(code)
}
const kit = element('div', null, 'kit')
const kitButton = element('button', boot.kit ? 'Download Jot for Mac' : 'Download starter file')
kitButton.type = 'button'
kitButton.onclick = () => boot.kit ? download(bytes(boot.kit), 'Jot-Mac.zip', 'application/zip')
  : download(boot.samples.water, 'main.jot', 'text/plain')
kit.append(kitButton, element('small', boot.kit ? 'Apple silicon · local preview build' : 'Open the file with ./jot dev main.jot.'))
const toast = document.getElementById('toast')
let toastTimer
function notify(text) {
  toast.textContent = text
  toast.hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { toast.hidden = true }, 2450)
}
function saveWeb() {
  if (!last || last.id !== state.example || last.source !== editor.input.value) {
    pendingDownload = true
    check()
    return
  }
  saveApp(boot,last)
}
function makeDevice(className, label) {
  const shell = element('div', null, className)
  const frame = element('div', null, 'frame')
  const bar = element('div', '9:41', 'phone-bar')
  bar.setAttribute('aria-hidden', 'true')
  const glass = element('div', null, 'glass')
  const app = element('div', null, 'demo')
  app.setAttribute('role', 'region')
  app.setAttribute('aria-label', label)
  const shadow = glass.attachShadow({ mode: 'open' })
  shadow.append(element('style', ':host{display:block}*,*::before,*::after{box-sizing:border-box}' + boot.demo + '.demo{padding:13px 21px 18px}'), app)
  frame.append(bar, glass)
  shell.append(frame)
  return { shell, frame, app, glass }
}

const stage = makeDevice('device', 'Interactive preview')
const mirror = makeDevice('mirror', 'Second interactive preview')
const editor = codeEditor(value => {
  drafts.set(state.example, value)
  resetResult(state.example)
  pendingDownload = false
  invalidate()
  editor.status('waiting', 'Checking…')
  timer = setTimeout(check, 500)
}, () => check(true))

const parts = new Map([
  ['editor', editor.root], ['feedback', editor.bar], ['stage', stage.shell], ['showcase', mirror.shell],
  ['exercise-result', outcome], ['course-status', progress],
  ['syntax', syntax], ['site-source', siteSource], ['terminal', terminal], ['kit', kit],
])

let current, state, last, demo, timer, pendingDownload = false, version = 0
let painted = false
function invalidate() {
  version += 1
  clearTimeout(timer)
  compiler.cancel()
}
function failure(message, issue) {
  pendingDownload = false
  if (pendingExercise) result('retry', 'Fix the highlighted issue in the editor, then check again.')
  pendingExercise = false
  editor.status('error', message, issue)
  site.dataset.failed = 'true'
  if (mobile.matches && state.tab !== 'code') $part('mode-code').click()
}
function attach(run) {
  demo?.detach()
  demo = run.live
  last = run
  for (const frame of [stage, mirror]) {
    frame.app.dataset.sample = run.id
    frame.glass.scrollTop = 0
    run.live.attach(frame.app)
  }
  delete site.dataset.failed
  const warning = run.warning
  editor.status(warning ? 'warning' : 'ok', warning ? `Line ${warning.line} · ${warning.message}` : 'No errors', warning)
  resize()
}
function check(explicit = false) {
  invalidate()
  const sample = state.example
  editor.status('waiting', 'Checking…')
  compiler.check(sample, editor.input.value, run => {
    const previous = runs.get(sample)
    runs.set(sample, run)
    attach(run)
    previous?.live.close()
    if (pendingExercise) { pendingExercise = false; verify() }
    if (pendingDownload) { pendingDownload = false; saveWeb() }
    if (explicit) {
      if (mobile.matches) $part('mode-preview').click()
      else notify('Running ' + sample + '.jot')
    }
    if (!painted) { painted = true; document.body.dataset.ready = '' }
  }, failure)
}
function resize() {
  if (!state) return
  const size = stage.shell.getBoundingClientRect()
  if (!size.width || !size.height) return
  const type = state.device
  const [w, h] = type === 'phone' ? [306, 544] : type === 'tablet' ? [806, 928] : [1216, 796]
  const gap = mobile.matches ? 16 : 44
  const scale = Math.min((size.width - gap) / w, (size.height - gap) / h, state.expanded ? 1.7 : 1)
  stage.frame.style.setProperty('--scale', String(scale))
  stage.frame.style.setProperty('--w', w + 'px')
  stage.frame.style.setProperty('--h', h + 'px')
  demo?.resize()
  editor.locate()
}
// Keep both models alive when switching pages. The gallery owns its own
// editor, theme and preview. Navigation never serializes user-entered data.
let library, themeChanged
function showLibrary(push = true) {
  if (!library) {
    library = element('iframe')
    library.title = 'Jot Components'
    library.allowFullscreen = true
    library.id = 'components'
    library.dataset.theme = state.dark ? 'dark' : 'light'
    library.srcdoc = new TextDecoder().decode(bytes(boot.library))
    document.body.append(library)
  }
  if (push && location.hash !== '#components') history.pushState({gallery:true},'','#components')
  toast.hidden = true
  site.inert = true
  library.hidden = false
  document.body.classList.add('locked')
  library.focus({preventScroll:true})
}
function hideLibrary() {
  if (!library || library.hidden) return
  site.inert = false
  library.hidden = true
  document.body.classList.remove('locked')
  ;(mobile.matches ? $part('menu') : $part('components')).focus({preventScroll:true})
  resize()
}
window.addEventListener('message', event => {
  if (!library || library.hidden || event.source !== library.contentWindow || event.data !== 'jot:lessons') return
  if (history.state?.gallery) history.back()
  else { history.replaceState(null,'','#'+state.example); hideLibrary(); jump('playground') }
})
window.addEventListener('popstate',() => {
  if (location.hash === '#components') showLibrary(false)
  else hideLibrary()
})
function jump(where) {
  if (where === 'components') return showLibrary()
  const target = where === 'top' ? document.body : $part(where)
  target?.scrollIntoView({ behavior: reduce.matches ? 'instant' : 'smooth', block: 'start' })
}
async function copy() {
  try {
    await navigator.clipboard.writeText(editor.input.value)
    notify('Source copied')
  } catch {
    if (mobile.matches) $part('mode-code').click()
    editor.input.select()
    notify('Source selected. Use Copy to copy it.')
  }
}
function reveal(intent) {
  const text = editor.input.value
  const mark = intent === 'style' ? /\bpart\s*=\s*"[^"]*"/ : intent === 'document' ? />>\s*document\s*:/ : />>\s*script\s*\[[^\]]*\]\s*:/
  const target = intent === 'lesson' ? anchors[state.example]?.[state.step] : mark
  const match = target?.exec(text)
  if (!match) {
    notify(intent === 'lesson' ? 'That line has changed. Try the hint, or reset the original source.' :
      intent === 'style' ? 'This example has no named style part.' : 'This example has no ' + intent + ' block.')
    return
  }
  if (mobile.matches) $part('mode-code').click()
  jump(mobile.matches ? 'mode' : 'playground')
  editor.input.focus({ preventScroll:true })
  editor.input.setSelectionRange(match.index, match.index + match[0].length)
  const column = match.index - text.lastIndexOf('\n', match.index - 1) - 1
  editor.input.scrollLeft = Math.max(0, column - 5) * parseFloat(getComputedStyle(editor.input).fontSize) * 0.61
  const line = text.slice(0, match.index).split('\n').length
  editor.input.scrollTop = Math.max(0, line - 4) * parseFloat(getComputedStyle(editor.input).lineHeight)
  editor.locate()
  if (intent === 'lesson') return
  notify(intent === 'document' ? 'Jot · The screen layout' : intent === 'script' ? 'JotScript · State and actions' : 'JotStyle · A named part for the theme')
}
function command(intent) {
  if (['document','script','style','lesson'].includes(intent)) reveal(intent)
  if (intent === 'project') jump('playground')
  if (intent === 'verify') verify()
  if (intent === 'run') check(true)
  if (intent === 'reset') {
    const previous = editor.input.value
    resetResult(state.example)
    const initial = boot.samples[state.example]
    drafts.set(state.example, initial)
    editor.set(initial)
    pendingDownload = false
    check()
    if (previous !== initial) {
      const sample = state.example
      notify('Source reset')
      const restore = element('button', 'Undo')
      restore.onclick = () => {
        if (state.example !== sample || editor.input.value !== initial) return
        resetResult(sample)
        drafts.set(sample, previous)
        editor.set(previous)
        check()
        toast.hidden = true
      }
      toast.append(restore)
    } else notify('Example restarted')
  }
  if (intent === 'copy') copy()
  if (intent === 'download') download(editor.input.value, state.example + '.jot', 'text/plain')
  if (intent === 'web') saveWeb()
}
function expand(active) {
  const viewer = $part('preview-pane')
  if (active) {
    viewer.setAttribute('role', 'dialog')
    viewer.setAttribute('aria-modal', 'true')
    document.body.classList.add('locked')
  } else {
    viewer.removeAttribute('role')
    viewer.removeAttribute('aria-modal')
    document.body.classList.remove('locked')
  }
  for (const area of ['mast','hero','examples','mode','tutorial','code-pane','hint','guide','mobile','footer']) {
    $part(area).inert = active
  }
  $part('start').inert = active
  $part('expand').focus({ preventScroll: true })
}
function change(send) {
  const old = state
  state = send({ op: 'save' }).saved.model
  if (!old || state.dark !== old.dark) {
    paintTheme(state.dark)
    if (library) library.dataset.theme = document.documentElement.dataset.theme
    themeChanged?.(state.dark)
  }
  site.dataset.menu = String(state.menuOpen)
  site.dataset.tab = state.tab
  site.dataset.device = state.device
  site.dataset.expanded = String(state.expanded)
  if (old && old.expanded !== state.expanded) expand(state.expanded)
  if (!old || old.example !== state.example) {
    pendingDownload = false
    toast.hidden = true
    invalidate()
    pendingExercise = false
    editor.set(drafts.get(state.example))
    const run = runs.get(state.example)
    const solved = passed.has(state.example)
    courseProgress()
    result(solved ? 'ok' : '', solved ? 'Passed. Your solution is still here.' : '')
    if (run) attach(run)
    if (!run || run.source !== editor.input.value) check()
    if (old) {
      history.replaceState(null, '', '#' + state.example)
      if (mobile.matches) $part(state.example + '-tab').scrollIntoView({ behavior:'instant', inline:'nearest', block:'nearest' })
    }
  }
  site.dataset.phase = String(state.step)
  site.dataset.sample = state.example
  if (old && state.serial !== old.serial) command(state.intent)
  if (state.sourceOpen && !old?.sourceOpen) requestAnimationFrame(() => jump('site-source'))
  for (const button of site.querySelectorAll('button[aria-label]')) {
    if (!button.textContent && !button.closest('.demo')) button.title = button.getAttribute('aria-label')
  }
  requestAnimationFrame(resize)
}
async function start() {
  const send = await openModel(bytes(boot.site))
  current = mount(site, send, {
    parts,
    onResponse(_, result) { if (result.ok) change(send) },
    onEffect(effect) {
      if (effect.action === 'nav.push') {
        const name = effect.args[0].slice(1)
        if (state.menuOpen) $part('menu').click()
        jump(name)
      }
    },
  })
  themeChanged = connectTheme(() => $part('theme'))
  const target = location.hash.slice(1)
  const fragment = target === 'players' ? 'market' : target === 'profile' ? 'registration' : target
  if (drafts.has(fragment)) {
    $part(fragment + '-tab').click()
    requestAnimationFrame(() => jump('playground'))
  }
  else if (fragment === 'components') showLibrary(false)
  else if (['playground','guide','mobile'].includes(fragment)) jump(fragment)
  const observer = new ResizeObserver(resize)
  observer.observe(stage.shell)
  window.addEventListener('resize', resize)
  window.addEventListener('keydown', e => {
    if (e.key === 'Escape' && state.expanded) $part('expand').click()
    if (e.key === 'Escape' && state.menuOpen) { $part('menu').click(); $part('menu').focus() }
  })
  document.addEventListener('click', e => {
    if (state.menuOpen && !$part('navigation').contains(e.target)) $part('menu').click()
  })
  window.addEventListener('pagehide', e => {
    if (e.persisted) return
    invalidate()
    observer.disconnect()
    compiler.close()
    for (const run of runs.values()) run.live.close()
    runs.clear()
    current.dispose()
    send.close()
  })
  resize()
}
start().catch(e => { site.textContent = 'Jot could not load. ' + e.message })
