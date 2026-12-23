// Move the reading position only when a view actually changes.
document.addEventListener('DOMContentLoaded', () => {
  const app = document.querySelector('#app')
  let heading
  new MutationObserver(() => {
    const next = app.querySelector('main h1')
    if (!next || next === heading) return
    const previous = heading
    heading = next
    document.title = next.textContent + ' · Fieldday'
    if (previous) {
      window.scrollTo(0, 0)
      next.tabIndex = -1
      next.focus({preventScroll:true})
    }
  }).observe(app,{childList:true,subtree:true})
})
