import { documentDeclaration } from './documentation';
import { Features } from './features';
import { projectSettings } from 'jotlang/project';
import { migrateJot, splitNestedBlock } from 'jotlang/tooling';
import { CodeActionKind, type CodeAction, type CodeActionParams, type Range } from 'vscode-languageserver/node';
import { isConfigFile } from '../v05/project';
import { diagnosticsForSource, textEdit, type Screen } from './project';

function intersects(a: Range, b: Range) {
  return (a.end.line > b.start.line || a.end.line === b.start.line && a.end.character >= b.start.character)
    && (b.end.line > a.start.line || b.end.line === a.start.line && b.end.character >= a.start.character);
}

/** Return edits for the active buffer only. Project-wide migration stays in
 * the CLI, which can preflight every source before advancing the edition. */
export function codeActions(screen: Screen, params: CodeActionParams, buffer?: (file:string)=>string|undefined): CodeAction[] {
  const { source, path, project } = screen;
  const { range, context, textDocument: { uri } } = params;
  const wanted = (kind: string) => !context.only || context.only.some(k => kind === k || kind.startsWith(k + '.'));
  if (isConfigFile(path)) return [];
  if (project.edition === '0.6') {
    const result: CodeAction[] = [];
    if (wanted(CodeActionKind.RefactorRewrite)) {
      const action = documentDeclaration(new Features(screen,buffer).info,source,range.start,uri);
      if (action) result.push(action);
    }
    if (!wanted(CodeActionKind.QuickFix) || path.endsWith('.jots')) return result;
    for (const d of diagnosticsForSource(source, path, buffer)) {
      if (d.code !== 'structural-in-text' || !intersects(d.range, range)) continue;
      const start = d.range.start;
      const edit = splitNestedBlock(source, { code: d.code, line: start.line + 1,
        column: start.character + 1 - (start.line === 0 && source.startsWith('\uFEFF') ? 1 : 0) });
      if (edit) result.push({
        title: edit.title, kind: CodeActionKind.QuickFix, diagnostics: [d], isPreferred: true,
        edit: { changes: { [uri]: [textEdit(source, edit)] } },
      });
    }
    return result;
  }
  if (!wanted(CodeActionKind.RefactorRewrite)) return [];
  const plan = migrateJot(source, {
    ...projectSettings(path, project), remote: true, profile: project.manifest ? project.profile : 'template',
  });
  return plan.edits.flatMap(edit => {
    const change = textEdit(source, edit);
    if (!intersects(change.range, range)) return [];
    const action = edit.newText.startsWith('@');
    return [{
      title: 'Jot 0.6 · ' + edit.title + (action ? ' (legacy remote host)' : ''),
      kind: CodeActionKind.RefactorRewrite, edit: { changes: { [uri]: [change] } },
    }];
  });
}
