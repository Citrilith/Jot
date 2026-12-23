// A souvenir, separate from the actual list of reservations.
const intro = document.querySelector('.intro')
if (intro?.querySelector('h1')?.textContent.trim() === 'Tickets') {
  const name = document.querySelector('.profile button')?.textContent.trim() || 'Guest'
  const badge = document.createElement('button')
  badge.className = 'souvenir'
  badge.type = 'button'
  // Only fixed artwork goes into the template. The attendee name is plain text.
  badge.innerHTML = `
    <span class="foil-tilt">
      <span class="foil-turn">
        <span class="foil-side foil-front">
          <span class="foil-title">CitrusCon</span>
          <span class="foil-tag">Weekend fan badge</span>
          <strong></strong><span class="foil-demo">DEMO</span>
          <svg class="foil-mascot" aria-hidden="true" viewBox="0 0 120 124">
            <defs>
              <radialGradient id="peel" cx="29%" cy="18%" r="82%">
                <stop stop-color="#fff772"/><stop offset=".48" stop-color="#ffb024"/><stop offset="1" stop-color="#fd4c29"/>
              </radialGradient>
              <linearGradient id="visor" x2="0" y2="1">
                <stop stop-color="#42859b"/><stop offset=".48" stop-color="#14374c"/><stop offset="1" stop-color="#070e2d"/>
              </linearGradient>
            </defs>
            <g fill="#fdfff1">
              <path d="M12 32Q12 21 2 21Q12 21 12 10Q12 21 23 21Q12 21 12 32M103 94Q103 83 93 83Q103 83 103 72Q103 83 114 83Q103 83 103 94"/>
              <circle cx="100" cy="26" r="3"/><circle cx="17" cy="95" r="3"/>
            </g>
            <g transform="rotate(11 60 65)" stroke="#132539" stroke-linejoin="round" stroke-width="3">
              <path fill="#69ed89" d="M60 33Q52-6 30 13Q29 31 60 33Z"/>
              <path fill="#cfff69" d="M60 34Q89 34 89 7Q59 5 60 34Z"/>
              <path fill="#122845" d="M38 91Q30 102 42 111L51 104L48 90M69 96L76 112Q86 113 87 107L78 89"/>
              <g fill="#fbffdb">
                <path d="M50 100Q40 99 32 110Q30 118 53 116Z"/>
                <path d="M74 107Q82 98 94 105Q108 113 76 117Z"/>
                <path d="M30 65Q13 55 13 72Q10 87 31 82Z"/>
                <path d="M89 58Q104 30 112 42L113 50L105 65Z"/>
              </g>
              <circle cx="58" cy="64" r="39" fill="url(#peel)"/>
              <path fill="url(#visor)" d="M26 63Q25 45 40 44H79Q95 45 91 63Q89 73 76 74H40Q27 74 26 63Z"/>
              <path d="M33 56L38 51H55" stroke="#e5fffa" fill="none" stroke-linecap="round"/>
              <path d="M49 55V64M73 55V64" stroke="#9dffbc" stroke-width="6" stroke-linecap="round"/>
              <path d="M53 82Q60 90 69 82" fill="none" stroke-linecap="round"/>
            </g>
          </svg>
          <span class="foil-flip">↻ Flip</span>
        </span>
        <span class="foil-side foil-back">
          <span class="foil-tag">Citrilith Games · DEMO</span>
          <span class="foil-title">Side quest</span>
          <span class="foil-hint">Find the arcade on Schedule.<br>Can you score 500 points?</span>
          <span class="foil-flip">↻ Flip</span>
        </span>
      </span>
    </span>`
  badge.querySelector('strong').textContent = name
  function label() {
    const flipped = badge.classList.contains('flipped')
    const side = flipped
      ? 'Side quest. Find the arcade on Schedule. Can you score 500 points?'
      : name + '’s CitrusCon weekend fan badge. Demo only.'
    badge.setAttribute('aria-label', side + ' Flip badge.')
    badge.querySelector('.foil-front').setAttribute('aria-hidden', String(flipped))
    badge.querySelector('.foil-back').setAttribute('aria-hidden', String(!flipped))
  }
  label()
  badge.addEventListener('click', () => {
    badge.classList.toggle('flipped')
    label()
  })
  const reduce = matchMedia('(prefers-reduced-motion: reduce)')
  badge.addEventListener('pointermove', event => {
    if (reduce.matches || event.pointerType === 'touch') return
    const box = badge.getBoundingClientRect()
    const x = (event.clientX - box.left) / box.width
    const y = (event.clientY - box.top) / box.height
    badge.style.setProperty('--foil-x', (x - .5) * 26 + 'deg')
    badge.style.setProperty('--foil-y', (.5 - y) * 28 + 'deg')
    badge.style.setProperty('--shine', (badge.classList.contains('flipped') ? 1 - x : x) * 100 + '%')
  })
  badge.addEventListener('pointerleave', () => {
    for (const key of ['--foil-x', '--foil-y', '--shine']) badge.style.removeProperty(key)
  })
  intro.classList.add('souvenir-intro')
  intro.append(badge)
}
