/**
 * v0.5 diagnostics: the compiler's own template check (`jotl check --template`),
 * with the nearest `jotl.config.jot`.
 */

import { compileTemplate, type Diagnostic as JotlDiagnostic } from 'jotlang/v05';
import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Diagnostic, DiagnosticSeverity } from 'vscode-languageserver/node';

import { CONFIG_FILE, findProjectConfig, isConfigFile } from './project';

const SEVERITY: Record<JotlDiagnostic['severity'], DiagnosticSeverity> = {
  error: DiagnosticSeverity.Error,
  warning: DiagnosticSeverity.Warning,
  info: DiagnosticSeverity.Information,
};

/**
 * Diagnostics for a document. [filePath] is the document's file, used to find
 * the project config; an unsaved buffer is checked with the defaults.
 */
export function diagnosticsV05(source: string, filePath?: string): Diagnostic[] {
  // The project config itself: check it as the config of an empty screen.
  if (isConfigFile(filePath)) {
    const t = compileTemplate('>> document:\n<<\n', { projectConfig: source, projectConfigPath: CONFIG_FILE });
    return t.diagnostics.filter((d) => d.file === CONFIG_FILE).map(toLsp);
  }
  const config = filePath ? findProjectConfig(filePath) : undefined;
  const t = compileTemplate(source, config ? { projectConfig: config.text, projectConfigPath: CONFIG_FILE } : {});
  return t.diagnostics.map((d) => (d.file ? fromOtherFile(d) : toLsp(d)));
}

export function toLsp(d: JotlDiagnostic): Diagnostic {
  const startLine = Math.max(0, d.line - 1);
  const startCharacter = Math.max(0, d.column - 1);
  const endLine = Math.max(startLine, d.endLine - 1);
  const endCharacter = endLine === startLine ? Math.max(startCharacter + 1, d.endColumn - 1) : Math.max(0, d.endColumn - 1);
  return {
    range: { start: { line: startLine, character: startCharacter }, end: { line: endLine, character: endCharacter } },
    severity: SEVERITY[d.severity] ?? DiagnosticSeverity.Error,
    code: d.code,
    source: 'jotl',
    message: d.hint ? `${d.message}\n${d.hint}` : d.message,
  };
}

/** Keep the message at the top of the dependent screen and let clients
 * navigate directly to the location in an imported file when known. */
export function fromOtherFile(d: JotlDiagnostic): Diagnostic {
  const problem = toLsp(d);
  return {
    ...problem,
    ...(d.file && isAbsolute(d.file) ? {
      relatedInformation: [{
        location: { uri: pathToFileURL(d.file).href, range: problem.range },
        message: problem.message,
      }],
    } : {}),
    range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
    message: `${d.file}:${d.line}:${d.column}: ${d.message}${d.hint ? `\n${d.hint}` : ''}`,
  };
}
