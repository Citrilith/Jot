import { relative } from 'node:path';
import { projectSettings, readDeclaration, scriptSettings } from 'jotlang/project';
import { TAGS, BUILTIN_ACTIONS, GLOBAL_ATTRS } from 'jotlang/v06';
import {
  docMarkdown,
  type JotSymbol,
  type ValueType,
  type Outline,
  memberType,
  members,
  outline,
  typeName,
} from 'jotlang/tooling';
import {
  CompletionItemKind as Kind,
  type CompletionItem,
  type DocumentSymbol,
  type Hover,
  InsertTextFormat,
  MarkupKind,
  type Position,
  Range,
  SymbolKind,
  TextEdit,
} from 'vscode-languageserver/node';
import { attributeListAt, cursorContext, wordAt } from '../v05/context';
import { completionsV05, DIRECTIVES, type Vocabulary } from '../v05/completions';
import { hoverV05 } from '../v05/hover';
import { declaredBreakpoints, isConfigFile, loadSample } from '../v05/project';
import { type Screen, rangeFor } from './project';

import { commentItems } from './documentation';
import { ScriptCursor } from './cursor';
import { callable, documented, invocation, markdown, metrics, pure, signature, suggestion } from './builtins';
import { keywordItems } from './snippets';
import { blockItem, closeItem, controlHover, controlItems, inComment } from './markers';
import type { SignatureHelp } from 'vscode-languageserver/node';

const symbolKinds: Record<JotSymbol['kind'], SymbolKind> = {
  state: SymbolKind.Variable,
  let: SymbolKind.Constant,
  derive: SymbolKind.Property,
  prop: SymbolKind.Field,
  record: SymbolKind.Struct,
  action: SymbolKind.Event,
  fn: SymbolKind.Function,
  event: SymbolKind.Event,
  component: SymbolKind.Class,
  store: SymbolKind.Namespace,
  resource: SymbolKind.Property,
};
function vocabulary(screen: Screen): Vocabulary {
  const local = screen.project.profile === 'local';
  return {
    mirrored: true,
    tags: TAGS,
    globals: GLOBAL_ATTRS,
    actions: BUILTIN_ACTIONS,
    directives: local
      ? {
          ...DIRECTIVES,
          props: 'Declare typed inputs for a component.',
          script: 'Define local state, derived values, pure functions, actions or component events.',
        }
      : { ...DIRECTIVES, props: 'Declare read-only inputs.', actions: 'Declare external action signatures.' },
  };
}

function inlineRange(line: number, from: number, to: number) {
  return Range.create(line, from, line, to);
}

function includes(range: Range, position: Position) {
  return (
    (range.start.line < position.line ||
      (range.start.line === position.line && range.start.character <= position.character)) &&
    (range.end.line > position.line || (range.end.line === position.line && range.end.character > position.character))
  );
}

function values(symbols: JotSymbol[]) {
  return symbols.filter((s) => ['prop', 'state', 'derive', 'let', 'store'].includes(s.kind));
}

function unique(items: CompletionItem[]): CompletionItem[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    if (seen.has(item.label)) return false;
    seen.add(item.label);
    return true;
  });
}

function fields(type: ValueType | undefined, info: Outline, owner?: JotSymbol): CompletionItem[] {
  if (!type) return [];
  const candidates =
    typeof type === 'object' && type.kind === 'record'
      ? info.symbols.filter((s) => s.kind === 'record' && s.value && typeName(s.value) === typeName(type))
      : [];
  const source = owner?.members ?? (candidates.length === 1 ? candidates[0].members : undefined);
  return members(type).map(({ name, type: detail }) => {
    const symbol = source?.find((s) => s.name === name);
    const doc = type === 'String' ? metrics[name] : name === 'length' ? 'Count the items in the list.' : undefined;
    return {
      label: name,
      kind: Kind.Field,
      detail,
      ...(symbol ? documented(symbol) : doc ? { documentation: markdown(doc) } : {}),
    };
  });
}

/** Only the names immediately enclosing the cursor are visible. An inferred
 * record supplies completions even when the sample list is empty. */
function loopTypes(source: string, info: Outline, pos: Position): Map<string, ValueType | undefined> {
  const names = new Map<string, ValueType | undefined>();
  for (const loop of info.loops) {
    if (loop.span.line >= pos.line + 1 || !includes(rangeFor(source, loop.span), pos)) continue;
    const [head, ...tail] = loop.source.slice(1).split('.');
    const base = loop.source.startsWith('$')
      ? names.get(head)
      : values(info.symbols).find((x) => x.name === head)?.value;
    const collection = memberType(base, tail);
    const element =
      collection && typeof collection !== 'string' && collection.kind === 'list' ? collection.item : undefined;
    names.set(loop.name, element);
    if (loop.index) names.set(loop.index, 'Int');
  }
  return names;
}

function profileDescription(screen: Screen) {
  const { project: p } = screen;
  const origin = p.profileSource === 'default' ? 'default' : relative(p.root, p.profileSource) || 'project';
  return (
    'Jot ' +
    p.edition +
    ' · ' +
    p.profile +
    (p.strict ? ' · strict' : '') +
    '\n\nProfile from `' +
    origin.replaceAll('`', '') +
    '`.'
  );
}

function actionItems(
  screen: Screen,
  info: Outline,
  pos: Position,
  typed: string,
  addSigil = false,
): CompletionItem[] {
  const { line, character } = pos;
  const raw = screen.source.split(/\r?\n/)[line] ?? '';
  const before = raw.slice(0, character);
  const form = info.forms.some((s) => includes(rangeFor(screen.source, s), pos) && s.line < line + 1);
  const isPress = /(?:^|\[|\s)on\.press[ \t]*=[ \t]*@?[\w.]*$/.test(before);
  const suffix = raw.slice(character).match(/^[\w.]*/)?.[0] ?? '';
  const hasArgs = /^\s*\(/.test(raw.slice(character + suffix.length));
  const range = inlineRange(line, character - typed.length, character + suffix.length);
  const result: CompletionItem[] = [];
  const scope = loopTypes(screen.source, info, pos);
  const owner = attributeListAt(screen.source, line, character);
  const component = info.symbols.find((s) => s.kind === 'component' && s.name === owner?.tag);
  const listener = /\bon\.(\w+)\s*=\s*@?[\w.]*$/.exec(before);
  const event = component?.members?.find((m) => m.kind === 'event' && m.name === listener?.[1]);
  if (event?.members?.length)
    scope.set('event', { kind: 'record', fields: new Map(event.members.map((m) => [m.name, m.value!])) });
  function push(name: string, detail: string, args: number, doc?: string, entry?: JotSymbol) {
    if (typed.includes('.') && !name.startsWith(typed.split('.')[0] + '.')) return;
    const call = args > 0 && !hasArgs;
    let text = call ? name + '($1)' : name;
    if (entry && call) {
      text = invocation(callable(entry, name), false, true);
      for (const [index, parameter] of (entry.members ?? []).entries()) {
        const slot = '$' + '{' + (index + 1) + ':' + parameter.name + '}';
        for (const [local, type] of [...scope].reverse()) {
          const child = memberType(type, [parameter.name]);
          if (!child || !parameter.value || typeName(child) !== typeName(parameter.value)) continue;
          text = text.replace(slot, '$' + '{' + (index + 1) + ':\\$' + local + '.' + parameter.name + '}');
          break;
        }
      }
    }
    result.push({
      label: name,
      kind: Kind.Function,
      filterText: name,
      detail,
      documentation: doc,
      ...(entry ? documented(entry) : {}),
      ...(call ? { command: { title: 'Show parameters', command: 'editor.action.triggerParameterHints' } } : {}),
      textEdit: TextEdit.replace(range, (addSigil ? '@' : '') + text),
      insertTextFormat: call ? InsertTextFormat.Snippet : InsertTextFormat.PlainText,
    });
  }
  for (const entry of info.symbols)
    if (entry.kind === 'action' || entry.kind === 'event')
      push(entry.name, entry.detail, entry.parameters?.length ?? 0, undefined, entry);
  for (const store of info.symbols.filter((s) => s.kind === 'store')) {
    for (const entry of store.members ?? [])
      if (entry.kind === 'action') {
        push(store.name + '.' + entry.name, entry.detail, entry.parameters?.length ?? 0, undefined, entry);
      }
  }
  if (component) return result;
  for (const [name, action] of Object.entries(BUILTIN_ACTIONS)) {
    if (name.startsWith('form.') && !(form && isPress)) continue;
    push(name, action.example, action.min, action.doc);
  }
  if (screen.project.profile !== 'local' && !screen.project.strict) {
    for (const m of screen.source.matchAll(/\bon\.\w+[ \t]*=[ \t]*@([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)/g)) {
      const name = m[1];
      if (name !== typed && !/^(form|nav|screen|system|server)\./.test(name)) push(name, 'Host action', 0);
    }
  }
  return unique(result);
}

export class Features {
  readonly info: Outline;
  readonly vocab: Vocabulary;
  readonly data: unknown;
  constructor(
    readonly screen: Screen,
    buffer?: (file: string) => string | undefined,
  ) {
    const { source, project, path } = screen;
    this.info = outline(source, {
      profile: project.profile,
      readModule: (name) => readDeclaration(project, path, name),
      ...scriptSettings(path, project, undefined, buffer),
    });
    this.vocab = vocabulary(screen);
    this.data = project.profile === 'local' ? undefined : loadSample(path);
  }

  private script(pos: Position) {
    if (this.screen.path.endsWith('.jots')) return true;
    if (!this.info.script) return false;
    const range = rangeFor(this.screen.source, this.info.script);
    return (
      includes(range, pos) ||
      (pos.line === range.end.line &&
        pos.character === range.end.character &&
        !/^\s*<</.test(this.screen.source.split(/\r?\n/)[pos.line] ?? ''))
    );
  }

  signatureHelp(pos: Position): SignatureHelp | null {
    if (inComment(this.screen, pos)) return null;
    const cursor = new ScriptCursor(this.info, this.screen.source, pos, this.script(pos));
    const current = cursor.activeCall();
    if (!current) return null;
    return { signatures: [signature(current.call)], activeSignature: 0, activeParameter: current.argument };
  }

  private component(pos: Position) {
    const tag = attributeListAt(this.screen.source, pos.line, pos.character)?.tag;
    return (tag && this.info.symbols.find((s) => s.kind === 'component' && s.name === tag)) || undefined;
  }

  private event(pos: Position) {
    const component = this.component(pos);
    if (!component) return;
    const lines = this.screen.source.split(/\r?\n/);
    const prefix = [
      ...lines.slice(Math.max(0, pos.line - 8), pos.line),
      lines[pos.line]?.slice(0, pos.character),
    ].join('\n');
    const name = /\bon\.(\w+)\s*=\s*@[\w.]+\s*\([^)]*$/.exec(prefix)?.[1];
    return component.members?.find((s) => s.kind === 'event' && s.name === name);
  }

  completion(pos: Position): CompletionItem[] {
    const { screen, info, vocab } = this;
    const { source: text, path, project } = screen;
    const { line, character } = pos;
    const raw = text.split(/\r?\n/)[line] ?? '';
    const before = raw.slice(0, character),
      after = raw.slice(character);
    if (
      /^\s*%\{$/.test(before) &&
      !/^\s*(?:\}%|%\})/.test(after) &&
      !inComment(screen, { line, character: character - 2 })
    )
      return [blockItem(pos, before)];
    if (inComment(screen, pos)) return [];
    if (/^\s*%/.test(before)) return commentItems(info, text, pos, before);
    if (this.script(pos)) {
      const cursor = new ScriptCursor(info, text, pos, true);
      if (cursor.hidden) return [];
      const hasArgs = /^\w*\s*\(/.test(after);
      if (/\.\w*$/.test(before)) {
        const owner = cursor.owner();
        return owner ? cursor.memberItems(owner, hasArgs) : [];
      }
      if (/^\s*@\w*$/.test(before) && path.endsWith('.jots')) {
        return ['screen', 'session', 'app'].map((label) => ({
          label,
          kind: Kind.EnumMember,
          documentation: markdown('A store that lives for this ' + label + '.'),
        }));
      }
      const items: CompletionItem[] = [];
      const onlyTypes = /(?:\b\w+\s*:|->)\s*\w*$/.test(before);
      for (const s of [...cursor.locals.values(), ...info.symbols]) {
        if (onlyTypes && s.kind !== 'record') continue;
        if (s.kind === 'fn' || s.kind === 'action') items.push(suggestion(callable(s), hasArgs, Kind.Function));
        else
          items.push({
            label: s.name,
            kind: s.kind === 'record' ? Kind.Struct : s.kind === 'store' ? Kind.Module : Kind.Variable,
            detail: s.detail,
            ...documented(s),
          });
      }
      if (!onlyTypes) items.push(...pure.map((call) => suggestion(call, hasArgs, Kind.Function)));
      const component = info.symbols.some((s) => s.kind === 'event');
      return unique([
        ...items,
        ...keywordItems(path.endsWith('.jots'), cursor.inStore, cursor.inCallable, before, component),
      ]);
    }
    // A literal attribute containing @, $ or & is never a live reference.
    const reference = /[@$&][\w.]*$/.test(before);
    if (reference && (/(?:^|[^\\])\\[@$&][\w.]*$/.test(before) || new ScriptCursor(info, text, pos, false).hidden))
      return [];
    if (/^\s*~>?\s*(?:else\s+)?\w*$/.test(before)) return controlItems(pos, before, project.profile);
    const action = /(?:^|[^\w&$@\\])@([\w.]*)$/.exec(before);
    if (action) return actionItems(screen, info, pos, action[1]);
    const ctx = cursorContext(text, line, character, true);
    const settings = isConfigFile(path) ? {} : projectSettings(path, project);
    const fallback = () =>
      completionsV05({
        text,
        ...pos,
        vocabulary: vocab,
        sample: this.data,
        breakpoints: declaredBreakpoints(settings.projectConfig, text),
      });
    if (ctx.kind === 'directive' && !after.trim()) {
      const local = ['script', 'document', 'props', 'actions'];
      return fallback().map((i) =>
        local.includes(i.label)
          ? {
              ...i,
              insertText: i.label + ':\n  $0\n<< ' + i.label,
              insertTextFormat: InsertTextFormat.Snippet,
            }
          : i,
      );
    }
    // Suggest the required sigil when accepting a handler or a binding.
    // A quoted literal or an existing call must be left untouched.
    if (ctx.kind === 'value' && /^[\w.]*$/.test(ctx.prefix) && /=\s*[\w.]*$/.test(before)) {
      if (ctx.key.startsWith('on.') && !['link', 'span'].includes(ctx.element.tag ?? '')) {
        return actionItems(screen, info, pos, ctx.prefix, true);
      }
      if (ctx.key === 'bind' && project.profile === 'local') {
        const suffix = /^\w*/.exec(after)![0];
        const range = inlineRange(line, character - ctx.prefix.length, character + suffix.length);
        return info.symbols
          .filter((s) => s.kind === 'state')
          .map((s) => ({
            label: s.name,
            kind: Kind.Field,
            detail: s.detail,
            ...documented(s),
            textEdit: TextEdit.replace(range, '&' + s.name),
          }));
      }
    }
    if (ctx.kind === 'tag' && ctx.form !== 'inline') {
      const components = info.symbols.filter((s) => s.kind === 'component');
      if (components.length)
        return unique([
          ...components.map((s) => ({ label: s.name, kind: Kind.Class, detail: s.detail, ...documented(s) })),
          ...fallback(),
        ]);
    }
    if (ctx.kind === 'attribute') {
      const event = (i: CompletionItem) =>
        i.kind === Kind.Event && !/^\w*\s*=/.test(after)
          ? {
              ...i,
              insertText: i.label + '=@',
              command: { title: 'Suggest handlers', command: 'editor.action.triggerSuggest' },
            }
          : i;
      const component = info.symbols.find((s) => s.kind === 'component' && s.name === ctx.element.tag);
      if (component) {
        if (ctx.namespace && ctx.namespace !== 'on') return [];
        const props: CompletionItem[] = ctx.namespace
          ? []
          : [{ label: 'key', kind: Kind.Property, detail: 'String or Int' }];
        for (const s of component.members ?? []) {
          if (s.kind === 'event')
            props.push({
              label: (ctx.namespace ? '' : 'on.') + s.name,
              kind: Kind.Event,
              detail: s.detail,
              ...documented(s),
            });
          else if (!ctx.namespace)
            props.push({ label: s.name, kind: Kind.Property, detail: s.detail, ...documented(s) });
        }
        return props.map(event);
      }
      if (ctx.namespace === 'on') {
        if (['link', 'span'].includes(ctx.element.tag ?? '')) return [];
        return fallback().map(event);
      }
    }
    if (ctx.kind === 'data') {
      const bind = /\bbind[ \t]*=[ \t]*&[\w.]*$/.test(before);
      const known = values(info.symbols).filter((s) => !bind || s.kind === 'state');
      const [head, ...tail] = ctx.prefix.split('.');
      if (tail.length) {
        tail.pop();
        const type = memberType(known.find((s) => s.name === head)?.value, tail);
        if (type || project.strict || project.profile === 'local')
          return fields(type, info, !tail.length ? known.find((s) => s.name === head) : undefined);
      } else {
        const items = known.map((s) => ({ label: s.name, detail: s.detail, kind: Kind.Field, ...documented(s) }));
        return project.strict || project.profile === 'local' ? items : unique([...items, ...fallback()]);
      }
    }
    if (ctx.kind === 'variable') {
      const locals = loopTypes(text, info, pos);
      const event = this.event(pos);
      if (event?.members?.length) {
        const params = event.members.map((m) => [m.name, m.value!] as const);
        locals.set('event', { kind: 'record', fields: new Map(params) });
      }
      const [head, ...tail] = ctx.prefix.split('.');
      if (!tail.length && locals.size)
        return [...locals].map(([label, type]) => ({
          label,
          kind: Kind.Variable,
          detail: type && typeName(type),
        }));
      const type = memberType(locals.get(head), tail.slice(0, -1));
      if (type) return fields(type, info, head === 'event' ? event : undefined);
    }
    if (ctx.kind === 'value' && ctx.key === 'validate') {
      return info.symbols
        .filter((s) => s.kind === 'fn' && s.parameters?.length === 1 && s.detail.includes('-> Result<Unit,'))
        .map((s) => ({ label: s.name, kind: Kind.Function, detail: s.detail, ...documented(s) }));
    }
    if (ctx.kind === 'variant' && ctx.tag === 'button' && /\/>\s*button\.\w*$/.test(before)) {
      return [{ label: 'link', kind: Kind.EnumMember }];
    }
    if (ctx.kind === 'control') return controlItems(pos, before, project.profile);
    const base = fallback();
    if (/^\s*<~?$/.test(before) && project.profile !== 'document') return [...base, closeItem(pos, before)];
    if (ctx.kind === 'attribute' && project.profile !== 'local') return base.filter((i) => i.label !== 'validate');
    return base;
  }

  private symbol(pos: Position): JotSymbol | undefined {
    const w = wordAt(this.screen.source, pos.line, pos.character)?.word;
    if (!w) return;
    const [owner, member] = w.replace(/^[@&]/, '').split('.');
    const store = this.info.symbols.find((s) => s.kind === 'store' && s.name === owner);
    if (member && store) return store.members?.find((s) => s.name === member);
    if (w.startsWith('@'))
      return this.info.symbols.find((s) => (s.kind === 'action' || s.kind === 'event') && s.name === w.slice(1));
    if (!this.script(pos) && /^[&$]/.test(w) && !w.startsWith('$event.')) {
      const [name, ...tail] = w.slice(1).split('.');
      const root = w.startsWith('&') ? values(this.info.symbols).find((s) => s.name === name) : undefined;
      const base = root?.value ?? loopTypes(this.screen.source, this.info, pos).get(name);
      if (!tail.length) return root;
      const value = memberType(base, tail.slice(0, -1));
      if (value && typeof value === 'object' && value.kind === 'record') {
        const records = this.info.symbols.filter(
          (s) => s.kind === 'record' && s.value && typeName(s.value) === typeName(value),
        );
        if (records.length === 1) return records[0].members?.find((m) => m.name === tail.at(-1)) ?? root;
      }
      return root;
    }
    if (this.script(pos)) {
      const token = wordAt(this.screen.source, pos.line, pos.character)!;
      const ctx = new ScriptCursor(this.info, this.screen.source, { line: pos.line, character: token.end }, true);
      if (ctx.hidden) return;
      const value = ctx.lookup(owner);
      const field = ctx.memberSymbols(ctx.owner()).find((m) => m.name === w.split('.').at(-1));
      if (field && pos.character > token.start + owner.length) return field;
      return value;
    }
    const token = wordAt(this.screen.source, pos.line, pos.character);
    if (token && /^\s*!?>\s*$/.test(token.line.slice(0, token.start))) {
      return this.info.symbols.find((s) => s.kind === 'component' && s.name === w);
    }
    if (w.startsWith('$event.')) return this.event(pos)?.members?.find((m) => m.name === w.split('.')[1]);
    if (token && /^\s*=/.test(token.line.slice(token.end))) {
      const member = this.component(pos)?.members?.find((m) => (m.kind === 'event' ? 'on.' : '') + m.name === w);
      if (member) return member;
    }
    if (
      token &&
      (/\bvalidate\s*=\s*$/.test(token.line.slice(0, token.start)) ||
        (token.line[token.end] === '(' &&
          token.line.lastIndexOf('{', token.start) > token.line.lastIndexOf('}', token.start)))
    ) {
      return this.info.symbols.find((s) => s.kind === 'fn' && s.name === w);
    }
  }

  hover(pos: Position): Hover | null {
    const { source: text } = this.screen;
    const raw = text.split(/\r?\n/)[pos.line] ?? '';
    if (/^\s*%/.test(raw) || inComment(this.screen, pos)) return null;
    if (!this.script(pos)) {
      const marker = controlHover(raw, pos);
      if (marker) return marker;
    }
    const w = wordAt(text, pos.line, pos.character);
    if (!w) return null;
    const result = (value: string): Hover => ({
      contents: { kind: MarkupKind.Markdown, value },
      range: inlineRange(pos.line, w.start, w.end),
    });
    if (w.word === 'document' && /^\s*>>\s*$/.test(w.line.slice(0, w.start)))
      return result(profileDescription(this.screen));
    if (this.script(pos)) {
      const cursor = new ScriptCursor(this.info, text, { line: pos.line, character: w.end }, true);
      if (cursor.hidden) return null;
      const name = w.word.split('.').at(-1)!;
      const method = cursor.method(name) ?? (!cursor.lookup(name) ? pure.find((f) => f.label === name) : undefined);
      if (method) return result('`' + method.detail + '`\n\n' + method.documentation.value);
    }
    const symbol = this.symbol(pos);
    if (symbol) {
      const root = w.word.replace(/^[@&]/, '').split('.')[0];
      const store = this.info.symbols.some((s) => s.kind === 'store' && s.name === root);
      const segments = w.word.split('.').slice(w.word.startsWith('$event.') || store ? 2 : 1);
      const type = segments.length ? memberType(symbol.value, segments) : undefined;
      const detail = type ? w.word + ': ' + typeName(type) : symbol.detail;
      return result('`' + detail + '`\n\n' + docMarkdown(symbol));
    }
    if (w.word.startsWith('$')) {
      const [name, ...tail] = w.word.slice(1).split('.');
      const type = memberType(loopTypes(text, this.info, pos).get(name), tail);
      if (type) return result('`' + w.word + ': ' + typeName(type) + '`');
    }
    if (this.script(pos)) return null;
    return hoverV05({ text, ...pos, sample: this.data, vocabulary: this.vocab });
  }

  definition(pos: Position) {
    return this.definitionTarget(pos)?.range;
  }

  definitionTarget(pos: Position) {
    if (inComment(this.screen, pos)) return;
    const symbol = this.symbol(pos);
    if (!symbol) return;
    if (symbol.origin) {
      const { file, span, bom } = symbol.origin;
      return { file, range: rangeFor(bom ? '\uFEFF' : '', span) };
    }
    return { file: this.screen.path, range: rangeFor(this.screen.source, symbol.span) };
  }

  symbols(): DocumentSymbol[] {
    return this.info.symbols
      .filter((s) => !s.origin)
      .map((s) => {
        const range = rangeFor(this.screen.source, s.span);
        const children =
          s.kind === 'store' || s.kind === 'record'
            ? s.members?.map((m) => {
                const span = rangeFor(this.screen.source, m.span);
                return {
                  name: m.name,
                  detail: m.detail,
                  kind: symbolKinds[m.kind],
                  range: span,
                  selectionRange: span,
                };
              })
            : undefined;
        const outer = children?.length ? Range.create(range.start, children[children.length - 1].range.end) : range;
        return {
          name: s.name,
          detail: s.detail,
          kind: symbolKinds[s.kind],
          range: outer,
          selectionRange: range,
          children,
        };
      });
  }
}
