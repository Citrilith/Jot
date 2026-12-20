import { blockComments } from 'jotlang/tooling';
import {
  CompletionItemKind,
  InsertTextFormat,
  MarkupKind,
  Range,
  TextEdit,
  type CompletionItem,
  type Hover,
  type Position,
} from 'vscode-languageserver/node';
import { rangeFor, type Screen } from './project';

const controls = {
  if: ['if (${1:&condition}):\n  $0\n<~', 'Start a conditional. Close the entire if / else chain once with `<~`.'],
  'else if': ['else if (${1:&condition}):\n  $0', 'Check another condition in this `~> if` chain.'],
  else: ['else:\n  $0', 'Use this branch if no previous condition holds.'],
  for: [
    'for (&${1:items} as \\$${2:item}):\n  $0\n<~',
    'Repeat for each item. Records use their id as the key. Other values need an explicit key. `~> for (&rows as $row, $index):` also binds the index.',
  ],
  boundary: [
    'boundary:\n  $0\n<~',
    'Group a local view with loading, refreshing and typed catch branches. Close once with `<~`.',
  ],
  loading: ['loading:\n  $0', 'Show this branch while a boundary first loads its data.'],
  refreshing: ['refreshing:\n  $0', 'Show this branch while the boundary refreshes existing data.'],
  catch: ['catch (${1:error}: ${2:ApiError}):\n  $0', 'Handle a typed failure at the end of a local boundary.'],
};
const localOnly = new Set(['boundary', 'loading', 'refreshing', 'catch']);

function item(pos: Position, before: string, label: string, insertText: string, doc: string): CompletionItem {
  // Replace the typed marker as well as the prefix, so "~", "~>" and
  // "~>i" all insert one opener and do not disturb the line's indentation.
  const first = before.search(/\S/);
  return {
    label,
    insertText,
    filterText: before.slice(first).replace(/\w*$/, '') + label,
    kind: CompletionItemKind.Snippet,
    insertTextFormat: InsertTextFormat.Snippet,
    documentation: { kind: MarkupKind.Markdown, value: doc },
    textEdit: TextEdit.replace(Range.create(pos.line, first, pos.line, pos.character), insertText),
  };
}

export function controlItems(pos: Position, before: string, profile: string): CompletionItem[] {
  if (profile === 'document') return [];
  return Object.entries(controls)
    .filter(([keyword]) => profile === 'local' || !localOnly.has(keyword))
    .map(([keyword, [body, doc]]) => item(pos, before, keyword, '~> ' + body, doc));
}

export function closeItem(pos: Position, before: string) {
  return item(pos, before, '<~', '<~', 'Close a conditional, loop or local boundary.');
}

export function blockItem(pos: Position, before: string) {
  return item(pos, before, '%{ }%', '%{ $0 }%', 'Write a block comment. The first `}%` ends the comment.');
}

export function controlHover(line: string, pos: Position): Hover | null {
  const m = /^(\s*)(<~|~<|~>?\s*(else\s+if|if|for|else|boundary|loading|refreshing|catch)\b)/.exec(line);
  if (!m || pos.character < m[1].length || pos.character > m[0].length) return null;
  const key = m[3]?.replace(/\s+/, ' ') as keyof typeof controls;
  const value = key
    ? '`~> ' + key + '`\n\n' + controls[key][1]
    : '`<~` closes a conditional, loop or local boundary.';
  return {
    range: Range.create(pos.line, m[1].length, pos.line, m[0].length),
    contents: { kind: MarkupKind.Markdown, value },
  };
}

export function inComment(screen: Screen, pos: Position): boolean {
  const after = (p: Position) => pos.line > p.line || (pos.line === p.line && pos.character >= p.character);
  return blockComments(screen.source, screen.path.endsWith('.jots')).some((span) => {
    const range = rangeFor(screen.source, span);
    return after(range.start) && !after(range.end);
  });
}
