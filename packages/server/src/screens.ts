/**
 * Where screens come from: a `Record<route, source>` (works anywhere, including
 * serverless runtimes) or a folder of `.jot` files (Node, Bun, Deno).
 */
import { type Route, parsePattern, routeForFile, sortRoutes } from './routes'

export interface ScreenRoute extends Route {
  /** Shown in diagnostics: the file path relative to the folder, or the route. */
  file: string
}

export interface ScreenSource {
  source: string
  /** Changes whenever the source does; used to cache compiled templates. */
  version: string
}

export interface ProjectConfig {
  text: string
  /** Shown in diagnostics from the config. */
  path: string
  version: string
}

export interface ScreenSet {
  /** Routes, sorted for matching. In development a folder is scanned again on each call. */
  routes(): Promise<ScreenRoute[]>
  read(route: ScreenRoute): Promise<ScreenSource>
  config(): Promise<ProjectConfig | undefined>
  /**
   * Calls `onChange` when a file of the set changes (development only; a
   * record never changes). Resolves to a function that stops watching.
   */
  watch?(onChange: () => void): Promise<() => void>
}

/** Screens given as `{ "/": source, "/products/:id": source }`. */
export function recordScreens(screens: Record<string, string>, projectConfig?: string): ScreenSet {
  const routes = sortRoutes(
    Object.keys(screens).map((pattern) => ({ pattern, segments: parsePattern(pattern), file: pattern })),
  )
  const config = projectConfig === undefined ? undefined : { text: projectConfig, path: 'jotl.config.jot', version: 'static' }
  return {
    routes: async () => routes,
    read: async (route) => ({ source: screens[route.pattern] as string, version: 'static' }),
    config: async () => config,
  }
}

type Fs = typeof import('node:fs/promises')
type Path = typeof import('node:path')

/**
 * Screens in a folder. Files and folders whose names start with `_` or `.` are
 * not routes. The nearest `jotl.config.jot` at or above the folder is the
 * project config (D15). With `dev`, the folder is scanned and files are
 * checked for changes on every request; otherwise they are read once.
 */
export function folderScreens(dir: string, dev: boolean): ScreenSet {
  let modules: Promise<{ fs: Fs; path: Path }> | undefined
  const load = () => (modules ??= Promise.all([import('node:fs/promises'), import('node:path')]).then(([fs, path]) => ({ fs, path })))

  let scanned: Promise<ScreenRoute[]> | undefined
  const sources = new Map<string, ScreenSource & { mtime: number }>()
  let configPath: Promise<string | undefined> | undefined
  let configCache: (ProjectConfig & { mtime: number }) | undefined

  const scan = async (): Promise<ScreenRoute[]> => {
    const { fs, path } = await load()
    const root = path.resolve(dir)
    const found = new Map<string, string>()
    const walk = async (rel: string): Promise<void> => {
      const entries = await fs.readdir(path.join(root, rel), { withFileTypes: true })
      for (const e of entries) {
        if (e.name.startsWith('.') || e.name.startsWith('_') || e.name === 'node_modules') continue
        const child = rel === '' ? e.name : `${rel}/${e.name}`
        if (e.isDirectory()) await walk(child)
        else if (e.isFile() && e.name.endsWith('.jot') && e.name !== 'jotl.config.jot') {
          const pattern = routeForFile(child)
          if (!pattern) continue
          const other = found.get(pattern)
          if (other) throw new Error(`Both ${other} and ${child} are the route ${pattern}.`)
          found.set(pattern, child)
        }
      }
    }
    await walk('')
    return sortRoutes([...found].map(([pattern, file]) => ({ pattern, segments: parsePattern(pattern), file })))
  }

  /** The nearest `jotl.config.jot` at or above the folder. */
  const findConfig = (): Promise<string | undefined> =>
    (configPath ??= (async () => {
      const { fs, path } = await load()
      let current = path.resolve(dir)
      while (true) {
        const candidate = path.join(current, 'jotl.config.jot')
        try {
          await fs.access(candidate)
          return candidate
        } catch {
          const parent = path.dirname(current)
          if (parent === current) return undefined
          current = parent
        }
      }
    })())

  return {
    async routes() {
      if (dev) return scan()
      return (scanned ??= scan())
    },

    async read(route) {
      const { fs, path } = await load()
      const full = path.join(path.resolve(dir), route.file)
      const cached = sources.get(full)
      if (cached && !dev) return cached
      const mtime = (await fs.stat(full)).mtimeMs
      if (cached && cached.mtime === mtime) return cached
      const source = await fs.readFile(full, 'utf8')
      const entry = { source, version: `${mtime}:${source.length}`, mtime }
      sources.set(full, entry)
      return entry
    },

    async config() {
      const { fs, path } = await load()
      const file = await findConfig()
      if (!file) return undefined
      if (configCache && !dev) return configCache
      const mtime = (await fs.stat(file)).mtimeMs
      if (configCache && configCache.mtime === mtime) return configCache
      const text = await fs.readFile(file, 'utf8')
      configCache = { text, path: path.relative(path.resolve(dir), file) || 'jotl.config.jot', version: `${mtime}:${text.length}`, mtime }
      return configCache
    },

    async watch(onChange) {
      const [{ watch }, { fs, path }] = await Promise.all([import('node:fs'), load()])
      const root = path.resolve(dir)
      let timer: ReturnType<typeof setTimeout> | undefined
      // Editors write a file in several steps (temp file, rename); report once.
      const changed = (_event: string, name: string | Buffer | null): void => {
        const base = name ? path.basename(String(name)) : ''
        if (base.startsWith('.') || base.endsWith('~') || base.endsWith('.swp') || /^\d+$/.test(base)) return
        clearTimeout(timer)
        timer = setTimeout(onChange, 40)
      }
      const watchers: import('node:fs').FSWatcher[] = []
      try {
        watchers.push(watch(root, { recursive: true }, changed))
      } catch {
        // No recursive watching on this platform (Node 18 on Linux): watch each folder.
        const walk = async (folder: string): Promise<void> => {
          watchers.push(watch(folder, changed))
          for (const e of await fs.readdir(folder, { withFileTypes: true })) {
            if (e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules') await walk(path.join(folder, e.name))
          }
        }
        await walk(root)
      }
      const config = await findConfig()
      if (config && !config.startsWith(root + path.sep)) watchers.push(watch(config, changed))
      for (const w of watchers) w.unref()
      return () => {
        clearTimeout(timer)
        for (const w of watchers) w.close()
      }
    },
  }
}
