import { CompletionItemKind as Kind, type CompletionItem, InsertTextFormat } from 'vscode-languageserver/node';
import { markdown } from './builtins';

const declarations: Record<string, [string, string]> = {
  fn: [
    'A pure function returns its final expression. It cannot change state.',
    'fn ${1:double}(${2:value}: ${3:Int}) -> ${4:Int} {\n  ${5:$2 * 2}\n}',
  ],
  action: [
    'Handle a control event and update state. Call it with @ in markup.',
    'action ${1:choose}(${2:id: Int}) {\n  $0\n}',
  ],
  type: [
    'Name a record and its typed fields. Separate fields with commas.',
    'type ${1:Tile} = { ${2:id: Int, points: Int} }',
  ],
  state: ['Create writable data. Its type is inferred from the initial value.', 'state ${1:score} = ${2:0}'],
  derive: ['Recompute this read-only value whenever an input changes.', 'derive ${1:remaining} = ${2:tiles.length}'],
  event: ['Declare a component event that the parent can handle with on.name.', 'event ${1:choose}(${2:id: Int})'],
  let: ['Bind an immutable value in this scope.', 'let ${1:value} = ${2:0}'],
  store: [
    'Own shared state in an exported module. Pick its lifetime.',
    '@${1|screen,session,app|} export store ${2:game} {\n  state ${3:score} = ${4:0}\n  $0\n}',
  ],
  import: [
    'Import a named declaration from a .jots module in this project.',
    'import { ${1:score} } from "${2:./game.jots}"',
  ],
  export: ['Make a shared declaration available to other files.', 'export '],
  if: ['Test a Boolean expression.', 'if ${1:condition} {\n  $0\n}'],
  else: ['Choose the other branch.', 'else {\n  $0\n}'],
  return: ['Leave a function or an action early.', 'return '],
  try: ['Propagate a failure from a Result.', 'try '],
  catch: ['Use a fallback when a Result contains an error.', 'catch ${1:0}'],
  async: ['Declare an action that can await a service call.', 'async action ${1:save}() {\n  $0\n}'],
  await: ['Wait for an asynchronous operation.', 'await '],
  resource: [
    'Keep the result of a service read in the owning store.',
    'resource ${1:items}: Result<${2:Item[]}, ${3:ApiError}> = await ${4:api}.${5:list}()',
  ],
};

const types: Record<string, string> = {
  Int: 'A signed 32-bit integer.',
  Float: 'A floating-point number.',
  String: 'Unicode text. Use .length to count visible characters.',
  Bool: 'Either true or false.',
  Unit: 'No result value.',
  Result: 'Success or failure. Write Result<Value, Error>.',
  Validation: 'Short for Result<Unit, String>.',
  Option: 'An optional value. Tile? is shorthand for Option<Tile>.',
  List: 'An ordered list. Tile[] is shorthand for List<Tile>.',
  Tuple: 'A fixed sequence of typed values, such as (Int, String).',
};

export function keywordItems(
  module: boolean,
  inStore: boolean,
  inCallable: boolean,
  prefix: string,
  component = false,
): CompletionItem[] {
  const annotation = /(?:\b\w+\s*:|->)\s*\w*$/.test(prefix);
  const result: CompletionItem[] = Object.entries(types).map(([label, help]) => ({
    label,
    kind: Kind.TypeParameter,
    documentation: markdown(help),
  }));
  if (annotation) return result;
  for (const label of ['true', 'false', 'null']) result.push({ label, kind: Kind.Value });
  const declarationLine = /^\s*(?:export\s+)?\w*$/.test(prefix);
  for (const [label, [help, snippet]] of Object.entries(declarations)) {
    if (/^\s*export\s+\w*$/.test(prefix) && !['fn', 'type', 'let'].includes(label)) continue;
    if (declarationLine && !inCallable && ['return', 'if', 'else', 'try', 'catch', 'await'].includes(label)) continue;
    if (!declarationLine && !inCallable && !['if', 'else', 'try', 'catch', 'await'].includes(label)) continue;
    if (inCallable && !['if', 'else', 'let', 'return', 'try', 'catch', 'await'].includes(label)) continue;
    if (component && ['type', 'async', 'await'].includes(label)) continue;
    if (!module && ['store', 'resource', 'export'].includes(label)) continue;
    if (module && !inStore && ['action', 'async', 'state', 'derive', 'resource', 'event'].includes(label)) continue;
    if (module && inStore && ['store', 'fn', 'export', 'import', 'event', 'type'].includes(label)) continue;
    result.push({
      label,
      kind: Kind.Keyword,
      sortText: declarationLine ? '0' + label : undefined,
      documentation: markdown(help),
      insertText: snippet,
      insertTextFormat: InsertTextFormat.Snippet,
    });
  }
  return result;
}
