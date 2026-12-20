import { starterManifest, parseProjectManifest } from '../manifest'
import { hasManifest } from './data'
import { lstatSync, readdirSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { projectSettings, resolveProject } from '../project'
import { migrateJot, type Migration } from '../tooling/migrate'
import { formatDiagnostic } from '../v05/diagnostics'
import { findProjectConfig } from './v05'
import { type FileEdit, createFile, readSource, replaceFile } from './edits'

interface Plan extends FileEdit, Migration {}

/** The language pass only changes tokens on their own lines. Show a compact
 * unified diff with one context line either side of each group. */
export function previewDiff(change: FileEdit, name: string, create = false): string {
  if (change.original === change.source) return ''
  const lines = (text: string) => text.match(/[^\r\n]*(?:\r\n|\n|\r)|[^\r\n]+$/g) ?? []
  const a = lines(change.original), b = lines(change.source)
  const result = ['--- ' + (create ? '/dev/null' : 'a/' + name), '+++ b/' + name]
  function line(prefix: string, value: string) {
    result.push(prefix + value.replace(/\r?\n$|\r$/, ''))
    if (!/[\r\n]$/.test(value)) result.push('\\ No newline at end of file')
  }
  if (a.length !== b.length) {
    result.push('@@ -' + (a.length ? 1 : 0) + ',' + a.length + ' +1,' + b.length + ' @@')
    a.forEach(s => line('-', s))
    b.forEach(s => line('+', s))
  } else {
    let i = 0
    while (i < a.length) {
      if (a[i] === b[i]) { i++; continue }
      const start = Math.max(0, i - 1)
      let end = Math.min(i + 2, a.length)
      for (; i < a.length && i <= end + 1; i++) if (a[i] !== b[i]) end = Math.min(i + 2, a.length)
      const range = (start + 1) + ',' + (end - start)
      result.push('@@ -' + range + ' +' + range + ' @@')
      let j = start
      while (j < end) {
        if (a[j] === b[j]) { line(' ', a[j++]!); continue }
        const begin = j
        while (j < end && a[j] !== b[j]) line('-', a[j++]!)
        for (let k = begin; k < j; k++) line('+', b[k]!)
      }
    }
  }
  return result.join('\n') + '\n'
}

function collect(dir: string): string[] {
  const files: string[] = []
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.git', '.dart_tool'].includes(item.name)) continue
    const path = join(dir, item.name)
    if (item.isDirectory()) {
      if (!hasManifest(path)) files.push(...collect(path))
    } else if (item.name.endsWith('.jot') && item.name !== 'jotl.config.jot') {
      if (!item.isFile()) throw new Error('Check this linked or special source before migration. ' + path)
      files.push(path)
    }
  }
  return files.sort()
}

function pin(path: string, create: boolean, profile: string): FileEdit {
  if (create) return { path, original: '', source: starterManifest(profile) }
  const original = readSource(path)
  const field = path.endsWith('.jd') ? /((?:^|[\s\[])(?:"edition"|edition)\s*:\s*)"0\.5"/g : /("edition"\s*:\s*)"0\.5"/g
  const source = original.replace(field, '$1"0.6"')
  const parse = (s: string) => parseProjectManifest(s, path)
  const expected = { ...parse(original), edition: '0.6' }
  if (original.match(field)?.length !== 1 || JSON.stringify(parse(source)) !== JSON.stringify(expected)) {
    throw new Error('The manifest needs a single unambiguous edition property. ' + path)
  }
  return { path, original, source }
}

/** Never install the new edition until every source has passed both checks.
 * Roll back ordinary I/O failures without overwriting a concurrent edit. */
function applyProject(plans: Plan[], manifest: FileEdit, create: boolean) {
  const installed: FileEdit[] = []
  if (create && hasManifest(dirname(manifest.path))) throw new Error('Project manifest changed during migration.')
  const all = create ? plans : [...plans, manifest]
  for (const change of all) {
    const stat = lstatSync(change.path)
    if (!stat.isFile() || stat.nlink !== 1 || readSource(change.path) !== change.original) {
      throw new Error('A linked or modified file prevents migration. ' + change.path)
    }
  }
  try {
    for (const entry of all) {
      if (entry.source === entry.original) continue
      replaceFile(entry)
      installed.push(entry)
    }
    if (create) {
      if (hasManifest(dirname(manifest.path))) throw new Error('Project manifest changed during migration.')
      createFile(manifest.path, manifest.source)
    }
  } catch (error) {
    const failures: string[] = []
    for (const entry of installed.reverse()) {
      try { replaceFile({ path: entry.path, source: entry.original, original: entry.source }) }
      catch { failures.push(entry.path) }
    }
    if (failures.length) throw new Error(String(error) + '\nReview files changed during rollback. ' + failures.join(', '))
    throw error
  }
}

export function runMigration(args: string[]) {
  const { values, positionals } = parseArgs({
    args, allowPositionals: true, options: {
      from: { type: 'string' }, to: { type: 'string' }, profile: { type: 'string' },
      remote: { type: 'boolean' }, write: { type: 'boolean' }, json: { type: 'boolean' },
    },
  })
  if (positionals.length > 1) throw new Error('Choose a single project directory or a .jot file to preview.')
  if (values.from !== '0.5' || values.to !== '0.6') throw new Error('The supported migration is --from 0.5 --to 0.6.')
  const profile = values.profile ?? 'document'
  if (profile !== 'document' && profile !== 'template') throw new Error('Choose --profile document or --profile template.')
  const path = resolve(positionals[0] ?? '.')
  const stat = lstatSync(path)
  const single = stat.isFile()
  if (!stat.isDirectory() && !(single && path.endsWith('.jot') && basename(path) !== 'jotl.config.jot')) {
    throw new Error('Choose a project directory or a .jot screen.')
  }
  const root = single ? dirname(path) : path
  const current = resolveProject(single ? path : join(root, 'jotkit.jd'))
  if (current.edition === '0.6') {
    console.log(values.json ? JSON.stringify({ ready: true, files: [], changed: false }) : 'Already on Jot 0.6. No changes.')
    return
  }
  if (single && values.write) throw new Error('Migrate the project directory with --write to pin the edition for all screens together.')
  if (!single && current.manifest && current.root !== root) throw new Error('Run the migration at the project root. ' + current.root)
  const create = !current.manifest
  if (!create && values.profile && current.profile !== profile) throw new Error('Use the profile pinned by the project.')
  const files = single ? [path] : collect(root)
  if (!files.length) throw new Error('No Jot screens found under ' + root)
  const plans: Plan[] = files.map(file => {
    const project = resolveProject(file, {}, create ? { root, profile } : undefined)
    const original = readSource(file)
    const settings = projectSettings(file, project)
    if (create && findProjectConfig(file) && !settings.projectConfigPath) {
      throw new Error('The proposed root would exclude inherited breakpoints. Include the parent jotl.config.jot when migrating ' + file)
    }
    const plan = migrateJot(original, {
      edition: project.edition, profile: project.profile, strict: project.strict,
      remote: values.remote, ...settings,
    })
    return { path: file, original, ...plan }
  })
  const manifest = single ? undefined : pin(current.manifest ?? join(root, 'jotkit.jd'), create, profile)
  const ready = plans.every(plan => plan.ready)
  const report = plans.map(({ path, edits, diagnostics, targetDiagnostics, ready }) => ({
    path: relative(root, path), edits, diagnostics, targetDiagnostics, ready,
  }))
  const changed = !!manifest || plans.some(p => p.edits.length)
  if (values.write && ready && manifest) applyProject(plans, manifest, create)
  if (values.json) {
    console.log(JSON.stringify({ ready, changed, written: !!values.write && ready, files: report, manifest: manifest?.source }, null, 2))
  } else {
    for (const entry of plans) {
      const name = relative(root, entry.path)
      process.stdout.write(previewDiff(entry, name))
      for (const d of entry.diagnostics) console.error(formatDiagnostic(d, name))
      for (const d of entry.targetDiagnostics) console.error('0.6 preview ' + formatDiagnostic(d, name))
    }
    if (manifest) process.stdout.write(previewDiff(manifest, basename(manifest.path), create))
    if (!ready) console.error('Review required. No files changed.')
    else if (values.write) console.error('Migrated ' + plans.length + ' screen(s) to Jot 0.6.')
    else console.error('Preview only. No files changed.')
  }
  if (!ready) process.exitCode = 1
}
