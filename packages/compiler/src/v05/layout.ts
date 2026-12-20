/**
 * Value grammars for layout attributes (RULEBOOK §15, DECISIONS D8).
 * Each parser takes a literal and returns a JSON-ready value or an error message.
 */
import type { Literal } from './ast'
import { REM_PX } from './literals'

export type Result<T> = { ok: true; value: T } | { ok: false; message: string; hint?: string; code?: string }

const ok = <T>(value: T): Result<T> => ({ ok: true, value })
const err = (message: string, hint?: string, code?: string): Result<never> => ({
  ok: false,
  message,
  ...(hint ? { hint } : {}),
  ...(code ? { code } : {}),
})

export type Track =
  | { kind: 'fixed'; size: number }
  | { kind: 'fixed'; min: number; max: number }
  | { kind: 'flex'; factor: number; min?: number; max?: number }
  | { kind: 'auto'; max?: number }

export type FlowCols =
  | { mode: 'count'; max: number; min?: number }
  | { mode: 'fit'; min: number; max?: number; maxCount?: number }

export type FlowRows = { mode: 'auto' } | { mode: 'fixed'; size: number }

export type Fill =
  | { mode: 'viewport' }
  | { mode: 'parent' }
  | { mode: 'fixed'; size: number }
  | { mode: 'range'; min: number; max: number }
  | { mode: 'max'; max: number }

export interface Placement {
  start: number
  end: number
}

const SIZE = /^(\d+(?:\.\d+)?|\.\d+)(px|rem)$/

/** A pixel or rem length inside a track string; returns pixels. */
export function parseSize(s: string): number | null {
  const m = SIZE.exec(s)
  if (!m) return null
  const n = Number(m[1])
  return m[2] === 'rem' ? n * REM_PX : n
}

function sizeRange(s: string): { min: number; max: number } | null {
  const i = s.indexOf('->')
  if (i < 0) return null
  const min = parseSize(s.slice(0, i))
  const max = parseSize(s.slice(i + 2))
  if (min === null || max === null || min > max) return null
  return { min, max }
}

const TRACK_HINT = 'Tracks are `fixed SIZE`, `fixed MIN->MAX`, `flex`, `flex N`, `flex MIN->MAX`, `auto` or `auto max SIZE`, separated by `|`, with an optional `..N` repeat.'

/** `cols`/`rows` on `grid.fixed`: an integer N or a `|`-separated track list. */
export function parseTracks(lit: Literal): Result<Track[]> {
  if (lit.type === 'number') {
    if (!Number.isInteger(lit.value) || lit.value < 1) return err(`\`${lit.raw}\` is not a whole number of tracks.`, 'Write a whole number such as `3`, or a track list such as "flex | fixed 200px".')
    return ok(Array.from({ length: lit.value }, () => ({ kind: 'flex', factor: 1 }) as Track))
  }
  const text = lit.type === 'string' || lit.type === 'ident' ? lit.value : null
  if (text === null) return err('Tracks are a number or a quoted track list.', TRACK_HINT)
  const tracks: Track[] = []
  for (const part of text.split('|')) {
    const r = parseTrack(part.trim())
    if (!r.ok) return r
    tracks.push(...r.value)
  }
  return ok(tracks)
}

function parseTrack(raw: string): Result<Track[]> {
  if (raw === '') return err('Empty track in the list.', TRACK_HINT)
  let body = raw
  let count = 1
  const rep = /^(.*?)\.\.(\d+)$/.exec(raw)
  if (rep) {
    body = (rep[1] as string).trim()
    count = Number(rep[2])
    if (count < 1) return err(`\`${raw}\` repeats a track zero times.`, TRACK_HINT)
  }
  const words = body.split(/\s+/)
  const kind = words[0]
  let track: Track | null = null
  if (kind === 'fixed' && words.length === 2) {
    const w = words[1] as string
    const size = parseSize(w)
    if (size !== null) track = { kind: 'fixed', size }
    else {
      const r = sizeRange(w)
      if (r) track = { kind: 'fixed', ...r }
    }
  } else if (kind === 'flex') {
    if (words.length === 1) track = { kind: 'flex', factor: 1 }
    else if (words.length === 2) {
      const w = words[1] as string
      if (/^(\d+(\.\d+)?|\.\d+)$/.test(w) && Number(w) > 0) track = { kind: 'flex', factor: Number(w) }
      else {
        const r = sizeRange(w)
        if (r) track = { kind: 'flex', factor: 1, ...r }
      }
    }
  } else if (kind === 'auto') {
    if (words.length === 1) track = { kind: 'auto' }
    else if (words.length === 3 && words[1] === 'max') {
      const max = parseSize(words[2] as string)
      if (max !== null) track = { kind: 'auto', max }
    }
  }
  if (!track) return err(`\`${raw}\` is not a track.`, TRACK_HINT)
  return ok(Array.from({ length: count }, () => ({ ...track })))
}

/** `areas`: one line per row, cells separated by spaces, `.` for an empty cell (D8f). */
export function parseAreas(lit: Literal): Result<(string | null)[][]> {
  if (lit.type !== 'string' && lit.type !== 'ident') return err('`areas` is a quoted string with one line per row.')
  const rows = lit.value
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '')
    .map((l) => l.split(/\s+/))
  if (rows.length === 0) return err('`areas` is empty.', undefined, 'invalid-areas')
  for (const row of rows) {
    for (const cell of row) {
      if (cell !== '.' && !/^[A-Za-z_][\w-]*$/.test(cell)) return err(`\`${cell}\` is not an area name.`, 'Area names are words; use `.` for an empty cell.', 'invalid-areas')
    }
  }
  const width = (rows[0] as string[]).length
  if (rows.some((r) => r.length !== width)) return err('Every row of `areas` needs the same number of cells.', undefined, 'invalid-areas')
  const boxes = new Map<string, { r0: number; r1: number; c0: number; c1: number; n: number }>()
  rows.forEach((row, r) =>
    row.forEach((cell, c) => {
      if (cell === '.') return
      const b = boxes.get(cell)
      if (!b) boxes.set(cell, { r0: r, r1: r, c0: c, c1: c, n: 1 })
      else {
        b.r0 = Math.min(b.r0, r)
        b.r1 = Math.max(b.r1, r)
        b.c0 = Math.min(b.c0, c)
        b.c1 = Math.max(b.c1, c)
        b.n += 1
      }
    }),
  )
  for (const [name, b] of boxes) {
    if (b.n !== (b.r1 - b.r0 + 1) * (b.c1 - b.c0 + 1)) return err(`Area \`${name}\` is not a rectangle.`, 'Each name must cover a rectangular block of cells.', 'invalid-areas')
  }
  return ok(rows.map((r) => r.map((c) => (c === '.' ? null : c))))
}

const FLOW_HINT = 'Write `N`, "N MIN", "fit SIZE", "fit MIN->MAX" or "fit SIZE max N".'

/** `cols` on `grid.flow` (RULEBOOK §15.2, D8c, D8g). */
export function parseFlowCols(lit: Literal): Result<FlowCols> {
  if (lit.type === 'number') {
    if (!Number.isInteger(lit.value) || lit.value < 1) return err(`\`${lit.raw}\` is not a whole number of columns.`, FLOW_HINT)
    return ok({ mode: 'count', max: lit.value })
  }
  if (lit.type !== 'string') return err('Flow columns are a number or a quoted string.', FLOW_HINT)
  const s = lit.value.trim().replace(/\s+/g, ' ')
  let m = /^(\d+)$/.exec(s)
  if (m && Number(m[1]) >= 1) return ok({ mode: 'count', max: Number(m[1]) })
  m = /^(\d+) (\S+)$/.exec(s)
  if (m) {
    const min = parseSize(m[2] as string)
    if (Number(m[1]) >= 1 && min !== null) return ok({ mode: 'count', max: Number(m[1]), min })
  }
  m = /^fit (\S+)$/.exec(s)
  if (m) {
    const w = m[1] as string
    const min = parseSize(w)
    if (min !== null) return ok({ mode: 'fit', min })
    const r = sizeRange(w)
    if (r) return ok({ mode: 'fit', min: r.min, max: r.max })
  }
  m = /^fit (\S+) max (\d+)$/.exec(s)
  if (m) {
    const min = parseSize(m[1] as string)
    if (min !== null && Number(m[2]) >= 1) return ok({ mode: 'fit', min, maxCount: Number(m[2]) })
  }
  return err(`\`${lit.value}\` is not a flow column rule.`, FLOW_HINT)
}

/** `rows` on `grid.flow`: auto or "fixed SIZE". */
export function parseFlowRows(lit: Literal): Result<FlowRows> {
  const s = lit.type === 'string' || lit.type === 'ident' ? lit.value.trim() : null
  if (s === 'auto') return ok({ mode: 'auto' })
  const m = s === null ? null : /^fixed\s+(\S+)$/.exec(s)
  const size = m ? parseSize(m[1] as string) : null
  if (size !== null) return ok({ mode: 'fixed', size })
  return err('Flow rows are `auto` or "fixed SIZE".')
}

/** `fill` (RULEBOOK §15.3, D8d). */
export function parseFill(lit: Literal): Result<Fill> {
  const hint = 'Write `viewport`, `parent`, a length, `MIN->MAX` or "SIZE max".'
  if (lit.type === 'ident' || lit.type === 'string') {
    const s = lit.value.trim()
    if (s === 'viewport' || s === 'parent') return ok({ mode: s })
    const m = /^(\S+)\s+max$/.exec(s)
    if (m) {
      const max = parseSize(m[1] as string)
      if (max !== null) return ok({ mode: 'max', max })
    }
    const size = parseSize(s)
    if (size !== null) return ok({ mode: 'fixed', size })
    const r = sizeRange(s)
    if (r) return ok({ mode: 'range', ...r })
    return err(`\`${s}\` is not a fill rule.`, hint)
  }
  if (lit.type === 'length') return ok({ mode: 'fixed', size: lit.px })
  if (lit.type === 'range' && lit.from.type === 'length' && lit.to.type === 'length' && lit.from.px <= lit.to.px) {
    return ok({ mode: 'range', min: lit.from.px, max: lit.to.px })
  }
  return err('Invalid fill rule.', hint)
}

/** `col`/`row` on a `grid.fixed` child: N or N->M, 1-based and inclusive (D8f). */
export function parsePlacement(lit: Literal): Result<Placement> {
  const whole = (l: Literal) => l.type === 'number' && Number.isInteger(l.value) && l.value >= 1
  if (lit.type === 'number' && whole(lit)) return ok({ start: lit.value, end: lit.value })
  if (lit.type === 'range' && whole(lit.from) && whole(lit.to)) {
    const start = (lit.from as { value: number }).value
    const end = (lit.to as { value: number }).value
    if (start > end) return err(`\`${lit.raw}\` runs backwards.`, `Write \`${end}->${start}\`.`)
    return ok({ start, end })
  }
  return err('Placement is a track number or an inclusive range such as `2->4` (1-based).')
}

/** `span`: N slots or full. */
export function parseSpan(lit: Literal): Result<number | 'full'> {
  if (lit.type === 'number' && Number.isInteger(lit.value) && lit.value >= 1) return ok(lit.value)
  if ((lit.type === 'ident' || lit.type === 'string') && lit.value === 'full') return ok('full')
  return err('`span` is a whole number or `full`.')
}

/** `ratio`: a positive number or "W:H". */
export function parseRatio(lit: Literal): Result<number> {
  if (lit.type === 'number' && lit.value > 0) return ok(lit.value)
  if (lit.type === 'string') {
    const m = /^\s*(\d+(?:\.\d+)?)\s*[:/]\s*(\d+(?:\.\d+)?)\s*$/.exec(lit.value)
    if (m && Number(m[1]) > 0 && Number(m[2]) > 0) return ok(Number(m[1]) / Number(m[2]))
  }
  return err('`ratio` is width / height: a number such as `1.5` or a string such as "16:9".')
}

/** `options="A | B | C"`. */
export function parseOptions(lit: Literal): Result<string[]> {
  if (lit.type !== 'string') return err('`options` is a quoted list such as "Small | Medium | Large".')
  const items = lit.value
    .split('|')
    .map((s) => s.trim())
    .filter((s) => s !== '')
  if (items.length === 0) return err('`options` is empty.')
  return ok(items)
}
