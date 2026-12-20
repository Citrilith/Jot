import { lstatSync, readFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { parseJotData, type JotDataOptions, type JotDataDocument } from '../jotdata'
import { manifestNames } from '../manifest'

export function hasManifest(dir: string) {
  return manifestNames.some(name => lstatSync(join(dir, name), { throwIfNoEntry: false }))
}

export function readTextFile(path: string): string {
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.size > 8 * 1024 * 1024) throw new Error('Expected a regular file up to 8 MiB at ' + path)
  return new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(path))
}

/** Data imports stay below the entry directory and cannot enter nested projects. */
export function readDataDocument(path: string, source?: string, buffer?: (file: string) => string | undefined): JotDataDocument {
  return parseJotData(source ?? readTextFile(path), dataOptions(path,buffer))
}

export function dataOptions(path: string, buffer?: (file: string) => string | undefined): JotDataOptions {
  const root = dirname(resolve(path))
  return {
    filename: basename(path),
    readFile(name) {
      const parts = name.split('/')
      if (!name.endsWith('.jd') || parts.some(p => !/^[\w.-]+$/.test(p) || p === '.' || p === '..')) return
      let folder = root
      for (const part of parts.slice(0, -1)) {
        folder = join(folder, part)
        if (!lstatSync(folder, { throwIfNoEntry: false })?.isDirectory() || hasManifest(folder)) return
      }
      const file = join(root, name)
      const stat = lstatSync(file, { throwIfNoEntry: false })
      if (stat && !stat.isFile()) return
      return buffer?.(file) ?? (stat ? readTextFile(file) : undefined)
    },
  }
}
