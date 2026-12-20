// Change only the document palette. Keeping the running model and shadow
// tree intact preserves drafts, focus, open panels and the selected slide.
export function paintTheme(dark) {
  const root = document.documentElement
  root.dataset.theme = dark ? 'dark' : 'light'
  const meta = document.querySelector('meta[name="theme-color"]')
  if (meta) meta.content = getComputedStyle(root).getPropertyValue('--paper').trim()
}

export function systemTheme(set = paintTheme) {
  if (!globalThis.matchMedia) return () => {}
  const media = matchMedia('(prefers-color-scheme: dark)')
  const sync = () => set(media.matches)
  sync()
  media.addEventListener('change', sync)
  return () => media.removeEventListener('change', sync)
}
