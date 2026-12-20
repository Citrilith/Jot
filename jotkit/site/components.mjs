import { connectTheme } from './appearance.mjs'
import { mount, paintTheme } from '../host/dom.mjs'
import { openModel } from '../host/wasm.mjs'
import { bytes } from './demo.mjs'
import { checker, download, saveApp } from './playground.mjs'
import { element, codeEditor } from './editor.mjs'
import { exampleSource, selection } from './layouts.mjs'
import { appearance } from './customize.mjs'

const boot = JSON.parse(document.getElementById('payload').textContent)
const compiler = checker(boot)
const site = document.getElementById('site')
const part = name => site.querySelector('[data-part="'+name+'"]')
const embedded = window !== window.parent
const examples = Object.keys(boot.samples)
const drafts = new Map()
let slug, originalSource

const glass = element('div',null,'glass')
glass.dataset.jotViewport = ''
const preview = element('div',null,'demo')
const shadow = glass.attachShadow({mode:'open'})
shadow.append(element('style',boot.demo),preview)
const alert = document.getElementById('notice')
let state, themeChanged, timer, noticeTimer, run, checking, restoring, ready = false
const editor = codeEditor(text => {
  drafts.set(slug,text)
  indicateStyle()
  compiler.cancel()
  clearTimeout(timer)
  editor.status('waiting','Checking…')
  timer = setTimeout(() => refresh(),380)
}, () => refresh('run'))
const parts = new Map([['stage',glass], ['editor',editor.root], ['feedback',editor.bar]])
function message(text, undo) {
  clearTimeout(noticeTimer)
  alert.hidden = false
  alert.textContent = text
  if (undo) {
    const button = element('button','Undo')
    button.type='button'
    button.onclick = () => {
      alert.hidden = true
      undo()
      ;(part('customize').querySelector('button') ?? part('edit')).focus({preventScroll:true})
    }
    alert.append(button)
  }
  noticeTimer = setTimeout(() => { alert.hidden = true },undo ? 9000 : 2400)
}
function resize() {
  run?.live.resize()
  editor.locate()
}
function reveal() {
  if (matchMedia('(max-width: 980px)').matches) part('preview').scrollIntoView({block:'nearest'})
}
function refresh(action) {
  const sample = state.selected
  clearTimeout(timer)
  editor.status('waiting','Checking…')
  checking = true
  compiler.check(sample,editor.input.value,result => {
    if (run?.id === sample && action !== 'reset' && action !== 'run' && run.live.restyle(result.program)) {
      result.live.close()
      run = { ...result, live:run.live }
    } else {
      run?.live.close()
      run = result
      preview.dataset.sample = sample
      glass.scrollTop = 0
      run.live.attach(preview)
    }
    const warning = run.warning
    editor.status(warning ? 'warning' : 'ok',warning ? 'Line '+warning.line+' · '+warning.message : 'No errors',warning)
    checking = false
    delete site.dataset.failed
    if (action === 'web') saveApp(boot,run)
    if (action === 'run') { message('Running '+sample+'.jot'); reveal() }
    if (action === 'edit') reveal()
    if (!ready) { ready = true; document.body.dataset.ready = '' }
    resize()
  },(description,issue) => {
    checking = false
    site.dataset.failed = 'true'
    editor.status('error',description,issue)
    if (action) part('feedback').scrollIntoView({block:'nearest'})
  })
}
function indicateStyle() {
  const {key} = appearance(originalSource,editor.input.value)
  const panel = part('customize')
  panel.dataset.style = key
  for (const row of panel.querySelectorAll('[data-piece=content] button[data-part]')) {
    if (row.dataset.part !== 'custom') row.setAttribute('aria-pressed',String(row.dataset.part === key))
  }
}
function selectCode([offset,size]) {
  editor.input.setSelectionRange(offset,offset+size)
  editor.input.scrollTop = Math.max(0,editor.input.value.slice(0,offset).split('\n').length - 4) * parseFloat(getComputedStyle(editor.input).lineHeight)
  editor.input.scrollLeft = 0
  editor.locate()
}
function changeStyle(name) {
  const current = editor.input.value
  const {key,selection,text} = appearance(originalSource,current,name)
  if (name === 'custom' || key === 'custom') {
    // The trigger gets focus on close. Move to the source after that happens.
    requestAnimationFrame(() => {
      editor.input.focus({preventScroll:true})
      if (selection) selectCode(selection)
      part('source').scrollIntoView({block:'nearest'})
    })
    if (name !== 'custom') message('Your custom style is still here. Edit it directly or reset the example.')
    return
  }
  if (text && text !== current) replace(text,'style',part(name).textContent+' theme applied',selection)
}
function replace(text, action, notice, selection) {
  const owner = slug
  const original = editor.input.value
  drafts.set(slug,text)
  editor.set(text)
  indicateStyle()
  if (selection) selectCode(selection)
  refresh(action)
  message(notice, original !== text ? () => {
    // Never overwrite a different sample or new typing with a stale undo.
    if (owner !== slug || text !== editor.input.value) return message('Your newer edits are still here.')
    replace(original,'undo','Edit undone')
  } : undefined)
}
function edit() {
  const text = editor.input.value
  const {before,after} = state
  // Some edits insert an attribute, so "after" can contain "before".
  const reverse = after.length > before.length ? text.includes(after) : !text.includes(before)
  const [find,insert] = reverse ? [after,before] : [before,after]
  const index = text.indexOf(find)
  if (!find || index < 0 || index !== text.lastIndexOf(find)) {
    message('That line has changed. Try editing it directly.')
    return
  }
  replace(text.slice(0,index)+insert+text.slice(index+find.length),'edit',
    reverse ? 'Original setting restored' : 'Edit applied', [index,insert.length])
}
async function command(name) {
  const sample = state.selected
  switch (name) {
    case 'web':
      if (run?.id === sample && run.source === editor.input.value && !checking) saveApp(boot,run)
      else refresh('web')
      break
    case 'copy':
      try { await navigator.clipboard.writeText(editor.input.value); message('Source copied') }
      catch { editor.input.select(); message('Use Copy to copy the selected code.') }
      break
    case 'download': download(editor.input.value,sample+'.jot','text/plain'); break
    case 'reset': replace(originalSource,'reset','Example reset'); break
    case 'run': refresh('run'); break
    case 'edit': edit(); break
    case 'luma': case 'ocean': case 'juniper': case 'sunset': case 'iris': case 'graphite': case 'custom': changeStyle(name); break
    case 'lessons': if (embedded) parent.postMessage('jot:lessons','*'); break
  }
}
function change(send) {
  const old = state
  state = send({op:'save'}).saved.model
  if (!old || state.dark !== old.dark) {
    paintTheme(state.dark)
    themeChanged?.(state.dark)
  }
  site.dataset.phone = String(state.phone)
  part('back').hidden = !embedded
  const next = selection(state)
  if (slug !== next.slug) {
    const same = old?.selected === state.selected
    const theme = same && appearance(originalSource,editor.input.value).key
    slug = next.slug
    originalSource = exampleSource(boot.samples[state.selected], state.layouts, state.selected, next.key)
    let text = drafts.get(slug) ?? originalSource
    if (theme && theme !== 'custom') text = appearance(originalSource,text,theme).text ?? text
    drafts.set(slug,text)
    alert.hidden = true
    site.dataset.selected = state.selected
    site.dataset.layout = next.key
    if (!embedded && old && !restoring) history.replaceState(null,'','#'+slug)
    document.title = part('detail').querySelector('h1').textContent+' · Jot Components'
    if (!same) {
      run?.live.close()
      run = undefined
      preview.replaceChildren()
    }
    editor.set(text)
    refresh(same ? 'layout' : undefined)
  }
  if (old && old.serial !== state.serial) command(state.intent)
  indicateStyle()
  for (const button of site.querySelectorAll('button[aria-label]')) {
    if (!button.textContent) button.title = button.getAttribute('aria-label')
  }
  requestAnimationFrame(resize)
}
async function start() {
  const send = await openModel(bytes(boot.site))
  const app = mount(site,send,{parts,onResponse(_,result) { if (result.ok) change(send) }})
  function navigate() {
    const [key,layout] = (location.hash.slice(1) || 'carousel').split('/')
    if (!examples.includes(key) || embedded) return
    restoring = true
    try {
      if (key !== state.selected) {
        const picker = part('picker').querySelector('select')
        picker.selectedIndex = examples.indexOf(key)
        picker.dispatchEvent(new Event('change',{bubbles:true}))
      }
      const choices = state.layouts.filter(row => row.owner === key)
      const index = layout ? choices.findIndex(row => row.id === layout) : 0
      if (choices[index] && !choices[index].active) part('versions').querySelectorAll('button')[index]?.click()
    } finally { restoring = false }
  }
  const observer = new ResizeObserver(resize)
  observer.observe(glass)
  themeChanged = connectTheme(() => part('theme'), embedded ? window.frameElement : null)
  navigate()
  window.addEventListener('hashchange',navigate)
  window.addEventListener('pagehide', e => {
    if (e.persisted) return
    clearTimeout(timer)
    clearTimeout(noticeTimer)
    observer.disconnect()
    compiler.close()
    run?.live.close()
    app.dispose()
    send.close()
  })
}
start().catch(e => { site.textContent = 'Jot could not load. '+e.message })
