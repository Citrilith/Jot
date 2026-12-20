import { randomUUID } from 'node:crypto'
import { closeSync, fchmodSync, linkSync, lstatSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export interface FileEdit { path: string; original: string; source: string }

export function readSource(path: string): string {
  const bytes = readFileSync(path)
  const source = bytes.toString('utf8')
  if (!Buffer.from(source).equals(bytes)) throw new Error(path + ' must be UTF-8.')
  return source
}

/** Install a new manifest without overwriting a concurrently created one. */
export function createFile(path: string, source: string): void {
  const temporary = join(dirname(path), '.jot-' + randomUUID() + '.tmp')
  const fd = openSync(temporary, 'wx', 0o600)
  try {
    try { writeFileSync(fd, source, 'utf8') } finally { closeSync(fd) }
    linkSync(temporary, path)
  } finally {
    try { unlinkSync(temporary) } catch { /* Best effort cleanup. */ }
  }
}

/** Replace only ordinary, single-link files matching the preview. Staging in
 * the same directory lets rename install a complete file atomically. */
export function replaceFile(change: FileEdit): void {
  const { path, original, source } = change
  if (source === original) return
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.nlink !== 1) throw new Error('Refusing to replace a link or non-file at ' + path)
  const temporary = join(dirname(path), '.jot-' + randomUUID() + '.tmp')
  const fd = openSync(temporary, 'wx', 0o600)
  try {
    try {
      writeFileSync(fd, source, 'utf8')
      fchmodSync(fd, stat.mode & 0o777)
    } finally {
      closeSync(fd)
    }
    const current = lstatSync(path)
    if (stat.dev !== current.dev || stat.ino !== current.ino || current.nlink !== 1 || readSource(path) !== original) {
      throw new Error('File changed while preparing edits. Rerun the preview for ' + path)
    }
    renameSync(temporary, path)
  } catch (error) {
    try { unlinkSync(temporary) } catch { /* Keep the original error. */ }
    throw error
  }
}
