/** JotData 0.1. Source files, including imports, are supplied by the caller. */
type Scalar = null | boolean | number | string
export type JotDataValue = Scalar | JotDataObject | JotDataValue[]
export interface JotDataObject { [key: string]: JotDataValue }

export interface JotDataOptions {
  /** Logical name of this source, e.g. "app/main.jd". Defaults to "main.jd". */
  filename?: string
  /** Read-only namespace of other sources, keyed by logical path, e.g. "app/lib.jd". */
  files?: Readonly<Record<string, string>>
  /** Optional fallback for missing map entries. Receives a namespace-relative POSIX path. */
  readFile?: (path: string) => string | undefined
}

export interface JotDataDocument {
  /** Display name only. No extra property is inserted into the data. */
  readonly name?: string
  /** Resolved values maintain sharing, including cycles between concrete objects. */
  readonly root: JotDataValue
  /** Labels belong to directly declared object items in this specific array. */
  readonly labels: Pick<WeakMap<JotDataValue[], Readonly<Record<string, JotDataObject>>>, 'get'>
  /** Copy to JSON-compatible data, expanding shared values and rejecting cycles. */
  project(): JotDataValue
}

export class JotDataError extends SyntaxError {
  constructor(readonly code: string, readonly file: string, readonly line: number, readonly detail: string) {
    super(`${file}:${line} [${code}] ${detail}`)
    this.name = 'JotDataError'
  }
}

type Site = { file: string; line: number }
function fail(site: Site, code: string, detail: string): never {
  throw new JotDataError(code, site.file, site.line, detail)
}

// Host budgets apply across one entire read. They are independent of the JD grammar.
const MAX_CHARS = 2 * 1024 * 1024
const MAX_VALUES = 50_000
const MAX_DEPTH = 64
const MAX_FILES = 64
const MAX_LINE_CHARS = 65_536
const KEY = /^[A-Za-z_][\w-]*$/
const NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/
const QUOTED = /^"(?:[^"\\]|\\.)*"/
const dictionary = <T>(): Record<string, T> => Object.create(null)

interface RawObject { [key: string]: Raw }
type Raw = Scalar | RawObject | Raw[] | Link
interface Unit {
  file: string
  name?: string
  root?: Raw
  imports: Map<string, Unit>
}

class Link {
  active = false
  result?: Exclude<Raw, Link>
  constructor(readonly at: Site, readonly unit: Unit, readonly path: (string | number)[]) {}
}

function unquote(s: string, at: Site): string {
  try {
    const value = JSON.parse(s)
    if (typeof value === 'string') return value
  } catch { /* report the location in the JD source */ }
  fail(at, 'bad-quote', 'Use double quotes and JSON escapes for a string.')
}

/** Locate a delimiter outside of any quoted strings, including reference keys. */
function cut(s: string, boundary: RegExp, at: Site): number {
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '"') {
      const literal = QUOTED.exec(s.slice(i))
      if (!literal) fail(at, 'bad-quote', 'Close the quoted string.')
      i += literal[0].length - 1
    } else if (boundary.test(s[i]!)) return i
  }
  return s.length
}

function reference(s: string, at: Site, unit: Unit): Link {
  const path: (string | number)[] = []
  let rest = s.slice(1)
  do {
    if (path.length >= MAX_DEPTH) fail(at, 'limit', 'Reference path is too deep.')
    const bracket = /^\[(0|[1-9][0-9]*|"(?:[^"\\]|\\.)*")\]/.exec(rest)
    if (bracket) {
      const key = bracket[1]!
      const value = key.startsWith('"') ? unquote(key, at) : Number(key)
      if (typeof value === 'number' && !Number.isSafeInteger(value)) fail(at, 'bad-path', 'Array index is too large.')
      path.push(value)
      rest = rest.slice(bracket[0].length)
    } else {
      const part = (path.length ? /^\.([A-Za-z_][\w-]*)/ : /^([A-Za-z_][\w-]*)/).exec(rest)
      if (!part) fail(at, 'bad-path', 'Use a field, a quoted bracket key or an unsigned array index after &.')
      path.push(part[1]!)
      rest = rest.slice(part[0].length)
    }
  } while (rest)
  return new Link(at, unit, path)
}

function atom(s: string, inline: boolean, at: Site, unit: Unit, manifest: boolean): Scalar | Link {
  if (!s) fail(at, 'missing-value', 'Supply a value, "" for an empty string or null.')
  if (s[0] === '"') return unquote(s, at)
  if (s[0] === '&') {
    if (manifest) fail(at, 'manifest-reference', 'Use a literal value in jotkit.jd. References are unavailable here.')
    return reference(s, at, unit)
  }
  if (s === 'true' || s === 'false') return s === 'true'
  if (s === 'null') return null
  if (NUMBER.test(s)) {
    const n = Number(s)
    const underflow = n === 0 && /[1-9]/.test(s.split(/[eE]/, 1)[0]!)
    if (!Number.isFinite(n) || Math.abs(n) > Number.MAX_SAFE_INTEGER || underflow) {
      fail(at, 'number-range', 'Number out of range. Quote it to preserve its digits as text.')
    }
    return n
  }
  if (/^-?0\d/.test(s)) fail(at, 'leading-zero', 'Quote a value with leading zeros to preserve it as text.')
  if (/^[#>\[\]]/.test(s) || /["|]/.test(s) || (inline && /[\s,:\[\]]/.test(s))) {
    fail(at, 'quote-text', 'Quote this value, or check the separators between fields.')
  }
  return s
}

/** @internal Tap source identities during review only. Do not project or walk
 * the resolved graph. Two equal values can occupy different source slots. */
export interface JotDataObserver {
  root(node: unknown, at: Site, entry: boolean): void
  slot(parent: object, key: string | number, value: unknown, at: Site, label?: string): void
  link(node: object, path: readonly (string | number)[], parent: object | string, labelled: boolean): void
}

function read(source: string, options: JotDataOptions, manifest: boolean, observe?: JotDataObserver): JotDataDocument {
  const filename = options.filename ?? 'main.jd'
  const files = options.files ?? {}
  const units = new Map<string, Unit>()
  const loading = new Set<string>()
  const labels = new WeakMap<Raw[], RawObject>()
  const origins = new WeakMap<RawObject, Map<string, number>>()
  const links: Link[] = []
  // Resolution happens after input validation. Store only the slots that need patching.
  const patches: (() => void)[] = []
  let chars = 0, values = 0

  function load(file: string, from: Site): Unit {
    if (loading.has(file)) fail(from, 'import-cycle', `Circular import of ${file}.`)
    const known = units.get(file)
    if (known) return known
    if (units.size >= MAX_FILES) fail(from, 'limit', 'Too many imported JD files.')
    let text: string | undefined
    if (file === filename) text = source
    else if (Object.hasOwn(files, file)) text = files[file]
    else if (options.readFile) {
      if (file.split('/').some(part => !/^[\w.-]+$/.test(part) || part === '..' || part === '.')) {
        fail(from, 'import-path', 'Use a namespace-relative filename for the host JD reader.')
      }
      try { text = options.readFile(file) }
      catch (e) { fail(from, 'import-read', e instanceof Error ? e.message : 'The host denied this file.') }
    }
    if (typeof text !== 'string') fail(from, 'missing-file', `No JD source supplied for ${file}.`)
    chars += text.length
    if (chars > MAX_CHARS) fail(from, 'limit', 'JotData input exceeds the source budget.')
    const unit: Unit = { file, imports: new Map() }
    units.set(file, unit)
    loading.add(file)
    const stack: (RawObject | Raw[])[] = []
    const imports = dictionary<Raw>()
    let indent: string | undefined, pendingImport: number | undefined
    let at: Site = { file, line: 1 }

    function count() {
      if (++values > MAX_VALUES) fail(at, 'limit', 'Too many JotData values.')
    }
    function put(obj: RawObject, key: string, value: Raw) {
      let lines = origins.get(obj)
      if (!lines) origins.set(obj, lines = new Map())
      const first = lines.get(key)
      if (first !== undefined) fail(at, 'duplicate', `Duplicate ${JSON.stringify(key)}. First declared on line ${first}.`)
      if (obj === unit.root && Object.hasOwn(imports, key)) fail(at, 'alias-collision', 'An import hides a root field.')
      lines.set(key, at.line)
      obj[key] = value
      if (value instanceof Link) patches.push(() => { obj[key] = resolve(value) })
    }
    function scalar(s: string, inline = false) {
      count()
      const value = atom(s, inline, at, unit, manifest)
      if (value instanceof Link) links.push(value)
      return value
    }
    function fields(obj: RawObject, s: string, inline = false) {
      do {
        const key = /^("(?:[^"\\]|\\.)*"|[A-Za-z_][\w-]*)[ \t]*:[ \t]*/.exec(s)
        if (!key) fail(at, 'bad-key', 'Expected a key followed by a colon and a value.')
        const raw = key[1]!
        const name = raw[0] === '"' ? unquote(raw, at) : raw
        s = s.slice(key[0].length)
        const end = inline ? cut(s, /\s/, at) : s.length
        const value = scalar(s.slice(0, end), inline)
        if (obj === imports) {
          if (!KEY.test(name) || typeof value !== 'string' || !/^\.\/(?:[\w.-]+\/)*[\w.-]+\.jd$/.test(value)
              || value.split('/').slice(1).some(segment => segment === '.' || segment === '..')) {
            fail(at, 'import-path', 'Bind a plain alias to a path such as "./lib/settings.jd".')
          }
          pendingImport = undefined
        }
        put(obj, name, value)
        if (obj !== imports) observe?.slot(obj, name, value, at)
        s = s.slice(end).trimStart()
      } while (s)
    }
    function append(items: Raw[], s: string) {
      while (s) {
        if (!/^\|(?:[ \t]|$)/.test(s)) fail(at, 'bad-pipe', 'Start each array value with a pipe and a space.')
        s = s.slice(1).trimStart()
        const end = cut(s, /\|/, at)
        const value = scalar(s.slice(0, end).trimEnd())
        const index = items.push(value) - 1
        observe?.slot(items, index, value, at)
        if (value instanceof Link) patches.push(() => { items[index] = resolve(value) })
        s = s.slice(end)
      }
    }
    function finishImport() {
      if (pendingImport !== undefined) fail({ file, line: pendingImport }, 'empty-import', 'Supply at least one import alias.')
    }

    // Avoid allocating one array slot per newline for a mostly blank file.
    let lineNumber = 0
    for (const match of text.replace(/^\uFEFF/, '').matchAll(/([^\r\n]*)(?:\r\n?|\n|$)/g)) {
      const line = match[1]!
      lineNumber++
      if (!line) continue
      at = { file, line: lineNumber }
      if (line.length > MAX_LINE_CHARS) fail(at, 'limit', 'JotData line is too long.')
      if (!line.trim()) continue
      const pre = /^[ \t]*/.exec(line)![0]
      if (pre) indent ??= pre[0]
      const depth = pre.length / (indent === '\t' ? 1 : 2)
      if (!Number.isInteger(depth) || depth > stack.length || (indent === '\t' ? pre.includes(' ') : pre.includes('\t'))) {
        fail(at, 'indent', 'Use one tab or two spaces per level consistently, nesting only under blocks.')
      }
      if (depth > MAX_DEPTH) fail(at, 'limit', 'JotData nesting limit exceeded.')
      if (depth === 0) {
        finishImport()
        if (unit.root !== undefined) fail(at, 'extra-root', 'Expected a single data root.')
      }
      stack.length = depth
      const parent = stack[depth - 1]
      const s = line.slice(pre.length).trimEnd()
      if (manifest && depth === 0 && /^[|>](?:[ \t]|$)/.test(s)) {
        fail(at, 'manifest-root', 'Start jotkit.jd with >> jotkit for an object document.')
      }
      if (depth === 0 && /^\|(?:[ \t]|$)/.test(s)) {
        unit.root = scalar(s.slice(1).trimStart())
        observe?.root(unit.root, at, file === filename)
        continue
      }
      const marker = /^(>>|>|#)(?:[ \t]+([\s\S]*)|$)/.exec(s)
      if (!marker) {
        if (!parent) fail(at, 'root', 'Start JotData with >> for an object, > for an array, or | for a value.')
        if (Array.isArray(parent)) append(parent, s)
        else fields(parent, s)
        continue
      }
      const kind = marker[1]!
      if ((depth > 0 && kind === '>>') || (depth === 0 && kind === '#') || parent === imports) {
        fail(at, 'bad-header', 'Use >> only at the root, # for nested objects and > for arrays.')
      }
      count()
      const header = marker[2] ?? ''
      const end = cut(header, kind === '>' ? /\|/ : /\[/, at)
      const raw = header.slice(0, end).trim()
      const tail = header.slice(end)
      if (raw && raw[0] !== '"' && !/^[A-Za-z0-9_-]+(?: [A-Za-z0-9_-]+)*$/.test(raw)) {
        fail(at, 'quote-name', 'Double-quote a name containing punctuation.')
      }
      const name = raw[0] === '"' ? unquote(raw, at) : raw || undefined
      let node: RawObject | Raw[] = kind === '>' ? [] : dictionary<Raw>()
      if (!parent) {
        if (kind === '>>' && raw === 'import') {
          if (manifest) fail(at, 'manifest-import', 'Declare settings directly in jotkit.jd. JD imports are unavailable here.')
          pendingImport = at.line
          node = imports
        } else {
          unit.name = name
          unit.root = node
          observe?.root(node, at, file === filename)
        }
      } else if (Array.isArray(parent)) {
        if (name !== undefined) {
          if (Array.isArray(node)) fail(at, 'named-array-item', 'Only object items can have labels.')
          if (manifest) fail(at, 'manifest-label', 'Use an anonymous array item or a named field in jotkit.jd.')
          if (parent === unit.root && Object.hasOwn(imports, name)) fail(at, 'alias-collision', 'An import hides a root label.')
          let local = labels.get(parent)
          if (!local) labels.set(parent, local = dictionary<Raw>())
          put(local, name, node)
        }
        parent.push(node)
        observe?.slot(parent, parent.length - 1, node, at, name)
      } else {
        if (name === undefined) fail(at, 'missing-name', 'Supply a field name for this block.')
        put(parent, name, node)
        observe?.slot(parent, name, node, at)
      }
      if (Array.isArray(node)) append(node, tail)
      else if (tail) {
        if (!tail.endsWith(']') || !tail.slice(1, -1).trim()) fail(at, 'brackets', 'Use a nonempty group such as [cost: 8].')
        fields(node, tail.slice(1, -1).trim(), true)
      }
      stack.push(node)
    }
    finishImport()
    if (unit.root === undefined) fail(at, 'missing-root', 'Expected one data root after any imports.')
    const dir = file.slice(0, file.lastIndexOf('/') + 1)
    for (const [key, path] of Object.entries(imports)) {
      const target = dir + (path as string).slice(2)
      const line = origins.get(imports)!.get(key)!
      unit.imports.set(key, load(target, { file, line }))
    }
    loading.delete(file)
    return unit
  }

  // Follow only links, never the contents of a concrete object or array. A loop
  // of links has no value, but an object can validly contain a link to itself.
  function resolve(value: Raw, depth = 0): Exclude<Raw, Link> {
    if (!(value instanceof Link)) return value
    if (value.result !== undefined) return value.result
    const { at, unit, path } = value
    if (value.active) fail(at, 'link-cycle', 'Reference loop without a concrete value.')
    if (depth > MAX_DEPTH) fail(at, 'limit', 'Too many consecutive references.')
    value.active = true
    const alias = typeof path[0] === 'string' ? unit.imports.get(path[0]) : undefined
    let x = resolve((alias ?? unit).root!, depth + 1)
    let labelled = false
    if (alias && path.length === 1) observe?.link(value, path, alias.file, false)
    for (let i = alias ? 1 : 0; i < path.length; i++) {
      const key = path[i]!
      let next: Raw | undefined
      if (typeof key === 'number') {
        if (!Array.isArray(x)) fail(at, 'index-type', 'Only an array can be indexed by position.')
        if (key < x.length) next = x[key]
      } else if (Array.isArray(x)) {
        labelled = true
        next = labels.get(x)?.[key]
      }
      else if (x && typeof x === 'object') next = x[key]
      if (next === undefined) fail(at, 'missing-target', `Unknown reference segment ${JSON.stringify(key)}.`)
      const resolved = resolve(next, depth + 1)
      if (i + 1 === path.length) observe?.link(value, path, x as object, labelled)
      x = resolved
    }
    value.active = false
    return value.result = x
  }

  const start = { file: filename, line: 1 }
  const main = load(filename, start)
  for (const link of links) resolve(link)
  for (const patch of patches) patch()
  const root = resolve(main.root!) as JotDataValue
  return {
    root, name: main.name,
    labels: labels as JotDataDocument['labels'],
    project: () => project(root, start),
  }
}

/** Projection copies shared nodes. Limit the resulting tree even for a small input graph. */
function project(root: JotDataValue, at: Site): JotDataValue {
  const active = new Set<object>()
  let nodes = 0, chars = 0
  function copy(value: JotDataValue): JotDataValue {
    if (typeof value === 'string') chars += value.length
    if (++nodes > MAX_VALUES * 3 || chars > MAX_CHARS * 4 || active.size > MAX_DEPTH * 2) {
      fail(at, 'limit', 'Expanded JotData exceeds the projection budget.')
    }
    if (!value || typeof value !== 'object') return value
    if (active.has(value)) fail(at, 'graph-cycle', 'Cannot project cyclic JotData to a tree.')
    active.add(value)
    const result = Array.isArray(value) ? value.map(copy) : Object.fromEntries(
      Object.entries(value).map(([k, v]) => {
        chars += k.length
        return [k, copy(v)]
      }),
    )
    active.delete(value)
    return result
  }
  return copy(root)
}

export function parseJotData(source: string, options: JotDataOptions = {}): JotDataDocument {
  return read(source, options, false)
}

/** @internal Observations are usable only when the entire read succeeded. */
export function observeJotData(source: string, options: JotDataOptions, observer: JotDataObserver) {
  read(source, options, false, observer)
}

/** A manifest is a self-contained, editable object. Project settings are validated by the host. */
export function parseJotManifest(source: string): Record<string, unknown> {
  return read(source, { filename: 'jotkit.jd' }, true).root as JotDataObject
}
