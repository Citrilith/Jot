import { mount } from '../host/dom.mjs'
import { openModel } from '../host/wasm.mjs'

export const bytes = value => Uint8Array.from(atob(value), c => c.charCodeAt(0))

// The water illustration is a theme for an ordinary text part. It reads
// the displayed fraction. All rules, event handlers and state live in Jot.
function decorate(root) {
  for (const meter of root.querySelectorAll('[data-part=water]')) {
    const amount = meter.textContent.match(/^\s*(\d+)\s*\/\s*(\d+)\s*$/)
    if (!amount) { meter.removeAttribute('data-gauge'); continue }
    meter.dataset.gauge = ''
    meter.style.setProperty('--fill', Math.min(100, +amount[1] / Math.max(1, +amount[2]) * 100) + '%')
  }
}

export async function openDemo(module, program) {
  const send = await openModel(module)
  const out = send({ op: 'load', program })
  if (!out.ok) {
    send.close()
    throw new Error(out.error.detail || out.error.code)
  }
  const screens = []
  function detach() { for (const screen of screens.splice(0)) screen.dispose() }
  function attach(root) {
    let previousHeading
    const screen = mount(root, send, {
      offline: true,
      paletteRoot: root.getRootNode().host ?? root.ownerDocument.documentElement,
      width: () => root.clientWidth,
      onResponse(message, result) {
        decorate(root)
        const heading = root.querySelector('h1')?.textContent
        if (previousHeading && previousHeading !== heading) {
          const panel = root.getRootNode().host
          if (panel) panel.scrollTop = 0
          else root.ownerDocument.scrollingElement.scrollTop = 0
        }
        previousHeading = heading
        if (message.op === 'view' || !result.view) return
        for (const other of screens) if (other !== screen) other.request({ op: 'view' })
      },
      describeError(error) {
        if (error.code === 'required') return 'Enter a value.'
        if (error.code === 'email') return 'Enter a valid email address.'
        if (error.code === 'minLength') return 'Try a longer value.'
      },
    })
    screens.push(screen)
    return screen
  }
  return {
    attach, detach,
    restyle(next) {
      // Keep the mounted instance for visual edits only. The VM separately
      // verifies the markup and refuses changes to controls, actions or content.
      if (!screens.length || next.format !== program.format ||
          JSON.stringify(next.declarations) !== JSON.stringify(program.declarations)) return false
      const result = send({op:'restyle', revision:screens[0].value.revision, document:next.document})
      if (!result.ok) return false
      program = next
      for (const screen of screens) screen.request({ op:'view' })
      return true
    },
    resize() { for (const screen of screens) screen.resize() },
    close() { detach(); send.close() },
  }
}
