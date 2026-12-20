/**
 * Diagnostics for the v0.5 front-end (RULEBOOK §22).
 *
 * Positions are 1-based. `endLine`/`endColumn` point one past the last
 * character of the range, so a one-character range at column 5 is 5..6.
 */

export type Severity = 'error' | 'warning' | 'info'

export interface Span {
  line: number
  column: number
  endLine: number
  endColumn: number
}

export interface Diagnostic extends Span {
  code: string
  severity: Severity
  message: string
  hint?: string
  /** Set when the diagnostic belongs to a file other than the one compiled (e.g. jotl.config.jot). */
  file?: string
}

export class DiagnosticBag {
  readonly items: Diagnostic[] = []

  constructor(private readonly file?: string) {}

  error(code: string, message: string, span: Span, hint?: string): void {
    this.add('error', code, message, span, hint)
  }

  warning(code: string, message: string, span: Span, hint?: string): void {
    this.add('warning', code, message, span, hint)
  }

  hasErrors(): boolean {
    return this.items.some((d) => d.severity === 'error')
  }

  private add(severity: Severity, code: string, message: string, span: Span, hint?: string): void {
    const d: Diagnostic = { code, severity, message, ...span }
    if (hint) d.hint = hint
    if (this.file) d.file = this.file
    this.items.push(d)
  }
}

export function sortDiagnostics(list: Diagnostic[]): Diagnostic[] {
  return [...list].sort(
    (a, b) =>
      (a.file ?? '').localeCompare(b.file ?? '') ||
      a.line - b.line ||
      a.column - b.column ||
      a.code.localeCompare(b.code),
  )
}

/** One line per diagnostic: `file:line:column severity code: message (hint)`. */
export function formatDiagnostic(d: Diagnostic, fallbackFile = '<input>'): string {
  const where = `${d.file ?? fallbackFile}:${d.line}:${d.column}`
  const hint = d.hint ? `\n  hint: ${d.hint}` : ''
  return `${where} ${d.severity} ${d.code}: ${d.message}${hint}`
}
