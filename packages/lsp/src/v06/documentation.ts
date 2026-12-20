import { type JotSymbol, type Outline } from 'jotlang/tooling';
import {
  CodeActionKind,
  CompletionItemKind,
  InsertTextFormat,
  Range,
  TextEdit,
  type CodeAction,
  type CompletionItem,
  type Position,
} from 'vscode-languageserver/node';
import { markdown } from './builtins';

function declaration(info: Outline, line: number): JotSymbol | undefined {
  if (info.props?.line === line + 1) {
    return {
      kind: 'component',
      name: 'inputs',
      span: info.props,
      detail: 'Component inputs',
      documentation: info.documentation,
      members: info.symbols.filter((s) => s.kind === 'prop'),
    };
  }
  const own = info.symbols.filter((s) => !s.imported && !s.origin);
  for (const symbol of own) {
    if (symbol.span.line === line + 1 || symbol.declarationLine === line + 1) return symbol;
    if (symbol.kind === 'store' || symbol.kind === 'record') {
      const member = symbol.members?.find((m) => m.span.line === line + 1);
      if (member) return member;
    }
  }
}

function tags(symbol: JotSymbol) {
  const tags: string[] = [];
  const keyword =
    symbol.kind === 'component'
      ? 'prop'
      : symbol.kind === 'record'
        ? 'field'
        : symbol.parameters
          ? 'param'
          : undefined;
  if (keyword) for (const m of symbol.members ?? []) tags.push('@' + keyword + ' ' + m.name);
  if (symbol.kind === 'fn' || (symbol.kind === 'action' && symbol.typeLabel && symbol.typeLabel !== 'Unit'))
    tags.push('@returns');
  return tags;
}

function skeleton(symbol: JotSymbol, snippet: boolean, newline: string) {
  let index = 0;
  function field(text: string) {
    return snippet ? ' $' + '{' + ++index + ':' + text + '}' : '';
  }
  const lines = ['%%' + field('Describe ' + symbol.name)];
  for (const tag of tags(symbol)) {
    lines.push('%% ' + tag + field(tag === '@returns' ? 'Result' : 'Description'));
  }
  return lines.join(newline);
}

/** Offer a scaffold, never replace an existing explanation. */
export function documentDeclaration(
  info: Outline,
  source: string,
  pos: Position,
  uri: string,
): CodeAction | undefined {
  const s = declaration(info, pos.line);
  if (!s || s.documentation) return;
  const row = s.declarationLine !== undefined ? s.declarationLine - 1 : pos.line;
  const line = source.split(/\r?\n/)[row] ?? '';
  const indent = /^[\t ]*/.exec(line.replace(/^\uFEFF/, ''))![0];
  const bom = !row && line.startsWith('\uFEFF') ? 1 : 0;
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const lines = skeleton(s, false, newline + indent);
  // Preserve a byte-order mark and the declaration's indentation.
  const edit = TextEdit.insert({ line: row, character: bom }, indent + lines + newline);
  return {
    title: 'Document ' + s.kind + ' ' + s.name,
    kind: CodeActionKind.RefactorRewrite,
    edit: { changes: { [uri]: [edit] } },
  };
}

export function commentItems(info: Outline, source: string, pos: Position, before: string): CompletionItem[] {
  const marker = /^\s*%%\s*$/.exec(before);
  const next = declaration(info, pos.line + 1);
  const doc = next?.documentation;
  if (
    marker &&
    next &&
    !doc?.summary &&
    !doc?.parameters.length &&
    !doc?.examples.length &&
    doc?.returns === undefined &&
    doc?.deprecated === undefined
  ) {
    const range = Range.create(pos.line, before.indexOf('%'), pos.line, pos.character);
    return [
      {
        label: 'Document ' + next.kind + ' ' + next.name,
        kind: CompletionItemKind.Snippet,
        detail: next.detail,
        documentation: markdown(
          'Insert a summary and tags for the checked declaration. Tab moves between descriptions.',
        ),
        insertTextFormat: InsertTextFormat.Snippet,
        textEdit: TextEdit.replace(range, skeleton(next, true, '\n')),
        filterText: before.trimStart() + 'Document',
        sortText: '0',
      },
    ];
  }
  const partial = /^\s*%%\s*@\w*$/.exec(before);
  if (!partial) return [];
  const lines = source.split(/\r?\n/);
  let end = pos.line + 1;
  while (/^\s*%%/.test(lines[end] ?? '')) end++;
  const ref = declaration(info, end);
  const known = ref ? tags(ref) : ['@param', '@field', '@prop', '@returns'];
  return [...known, '@example', '@deprecated'].map((tag) => ({
    label: tag,
    kind: CompletionItemKind.Keyword,
    filterText: tag,
    textEdit: TextEdit.replace(Range.create(pos.line, before.lastIndexOf('@'), pos.line, pos.character), tag + ' '),
  }));
}
