import { compileProjectFile, projectSettings, ProjectError, resolveProject, type Project } from 'jotlang/project';
import { checkStyle, compileTemplate, type Span } from 'jotlang/v06';
import { type Diagnostic, DiagnosticSeverity, Range, TextEdit } from 'vscode-languageserver/node';
import type { TextDocument } from 'vscode-languageserver-textdocument';
import { formatJot, type SourceEdit } from 'jotlang/tooling';
import { diagnosticsV05, fromOtherFile, toLsp } from '../v05/diagnostics';
import { isConfigFile, uriToPath } from '../v05/project';

const isSheet = (path: string) => /\.(jotstyle|joss)$/.test(path);
export function nonMarkup(doc: TextDocument) {
  return ['jotscript', 'joss', 'jotstyle', 'jotdata'].includes(doc.languageId) || /\.(jots|jotstyle|joss|jd)$/.test(doc.uri);
}

export interface Screen {
  path: string;
  project: Project;
  source: string;
}

function editorProject(path: string, source: string): Project {
  const project = resolveProject(path);
  // An unpinned .jots module or an explicit JotScript block can use the
  // standalone compiler profile. A manifest always takes precedence.
  if (
    !project.manifest &&
    (path.endsWith('.jots') ||
      /^\s*>>\s*script\s*\[\s*type\s*=\s*(?:jot|"jot"|'jot')\s*\]\s*:\s*(?:%.*)?$/m.test(source))
  ) {
    return { ...project, edition: '0.6', profile: 'local' };
  }
  return project;
}

export function screenFor(doc: TextDocument): Screen | undefined {
  const path = uriToPath(doc.uri);
  if (!path || doc.languageId === 'jotlang-v04' || doc.languageId === 'jotdata' || isSheet(path) || path.endsWith('.jd')) return;
  try {
    return { path, project: editorProject(path, doc.getText()), source: doc.getText() };
  } catch {
    return;
  } // Invalid project settings are reported by diagnostics.
}

export function currentScreen(doc: TextDocument): Screen | undefined {
  const screen = screenFor(doc);
  if (screen?.path.endsWith('.jots') && screen.project.profile !== 'local') return;
  if (screen?.project.edition === '0.6') return screen;
}

export function rangeFor(source: string, span: Span): Range {
  const offset = (line: number) => (line === 1 && source.startsWith('\uFEFF') ? 1 : 0);
  return Range.create(
    span.line - 1,
    span.column - 1 + offset(span.line),
    span.endLine - 1,
    span.endColumn - 1 + offset(span.endLine),
  );
}

export function textEdit(source: string, edit: SourceEdit): TextEdit {
  return TextEdit.replace(rangeFor(source, edit.span), edit.newText);
}

/** No build commands or native artifacts are invoked on the editor path. */
export function diagnosticsForSource(
  source: string,
  path?: string,
  buffer?: (file: string) => string | undefined,
): Diagnostic[] {
  if (!path) return diagnosticsV05(source);
  try {
    // Data has its own grammar even outside an opted-in Jot screen project.
    if (path.endsWith('.jd')) {
      return compileProjectFile(path, { check: true, source, buffer }).diagnostics.map(d =>
        d.file && d.file !== path ? fromOtherFile(d) : { ...toLsp(d), range: rangeFor(source, d) },
      );
    }
    const project = editorProject(path, source);
    if (isSheet(path)) {
      return checkStyle(source, { ...projectSettings(path, project), style: project.style, filename: path })
        .filter((d) => d.file === path)
        .map((d) => ({ ...toLsp(d), range: rangeFor(source, d) }));
    }
    if (path.endsWith('.jots') && (project.edition !== '0.6' || project.profile !== 'local')) return [];
    if (project.edition === '0.5') return diagnosticsV05(source, path);
    const config = isConfigFile(path);
    const result = config
      ? compileTemplate('>> document:\n<<', { projectConfig: source, projectConfigPath: path })
      : compileProjectFile(path, { project, check: true, source, buffer });
    return result.diagnostics.map((d) => {
      if (d.file && d.file !== path) return fromOtherFile(d);
      return { ...toLsp(d), range: rangeFor(source, d) };
    });
  } catch (error) {
    if (error instanceof ProjectError) {
      return [fromOtherFile({
        file: error.file, line: error.line, column: 1, endLine: error.line, endColumn: 2,
        severity: 'error', code: 'invalid-config', message: error.message,
      })];
    }
    return [
      {
        range: Range.create(0, 0, 0, 0),
        source: 'jotl',
        severity: DiagnosticSeverity.Error,
        code: 'project-check',
        message: 'Cannot check the current project. ' + String(error),
      },
    ];
  }
}

export function formatScreen(screen: Screen, insertSpaces: boolean, tabSize: number): TextEdit[] {
  if (screen.path.endsWith('.jots')) return [];
  const indent = insertSpaces ? ' '.repeat(Math.max(1, Math.min(16, tabSize))) : '\t';
  const { source, path } = screen;
  const { edits } = formatJot(source, { configOnly: isConfigFile(path), indent });
  return edits.map((e) => textEdit(source, e));
}
