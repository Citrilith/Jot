import { element } from './editor.mjs'
import { bytes, openDemo } from './demo.mjs'

export function download(content, name, type) {
  const url = URL.createObjectURL(new Blob([content], { type }))
  const a = element('a')
  a.href = url
  a.download = name
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 15000)
}
function payload(value) { return JSON.stringify(value).replaceAll('<', '\\u003c') }
export function saveApp(boot, last) {
  const content = boot.page.replace('/*PAYLOAD*/', () => payload({
    id: last.id, source: last.source, program: last.program, wasm: boot.engine,
  }))
  download(content, last.id + '.html', 'text/html')
}

// Only the newest response may replace an interactive preview. Discard stale
// checks, including responses arriving during WebAssembly instantiation.
export function checker(boot) {
  const workerURL = URL.createObjectURL(new Blob([boot.worker], {type:'text/javascript'}))
  const engine = WebAssembly.compile(bytes(boot.engine))
  let worker, timeout, version = 0
  function cancel() { clearTimeout(timeout); version++ }
  function check(sample, text, success, failure) {
    cancel()
    const id = version
    if (!worker) worker = new Worker(workerURL)
    function stalled() {
      if (id !== version) return
      worker.terminate()
      worker = undefined
      cancel()
      failure('Could not finish this example. Simplify the source and run it again.')
    }
    timeout = setTimeout(stalled, 4800)
    worker.onerror = e => { e.preventDefault(); stalled() }
    worker.onmessage = async ({data}) => {
      if (id !== version || data.id !== id) return
      clearTimeout(timeout)
      const issue = data.diagnostics.find(d => d.severity === 'error')
      if (issue || !data.program) {
        failure(issue ? `Line ${issue.line} · ${issue.message}${issue.hint ? ' ' + issue.hint : ''}` : 'Unable to run this file.', issue)
        return
      }
      try {
        const live = await openDemo(await engine, data.program)
        if (id !== version) { live.close(); return }
        success({ id:sample, source:text, program:data.program, live, warning:data.diagnostics.find(d => d.severity === 'warning') })
      } catch (e) { if (id === version) failure(e.message || 'Could not run this example.') }
    }
    worker.postMessage({id,text})
  }
  return {
    engine, check, cancel,
    close() { cancel(); worker?.terminate(); URL.revokeObjectURL(workerURL) },
  }
}
