import { type JotSymbol, type Outline, type ValueType, members, typeName } from 'jotlang/tooling';
import { CompletionItemKind as Kind, type CompletionItem, type Position } from 'vscode-languageserver/node';
import { type Callable, callable, documented, markdown, methods, metrics, pure, suggestion } from './builtins';
import { rangeFor } from './project';

type Site = JotSymbol['span'];
type Token = { word: string; at: Site; pair?: number; commas: number };
type Value = Pick<JotSymbol, 'value' | 'typeLabel' | 'members'>;
const name = /^[A-Za-z_]\w*$/;
const member = (s?: string) => s === '.' || s === '?.';
const identifier = (s?: string) => !!s && name.test(s);
const field = (token: Token, type: Value): JotSymbol => ({
  kind: 'prop',
  span: token.at,
  name: token.word,
  typeLabel: type.typeLabel,
  value: type.value,
  detail: token.word + (type.typeLabel ? ': ' + type.typeLabel : type.value ? ': ' + typeName(type.value) : ''),
});

/** Scan only the prefix. Calls may contain nested lambdas, records, quoted
 * commas and comments. A half-written argument is normal at the cursor. */
function scan(lines: string[], start: Position, end: Position, script: boolean) {
  const stack: number[] = [],
    tokens: Token[] = [];
  const pairs = new Map([
    [')', '('],
    ['}', '{'],
    [']', '['],
  ]);
  let comment = false,
    hidden = false;
  for (let line = start.line; line <= end.line && line < lines.length; line++) {
    const text = (lines[line] ?? '').slice(0, line === end.line ? end.character : undefined);
    const pattern = /\s+|%\{|}%|%}|\/\/|%|"(?:[^"\\]|\\.)*(?:"|$)|[A-Za-z_]\w*|\d+(?:\.\d+)?|=>|->|\?\.|\?\?|./gy;
    if (line === start.line) pattern.lastIndex = start.character;
    for (;;) {
      const match = pattern.exec(text);
      if (!match) break;
      const word = match[0];
      if (comment) {
        // The close marker has priority over quotes inside an opaque block.
        const rest = text.slice(match.index).match(/}%|%}/);
        if (!rest) break;
        pattern.lastIndex = match.index + rest.index! + 2;
        comment = false;
        continue;
      }
      if (word === '%{') {
        comment = true;
        continue;
      }
      if (word === '%' || (script && word === '//')) {
        hidden = line === end.line;
        break;
      }
      if (!word.trim()) continue;
      if (word.startsWith('"') && !/^"(?:[^"\\]|\\.)*"$/.test(word)) {
        hidden = line === end.line;
        break;
      }
      const bom = line === 0 && text.startsWith('\uFEFF') ? 1 : 0;
      const token: Token = {
        word,
        commas: 0,
        at: {
          line: line + 1,
          column: match.index + 1 - bom,
          endLine: line + 1,
          endColumn: pattern.lastIndex + 1 - bom,
        },
      };
      const top = stack.at(-1);
      if ('([{'.includes(word)) stack.push(tokens.length);
      else if (top !== undefined && pairs.get(word) === tokens[top].word) {
        token.pair = stack.pop();
        tokens[top].pair = tokens.length;
      } else if (word === ',' && top !== undefined) tokens[top].commas++;
      tokens.push(token);
    }
  }
  return { tokens, stack, hidden: hidden || comment };
}

function listItem(owner?: Value): Value | undefined {
  const type = owner?.value;
  if (!type || typeof type === 'string' || type.kind !== 'list') return;
  return {
    value: type.item,
    typeLabel: owner?.typeLabel?.endsWith('[]') ? owner.typeLabel.slice(0, -2) : typeName(type.item),
  };
}

/** Use compiler types first. Recover a declared type when the expression now
 * being edited prevented checking an otherwise complete script. */
export class ScriptCursor {
  private readonly tokens: Token[];
  private readonly stack: number[];
  private readonly names = new Map<string, JotSymbol>();
  readonly locals = new Map<string, JotSymbol>();
  readonly hidden: boolean;
  readonly store?: JotSymbol;
  readonly inCallable: boolean;
  readonly inStore: boolean;
  constructor(
    readonly info: Outline,
    source: string,
    pos: Position,
    script: boolean,
  ) {
    const start = script
      ? info.script
        ? rangeFor(source, info.script).start
        : { line: 0, character: 0 }
      : { line: Math.max(0, pos.line - 24), character: 0 };
    const { tokens, stack, hidden } = scan(source.split(/\r\n?|\n/), start, pos, script);
    this.tokens = tokens;
    this.stack = stack;
    this.hidden = hidden;
    for (const symbol of info.symbols) this.names.set(symbol.name, symbol);
    this.inCallable = this.inStore = false;
    if (!script || hidden) return;
    for (const i of stack) {
      const token = tokens[i];
      if (token.word === '{') {
        if (tokens[i - 2]?.word === 'store') {
          this.inStore = true;
          this.store = this.names.get(tokens[i - 1].word);
          for (const m of this.store?.members ?? []) this.locals.set(m.name, m);
        }
        // Match a declaration's parameters, skipping a possible result type.
        let end = i - 1;
        while (end > 0 && !['{', '}', ';', '=', ')'].includes(tokens[end].word)) end--;
        const start = tokens[end]?.word === ')' ? tokens[end].pair : undefined;
        if (start !== undefined && ['fn', 'action'].includes(tokens[start - 2]?.word)) {
          this.inCallable = true;
          const callable = this.lookup(tokens[start - 1].word);
          for (let p = start + 1; p < end; p++) {
            if (!identifier(tokens[p].word) || tokens[p + 1]?.word !== ':') continue;
            const checked = callable?.members?.find((m) => m.name === tokens[p].word);
            this.locals.set(tokens[p].word, checked ?? field(tokens[p], this.annotation(p + 2, end) ?? {}));
          }
        }
        // Only bindings in still-open scopes are visible.
        for (let p = i + 1; p < tokens.length; p++) {
          if (tokens[p].pair !== undefined && tokens[p].pair! > p) {
            p = tokens[p].pair!;
            continue;
          }
          if (tokens[p].word === '{' && tokens[p].pair === undefined) break;
          if (!['let', 'state', 'derive'].includes(tokens[p].word) || !identifier(tokens[p + 1]?.word)) continue;
          const id = tokens[p + 1];
          if (this.store?.members?.some((m) => m.name === id.word)) continue;
          let value: Value | undefined;
          if (tokens[p + 2]?.word === ':') value = this.annotation(p + 3, tokens.length);
          else if (tokens[p + 2]?.word === '=' && id.at.line < pos.line + 1) {
            let q = p + 3;
            while (tokens[q + 1]?.at.line === id.at.line && ![';', '??'].includes(tokens[q + 1].word)) q++;
            value = this.receiver(q);
            if (tokens[q + 1]?.word === '??') value = this.unwrap(value);
          }
          if (value) this.locals.set(id.word, field(id, value));
        }
      }
      if (token.word === '(' && token.commas === 0 && member(tokens[i - 2]?.word)) {
        const method = tokens[i - 1].word;
        if (!['map', 'filter', 'reduce', 'some', 'every'].includes(method)) continue;
        const item = listItem(this.receiver(i - 3));
        if (!item) continue;
        const tuple = tokens[i + 1]?.word === '(';
        const end = tuple ? tokens[i + 1].pair : i + 1;
        if (end === undefined || tokens[end + 1]?.word !== '=>') continue;
        const args = tuple ? tokens.slice(i + 2, end).filter((t) => identifier(t.word)) : [tokens[i + 1]];
        const current = args[method === 'reduce' ? 1 : 0];
        if (current) this.locals.set(current.word, field(current, item));
        if (method === 'map' && args[1]) this.locals.set(args[1].word, field(args[1], { value: 'Int' }));
        if (method === 'reduce' && args[0]) this.locals.set(args[0].word, field(args[0], {}));
      }
    }
  }
  lookup(id: string) {
    return this.locals.get(id) ?? this.names.get(id);
  }
  private annotation(i: number, end: number) {
    let label = this.tokens[i]?.word ?? '';
    while (i + 1 < end && ['[', ']', '?'].includes(this.tokens[i + 1].word)) label += this.tokens[++i].word;
    return this.typed({ typeLabel: label });
  }
  typed(input?: Value, depth = 0): Value | undefined {
    if (!input || depth > 12) return;
    if (input.value || !input.typeLabel) return input;
    const label = input.typeLabel;
    if (label.endsWith('[]') || label.endsWith('?')) {
      const list = label.endsWith('[]');
      const item = this.typed({ typeLabel: label.slice(0, list ? -2 : -1) }, depth + 1)?.value;
      return item ? { ...input, value: { kind: list ? 'list' : 'optional', item } } : input;
    }
    if (['Int', 'Bool', 'Float', 'String'].includes(label)) return { ...input, value: label as ValueType };
    const decl = this.names.get(label);
    if (decl?.kind !== 'record') return input;
    return {
      ...input,
      value: decl.value ?? {
        kind: 'record',
        fields: new Map((decl.members ?? []).map((f) => [f.name, f.value ?? 'Unknown'])),
      },
      members: decl.members,
    };
  }
  private unwrap(v?: Value): Value | undefined {
    return v?.value && typeof v.value === 'object' && v.value.kind === 'optional'
      ? { value: v.value.item, typeLabel: v.typeLabel?.replace(/\?$/, '') }
      : v;
  }
  memberSymbols(v?: Value): JotSymbol[] {
    if (!v) return [];
    const decl = this.names.get(v.typeLabel ?? '');
    if (decl?.kind === 'record') return decl.members ?? [];
    if (v.members) return v.members;
    if (v.value && typeof v.value === 'object' && v.value.kind === 'record') {
      const label = typeName(v.value);
      const records = this.info.symbols.filter((s) => s.kind === 'record' && s.value && typeName(s.value) === label);
      if (records.length === 1) return records[0].members ?? [];
    }
    return [];
  }
  private receiver(index: number, depth = 0): Value | undefined {
    if (index < 0 || depth > 24) return;
    const t = this.tokens,
      token = t[index];
    if (!token) return;
    if (token.word === ')' && token.pair !== undefined) {
      const i = token.pair;
      const method = t[i - 1]?.word;
      if (member(t[i - 2]?.word)) {
        const root = this.receiver(i - 3, depth + 1);
        if (method === 'map') {
          const param = i + 1;
          const input = listItem(root);
          if (input && t[param + 1]?.word === '=>') {
            let mapped: Value | undefined;
            if (t[param].word === t[param + 2]?.word) {
              if (param + 3 === index) return root;
              if (t[param + 3]?.word === '.' && param + 5 === index)
                mapped = this.typed(this.memberSymbols(input).find((f) => f.name === t[param + 4].word));
            }
            if (mapped?.value)
              return {
                value: { kind: 'list', item: mapped.value },
                typeLabel: (mapped.typeLabel ?? typeName(mapped.value)) + '[]',
              };
          }
          return input && { value: { kind: 'list', item: 'Unknown' } };
        }
        const call = methods(root?.value, root?.typeLabel).find((m) => m.label === method);
        return call && this.typed({ typeLabel: call.result });
      }
      const fn = this.lookup(method);
      if (fn?.kind === 'fn') return this.typed({ typeLabel: fn.typeLabel });
      const builtin = pure.find((b) => b.label === method);
      if (builtin) return this.typed({ typeLabel: builtin.result });
      return !identifier(method) ? this.receiver(index - 1, depth + 1) : undefined;
    }
    if (member(t[index - 1]?.word)) {
      let root = this.receiver(index - 2, depth + 1);
      if (t[index - 1].word === '?.') root = this.unwrap(root);
      const matched = this.memberSymbols(root).find((m) => m.name === token.word);
      if (matched) return this.typed(matched);
      const value = root?.value;
      const prop = value && members(value).find((m) => m.name === token.word);
      return prop && this.typed({ typeLabel: prop.type });
    }
    if (token.word.startsWith('"')) return { value: 'String' };
    if (/^\d/.test(token.word)) return { value: token.word.includes('.') ? 'Float' : 'Int' };
    if (['true', 'false'].includes(token.word)) return { value: 'Bool' };
    return this.typed(this.lookup(token.word));
  }
  private beforeDot(index: number) {
    const value = this.receiver(index - 1);
    return this.tokens[index]?.word === '?.' ? this.unwrap(value) : value;
  }
  owner() {
    const t = this.tokens;
    const dot = t.length - (member(t.at(-1)?.word) ? 1 : 2);
    return member(t[dot]?.word) ? this.beforeDot(dot) : undefined;
  }
  memberItems(owner: Value, hasArgs: boolean): CompletionItem[] {
    const symbols = this.memberSymbols(owner);
    const fields = owner.value ? members(owner.value) : [];
    const actions = symbols.filter((s) => s.kind === 'action').map((s) => suggestion(callable(s), hasArgs));
    const items = fields.map(({ name: label, type: detail }): CompletionItem => {
      const source = symbols.find((s) => s.name === label);
      const help =
        owner.value === 'String' ? metrics[label] : label === 'length' ? 'Count the items in this list.' : undefined;
      return {
        label,
        detail,
        kind: Kind.Field,
        ...(source ? documented(source) : help ? { documentation: markdown(help) } : {}),
      };
    });
    return [...actions, ...items, ...methods(owner.value, owner.typeLabel).map((m) => suggestion(m, hasArgs))];
  }
  method(label: string): Callable | undefined {
    const owner = this.owner();
    return methods(owner?.value, owner?.typeLabel).find((m) => m.label === label);
  }
  activeCall(): { call: Callable; argument: number } | undefined {
    if (this.hidden) return;
    const t = this.tokens;
    const index = [...this.stack].reverse().find((i) => t[i].word === '(');
    if (index === undefined || index === 0 || !identifier(t[index - 1].word)) return;
    const label = t[index - 1].word;
    const argument = t[index].commas;
    let call: Callable | undefined;
    if (member(t[index - 2]?.word)) {
      const owner = this.beforeDot(index - 2);
      const item = this.memberSymbols(owner).find((m) => m.kind === 'action' && m.name === label);
      call = item ? callable(item) : methods(owner?.value, owner?.typeLabel).find((m) => m.label === label);
    } else {
      if (['fn', 'action', 'event'].includes(t[index - 2]?.word)) return;
      const symbol = this.lookup(label);
      call = symbol?.parameters ? callable(symbol) : pure.find((m) => m.label === label);
    }
    return call && { call, argument: Math.min(argument, Math.max(0, call.params.length - 1)) };
  }
}
