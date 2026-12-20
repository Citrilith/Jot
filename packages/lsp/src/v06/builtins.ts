import { docMarkdown, type JotSymbol, type ValueType, typeName } from 'jotlang/tooling';
import {
  CompletionItemKind as Kind,
  type CompletionItem,
  InsertTextFormat,
  MarkupKind,
  type MarkupContent,
  type SignatureInformation,
} from 'vscode-languageserver/node';

export interface Callable {
  label: string;
  detail: string;
  params: { label: string; help?: string }[];
  documentation: MarkupContent;
  insert?: string;
  result?: string;
  deprecated?: boolean;
}

export const markdown = (value: string): MarkupContent => ({ kind: MarkupKind.Markdown, value });
export const documented = (symbol: JotSymbol) => ({
  documentation: markdown(docMarkdown(symbol)),
  ...(symbol.documentation?.deprecated !== undefined ? { deprecated: true } : {}),
});

export function parameterNames(symbol: JotSymbol) {
  return (symbol.parameters ?? []).map((label, index) => {
    const name = /^([A-Za-z_]\w*)\s*:/.exec(label)?.[1];
    const help =
      symbol.documentation?.parameters.find((p) => p.name === name)?.text ??
      symbol.members?.[index]?.documentation?.summary;
    return { label, help };
  });
}

export function callable(symbol: JotSymbol, label = symbol.name): Callable {
  return {
    label,
    detail: symbol.detail,
    params: parameterNames(symbol),
    result: symbol.typeLabel,
    ...documented(symbol),
  };
}

export function signature(call: Callable): SignatureInformation {
  return {
    label: call.detail,
    documentation: call.documentation,
    parameters: call.params.map((p) => ({ label: p.label, documentation: p.help })),
  };
}

// Tab advances between actual argument names. Do not insert parentheses twice.
export function invocation(call: Callable, hasArgs: boolean, action = false): string {
  if (hasArgs || (action && !call.params.length)) return call.label;
  if (call.insert) return call.insert;
  const fields = call.params.map((p, i) => {
    const name = /^([A-Za-z_]\w*)\s*:/.exec(p.label)?.[1] ?? 'arg' + (i + 1);
    return '$' + '{' + (i + 1) + ':' + name + '}';
  });
  return call.label + '(' + fields.join(', ') + ')$0';
}

export function suggestion(call: Callable, hasArgs: boolean, kind: Kind = Kind.Method): CompletionItem {
  const insertText = invocation(call, hasArgs);
  return {
    label: call.label,
    detail: call.detail,
    documentation: call.documentation,
    deprecated: call.deprecated,
    kind,
    insertText,
    insertTextFormat: hasArgs ? InsertTextFormat.PlainText : InsertTextFormat.Snippet,
    ...(!hasArgs && call.params.length
      ? { command: { title: 'Show parameters', command: 'editor.action.triggerParameterHints' } }
      : {}),
  };
}

function builtin(
  label: string,
  params: string[],
  result: string,
  description: string,
  example: string,
  insert?: string,
): Callable {
  return {
    label,
    params: params.map((label) => ({ label })),
    result,
    insert,
    detail: label + '(' + params.join(', ') + ') -> ' + result,
    documentation: markdown(description + '\n\n`' + example + '`'),
  };
}

export const pure = [
  builtin('toString', ['value: T'], 'String', 'Convert a scalar value to text.', 'toString(remaining)'),
  builtin(
    'div',
    ['left: Int', 'right: Int'],
    'Result<Int, String>',
    'Checked integer division. Handle failure or supply a fallback.',
    'div(index, 4) catch 0',
  ),
  builtin(
    'rem',
    ['left: Int', 'right: Int'],
    'Result<Int, String>',
    'Checked integer remainder.',
    'rem(index, 4) catch 0',
  ),
  builtin('Some', ['value: T'], 'T?', 'Wrap a present value in an optional.', 'Some(selected)'),
  builtin(
    'Ok',
    ['value: T'],
    'Result<T, E>',
    'Construct the successful result of a fallible expression.',
    'Ok(value)',
  ),
  builtin(
    'Err',
    ['error: E'],
    'Result<T, E>',
    'Return a failure value for the caller to handle.',
    'Err("Choose another tile")',
  ),
];

const strings = [
  builtin('trim', [], 'String', 'Remove whitespace at both ends.', 'name.trim()'),
  builtin('toUpperCase', [], 'String', 'Convert letters to uppercase.', 'name.toUpperCase()'),
  builtin('toLowerCase', [], 'String', 'Convert letters to lowercase.', 'name.toLowerCase()'),
  builtin(
    'contains',
    ['text: String'],
    'Bool',
    'Test whether text appears anywhere in the string.',
    'name.contains("a")',
  ),
  builtin('startsWith', ['prefix: String'], 'Bool', 'Check the beginning of a string.', 'name.startsWith("A")'),
  builtin('endsWith', ['suffix: String'], 'Bool', 'Check the end of a string.', 'path.endsWith(".jot")'),
  builtin(
    'replaceAll',
    ['from: String', 'to: String'],
    'String',
    'Replace each matching substring.',
    'name.replaceAll("_", " ")',
  ),
  builtin(
    'split',
    ['separator: String'],
    'String[]',
    'Create a list by splitting at a separator.',
    'line.split(",")',
  ),
];

export const metrics: Record<string, string> = {
  length: 'Count visible characters using extended grapheme clusters.',
  byteLength: 'Count UTF-8 bytes.',
  codePoints: 'Count Unicode code points.',
  utf16Length: 'Count UTF-16 code units.',
};

export function methods(value?: ValueType, label?: string): Callable[] {
  if (value === 'String') return strings;
  if (!value || typeof value === 'string' || value.kind !== 'list') return [];
  const item = label?.endsWith('[]') ? label.slice(0, -2) : typeName(value.item);
  const list = item + '[]';
  return [
    builtin(
      'map',
      ['transform: (' + item + ') => U'],
      'U[]',
      'Transform every item. Use (item, index) for the zero-based index.',
      'tiles.map(tile => tile.id)',
      'map(${1:item} => ${2:$1})$0',
    ),
    builtin(
      'filter',
      ['keep: (' + item + ') => Bool'],
      list,
      'Keep matching items in their current order.',
      'tiles.filter(tile => !tile.cleared)',
      'filter(${1:item} => ${2:true})$0',
    ),
    builtin(
      'reduce',
      ['combine: (U, ' + item + ') => U', 'initial: U'],
      'U',
      'Combine the items into one result, starting at the initial value.',
      'tiles.reduce((sum, tile) => sum + tile.points, 0)',
      'reduce((${1:sum}, ${2:item}) => ${3:$1}, ${4:0})$0',
    ),
    builtin(
      'some',
      ['test: (' + item + ') => Bool'],
      'Bool',
      'Check whether any item matches.',
      'tiles.some(tile => tile.cleared)',
      'some(${1:item} => ${2:true})$0',
    ),
    builtin(
      'every',
      ['test: (' + item + ') => Bool'],
      'Bool',
      'Check whether all items match.',
      'tiles.every(tile => tile.cleared)',
      'every(${1:item} => ${2:true})$0',
    ),
    builtin(
      'get',
      ['index: Int'],
      item + '?',
      'Read a zero-based index. An out-of-range index returns null.',
      'moves.get(0) ?? fallback',
    ),
    builtin('last', [], item + '?', 'Read the final item or null for an empty list.', 'moves.last() ?? fallback'),
    builtin('append', ['value: ' + item], list, 'Return a new list with one more item.', 'moves.append(move)'),
    builtin('reverse', [], list, 'Return a copy in reverse order.', 'moves.reverse()'),
    builtin('take', ['count: Int'], list, 'Keep the first items, up to the given count.', 'moves.take(3)'),
    builtin('skip', ['count: Int'], list, 'Skip leading items and return the rest.', 'moves.skip(1)'),
    ...(value.item === 'String'
      ? [builtin('join', ['separator: String'], 'String', 'Combine strings using a separator.', 'names.join(", ")')]
      : []),
  ];
}
