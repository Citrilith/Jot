/** Small host glyphs. The Jot identity and Luma glyphs come from the library assets. */
function svg(w: number, h: number, body: string) {
  const source = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`
  return `url("data:image/svg+xml,${encodeURIComponent(source)}")`
}
export function icon(path: string) {
  return svg(24, 24, `<path d="${path}" fill="none" stroke="#111" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`)
}
const icons = {
  market: 'M3 9h18l-2 10H5L3 9ZM7 9l3-5m7 5-3-5m-4 9v3m4-3v3',
  launch: 'M4 4h16v16H4ZM9 4v16M15 4v16M6.5 7v4m5.5-4v7m5.5-7v2',
  angle: 'm9 5 7 7-7 7',
  flag: 'M5 21V5c4-6 10 4 15-1v10c-5 5-11-5-15 1',
  search: 'M16 16l5 5M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0',
  menu: 'M3 6h18M3 12h18M3 18h18',
  close: 'M5 5l14 14M5 19 19 5',
  moon: 'M20.7 14A9 9 0 0 1 10 3.3 9 9 0 1 0 20.7 14Z',
  sun: 'M17 12a5 5 0 1 0-10 0a5 5 0 1 0 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4L19 5',
  arrow: 'M5 19 19 5M5 5h14v14',
  up: 'M12 21V3m-7 7 7-7 7 7',

  copy: 'M9 9h11v12H9zM15 6V3H3v12h3',
  download: 'M12 3v12M6 10l6 6 6-6M3 16v4q0 1 1 1h16q1 0 1-1v-4',
  expand: 'M3 9V4q0-1 1-1h5M15 3h5q1 0 1 1v5M3 15v5q0 1 1 1h5M15 21h5q1 0 1-1v-5',
  shrink: 'M3 9h6V3M15 3v6h6M3 15h6v6M15 21v-6h6',
  desktop: 'M4 4h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V6q0-2 2-2ZM9 21h6M12 18v3',
  phone: 'M7.5 2h9Q19 2 19 4.5v15q0 2.5-2.5 2.5h-9Q5 22 5 19.5v-15Q5 2 7.5 2ZM11 19h2',
  tablet: 'M5.5 2H18q2 0 2 2v16q0 2-2 2H5.5Q3.5 22 3.5 20V4q0-2 2-2ZM11 19h2',

  play: 'M6 4.5v15l13-7.5Z',
  water: 'M12 2C10 5 4.5 10 4.5 14.3a7.5 7.5 0 1 0 15 0C19.5 10 14 5 12 2ZM8 14.5q0 3 3 3.7',

  players: 'M12 8a3.6 3.6 0 1 0-7.2 0A3.6 3.6 0 1 0 12 8ZM2 20q0-5.5 6.4-5.5T15 20M16 5q5 1 2 6m-.4 4Q22 16 22 20',
  profile: 'M16 8a4 4 0 1 0-8 0 4 4 0 1 0 8 0ZM4 21q.5-6 8-6t8 6',
  registration: 'M7 5H4v16h16V5h-3M8 3h8v4H8ZM8 12h8m-8 4h5',
  palette: 'M19 13h-3q-2.5 0-1.5 2.5L15 17q1 4-3 4a9 9 0 1 1 9-11q.5 3-2 3ZM6.7 12.9v.2m1-5.5v.2m4.6-2v.2m4.5 2v.2',
  bulb: 'M9 17c0-3-4-4.2-4-8a7 7 0 0 1 14 0c0 3.8-4 5-4 8ZM10 21h4',
  check: 'M4 12l5 5L20 6',
  file: 'M14 3H5v18h14V8ZM14 3v5h5M8 12h7M8 16h4',
  undo: 'M9 4 3 10l6 6M4 10h10a6 6 0 0 1 6 6v3',
  plus: 'M5 12h14M12 5v14',
  eye: 'M2 12Q12-3 22 12Q12 27 2 12ZM15 12a3 3 0 1 0-6 0 3 3 0 1 0 6 0Z',
}

const status = svg(58, 12, '<g fill="#161823"><rect x="1" y="8" width="2.8" height="3.5" rx=".7"/><rect x="5" y="6" width="2.8" height="5.5" rx=".7"/><rect x="9" y="4" width="2.8" height="7.5" rx=".7"/><rect x="13" y="1" width="2.8" height="10.5" rx=".7"/><path d="M20 4Q27-2 34 4l-1.5 1.6q-5.5-4.5-11 0ZM22.5 7Q27 3 31.5 7L30 8.5q-3-2.6-6 0ZM25 9.5q2-1.8 4 0L27 12Z"/><rect x="39" y="2" width="16" height="8" rx="2" fill="none" stroke="#161823" stroke-opacity=".7"/><rect x="40.5" y="3.5" width="13" height="5" rx="1"/><rect x="56" y="4.5" width="1.4" height="3" rx=".5"/></g>')


const wave = (color: string, other: string) => svg(384,220,`<defs><linearGradient id="a" x2="0" y2="1"><stop stop-color="${color}"/><stop offset="1" stop-color="${other}"/></linearGradient></defs><path d="M0 17 Q48 -10 96 17T192 17T288 17T384 17V220H0Z" fill="url(#a)"/>`)
export const art = ':root{' + Object.entries(icons).map(([k, v]) => `--i-${k}:${icon(v)};`).join('') +
  `--status:${status};--ocean:${wave('#51b7ff','#1666f3')};--sky:${wave('#a0dbff','#5eb8fc')};}`
