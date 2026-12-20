import { basename } from 'node:path'
import { parseArgs } from 'node:util'
import { resolveProject } from '../project'
import { formatJot } from '../tooling/format'
import { formatDiagnostic } from '../v05/diagnostics'
import { readSource, replaceFile } from './edits'

export function runFormat(args: string[]) {
  const { values, positionals } = parseArgs({
    args, allowPositionals: true, options: {
      edition: { type: 'string' }, check: { type: 'boolean' }, write: { type: 'boolean' },
    },
  })
  const [path] = positionals
  if (positionals.length !== 1 || !path?.endsWith('.jot')) throw new Error('Provide one .jot file to format.')
  if (values.check && values.write) throw new Error('Choose --check or --write.')
  const edition = values.edition ?? resolveProject(path).edition
  if (edition !== '0.6') throw new Error('Formatting requires the 0.6 edition. Use --edition 0.6 for a standalone preview.')
  const original = readSource(path)
  const result = formatJot(original, { configOnly: basename(path) === 'jotl.config.jot' })
  for (const d of result.diagnostics) console.error(formatDiagnostic(d, path))
  if (result.diagnostics.some(d => d.severity === 'error')) {
    process.exitCode = 1
    return
  }
  if (values.check) {
    if (original !== result.source) {
      console.error(path + ' needs formatting.')
      process.exitCode = 1
    }
  } else if (values.write) {
    replaceFile({ path, original, source: result.source })
  } else process.stdout.write(result.source)
}
