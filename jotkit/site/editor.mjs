export function element(tag, label, className) {
  const node = document.createElement(tag)
  if (label != null) node.textContent = label
  if (className) node.className = className
  return node
}

// Token coloring only. The checker in worker.ts owns parsing and diagnostics.
// Use text nodes so markup, quotes and unusual Unicode remain literal source.
const tokens = /"(?:\\.|[^"\\\n])*"?|\/\/[^\n]*|%[^\n]*|(?:!?>{1,2}|\/>)\s*[\w.-]+|<{1,2}\/?(?:\s+(?:script|document|flex|form|grid|section|main|article))?|(?:[@&$][a-zA-Z_]\w*(?:\.[\w]+)*)|[a-zA-Z_][\w.]*(?=\s*=)|\b(?:state|action|fn|let|derive|return|if|else|type|try|catch|for|as|null|false|true)\b|\b[A-Z]\w*\b|\b\d+(?:\.\d+)?\b|(?:=>|->|==|!=|<=|>=|\+=|-=)/g
function category(token) {
  if (/^["]/.test(token)) return 'string'
  if (/^(\/\/|%)/.test(token)) return 'comment'
  if (/^[<>!\/]/.test(token)) return 'tag'
  if (/^[@&$]/.test(token)) return 'ref'
  if (/^\d/.test(token)) return 'number'
  if (/^[A-Z]/.test(token)) return 'type'
  if (/^(?:state|action|fn|let|derive|return|if|else|type|try|catch|for|as|null|false|true)$/.test(token)) return 'keyword'
  return 'attr'
}
export function highlight(el, text) {
  const markup = document.createDocumentFragment()
  let offset = 0
  for (const m of text.matchAll(tokens)) {
    if (m.index > offset) markup.append(text.slice(offset, m.index))
    markup.append(element('span', m[0], 'tok-' + category(m[0])))
    offset = m.index + m[0].length
  }
  markup.append(text.slice(offset) + '\n')
  el.replaceChildren(markup)
}

export function codeEditor(onInput, onRun) {
  const root = element('div', null, 'editor')
  const gutter = element('pre', null, 'gutter')
  const pane = element('div', null, 'code-input')
  const active = element('div', null, 'cursor-line')
  const pre = element('pre', null, 'coloring')
  const input = element('textarea')
  pre.setAttribute('aria-hidden', 'true')
  gutter.setAttribute('aria-hidden', 'true')
  input.setAttribute('aria-label', 'Jot source code')
  input.autocorrect = 'off'
  input.autocapitalize = 'off'
  input.autocomplete = 'off'
  input.setAttribute('autocorrect', 'off')
  input.setAttribute('aria-describedby', 'feedback')
  input.setAttribute('aria-keyshortcuts', 'Control+Enter Meta+Enter')
  input.spellcheck = false
  input.wrap = 'off'
  input.maxLength = 32768
  const bar = element('div', null, 'feedback')
  const message = element('button', 'Checking…', 'result')
  const position = element('span', 'Ln 1, Col 1', 'position')
  message.type = 'button'
  message.setAttribute('aria-live', 'polite')
  message.id = 'feedback'
  bar.append(message, position)
  pane.append(active, pre, input)
  root.append(gutter, pane)
  let line = 0, size = 0
  const lineHeight = () => parseFloat(getComputedStyle(input).lineHeight) || 23
  function scroll() {
    pre.style.transform = `translate(${-input.scrollLeft}px,${-input.scrollTop}px)`
    gutter.style.transform = `translateY(${-input.scrollTop}px)`
    active.style.transform = `translateY(${(line - 1) * lineHeight() - input.scrollTop}px)`
  }
  function locate() {
    const head = input.value.slice(0, input.selectionStart)
    const next = head.split('\n').length
    if (line !== next) {
      if (gutter.children[line - 1]) gutter.children[line - 1].className = ''
      line = next
      if (gutter.children[line - 1]) gutter.children[line - 1].className = 'current'
    }
    position.textContent = `Ln ${line}, Col ${head.length - head.lastIndexOf('\n')}`
    scroll()
  }
  function color() {
    const total = input.value.split('\n').length
    if (total !== size) {
      size = total
      // Number a single scrollable text block for very large pasted files.
      if (total > 1200) gutter.textContent = Array.from({ length: total }, (_, i) => i + 1).join('\n')
      else gutter.replaceChildren(...Array.from({ length: total }, (_, i) => element('span', String(i + 1))))
      line = 0
    }
    highlight(pre, input.value)
    locate()
  }
  function set(text) {
    input.value = text
    input.setSelectionRange(0, 0)
    input.scrollTop = input.scrollLeft = 0
    color()
  }
  function focusIssue(issue) {
    const offset = input.value.split('\n').slice(0, issue.line - 1).reduce((n, s) => n + s.length + 1, 0) + issue.column - 1
    input.focus({ preventScroll: true })
    input.setSelectionRange(offset, offset + Math.max(1, (issue.endColumn || 1) - issue.column))
    input.scrollTop = (issue.line - 4) * lineHeight()
    locate()
  }
  function status(state, text, issue) {
    message.dataset.state = state
    message.textContent = text
    message.disabled = !issue
    message.onclick = issue ? () => focusIssue(issue) : null
    input.setAttribute('aria-invalid', String(state === 'error'))
  }
  input.addEventListener('scroll', scroll, { passive: true })
  input.addEventListener('input', e => { color(); if (!e.isComposing) onInput(input.value) })
  input.addEventListener('compositionend', () => onInput(input.value))
  for (const event of ['keyup', 'click', 'select', 'focus', 'selectionchange']) input.addEventListener(event, locate)
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); onRun() }
  })
  window.addEventListener('resize', locate)
  return { root, bar, input, set, status, locate }
}
