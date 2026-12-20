import { readDataDocument } from './data'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { type CompileIRResult, compileTemplate, compileToIR, formatDiagnostic } from '../v05/index'

/** Nearest `jotl.config.jot`, walking up from the source file's directory (D15). */
export function findProjectConfig(sourcePath: string): string | undefined {
  let dir = dirname(resolve(sourcePath))
  while (true) {
    const candidate = join(dir, 'jotl.config.jot')
    if (existsSync(candidate)) return candidate
    const parent = dirname(dir)
    if (parent === dir) return undefined
    dir = parent
  }
}

export interface FileOptions {
  /** Render with this data (D37). */
  data?: unknown
  /** Check as a server template without data: references and control flow are allowed. */
  template?: boolean
}

export function compileFileToIR(inputPath: string, options: FileOptions = {}): CompileIRResult {
  const abs = resolve(process.cwd(), inputPath)
  const source = readFileSync(abs, 'utf8')
  const configPath = findProjectConfig(abs)
  const config = configPath ? { projectConfig: readFileSync(configPath, 'utf8'), projectConfigPath: relative(process.cwd(), configPath) } : {}
  if (options.template && options.data === undefined) {
    const t = compileTemplate(source, config)
    return { ir: null, diagnostics: t.diagnostics }
  }
  return compileToIR(source, options.data === undefined ? config : { ...config, data: options.data })
}

/** Leave reporting to the calling command so check --json can stay structured. */
export function readDataFile(path: string): unknown {
  if (path.endsWith('.jd')) return readDataDocument(path).project()
  const text = readFileSync(resolve(process.cwd(), path), 'utf8')
  try {
    return JSON.parse(text)
  } catch {
    // Some JSON parsers insert the input itself into SyntaxError.message.
    throw new SyntaxError(`${path}: not valid JSON`)
  }
}

export function printDiagnostics(result: CompileIRResult, inputPath: string): void {
  for (const d of result.diagnostics) console.error(formatDiagnostic(d, inputPath))
}
