import { systemTheme } from '../host/appearance.mjs'

// The site owns the choice while its gallery is embedded. Keep the Jot
// theme action as the single writer of each screen's pressed state.
export function connectTheme(button, frame = null) {
  let syncing = false, stop
  function sync(dark) {
    if ((button().getAttribute('aria-pressed') === 'true') === dark) return
    syncing = true
    try { button().click() } finally { syncing = false }
  }
  if (frame?.dataset.theme) {
    const update = () => sync(frame.dataset.theme === 'dark')
    new MutationObserver(update).observe(frame, { attributes:true, attributeFilter:['data-theme'] })
    update()
  } else {
    stop = systemTheme(sync)
    document.addEventListener('jot:theme', event => {
      if (event.target.id !== 'components' || typeof event.detail !== 'boolean') return
      stop()
      sync(event.detail)
    }, true)
  }
  // Notify the parent only after Jot commits the change. Sending from
  // pointer capture could echo a second toggle before the first one lands.
  return dark => {
    if (syncing) return
    stop?.()
    frame?.dispatchEvent(new CustomEvent('jot:theme', { detail:dark }))
  }
}
