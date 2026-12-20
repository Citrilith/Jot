import { JotDataError } from '../jotdata'
import type { Diagnostic } from '../v05/diagnostics'

/** Shared by the Node project adapter and the native CLI's embedded compiler.
 * JD 0.1 diagnostics identify a line. Keep a one-character anchor at its start
 * rather than attempting to infer a token position from the error message. */
export function fileDiagnostic(file: string, code: string, message: string, line = 1): Diagnostic {
  return { file, line, column: 1, endLine: line, endColumn: 2, severity: 'error', code, message }
}

export function dataDiagnostic(file: string, error: unknown): Diagnostic {
  if (error instanceof JotDataError) {
    // error.file is a JD logical path relative to the input's directory.
    const slash = file.lastIndexOf('/')
    const separator = slash === -1 && file.includes('\\') ? '\\' : '/'
    const root = file.slice(0, file.lastIndexOf(separator) + 1)
    return fileDiagnostic(root + error.file.split('/').join(separator), 'jd-' + error.code, error.detail, error.line)
  }
  return fileDiagnostic(file, 'invalid-data', error instanceof SyntaxError
    ? 'Use valid JSON in this data file.' : 'Cannot read this data file.')
}

export function manifestDiagnostic(file: string, error: unknown): Diagnostic {
  const message = error instanceof JotDataError ? error.message
    : error instanceof SyntaxError ? 'Use valid JSON.' : (error as Error).message
  return fileDiagnostic(file, 'invalid-config', 'Cannot read the project settings. ' + message,
    error instanceof JotDataError ? error.line : 1)
}
