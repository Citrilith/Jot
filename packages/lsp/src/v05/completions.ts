/**
 * v0.5 completions, driven by the compiler's vocabulary (`jotlang/v05`).
 */

import {
  ALL_EVENTS,
  ARIA_ATTRS,
  BARE_TAG,
  BUILTIN_ACTIONS,
  DEFAULT_BREAKPOINTS,
  FIELD_TYPES,
  GLOBAL_ATTRS,
  POSITIONS,
  SPACE_TOKENS,
  TAGS,
  type AttrSpec,
  type TagSpec,
} from 'jotlang/v05';
import { CompletionItem, CompletionItemKind, InsertTextFormat, MarkupKind } from 'vscode-languageserver/node';

import { cursorContext, type ElementRef, type LoopBinding } from './context';
import { attrDoc, tagDoc } from './docs';

export interface Vocabulary {
  mirrored?: boolean;
  tags: typeof TAGS;
  globals: typeof GLOBAL_ATTRS;
  actions: typeof BUILTIN_ACTIONS;
  directives: Record<string, string>;
}

export interface CompletionInput {
  vocabulary?: Vocabulary;
  text: string;
  line: number;
  character: number;
  /** Breakpoint names from the project config and the file's own `>> config:`. */
  breakpoints?: string[];
  /** A sample data object for `&` paths (`x.data.json`), when there is one. */
  sample?: unknown;
}

export const DIRECTIVES: Record<string, string> = {
  meta: 'Screen metadata: `>> meta [title="…"]`.',
  style: 'Theme tokens or CSS for web targets.',
  config: 'Breakpoints and other settings for this file.',
  document: 'The screen’s content.',
};

export const LEGACY: Vocabulary = { tags: TAGS, globals: GLOBAL_ATTRS, actions: BUILTIN_ACTIONS, directives: DIRECTIVES };

export const CONTROL: Record<string, { snippet: string; doc: string }> = {
  for: { snippet: 'for (&${1:items} as \\$${2:item}):\n$0\n~<', doc: 'Repeats its children for each element of a list. `~ for (&list as $x, $i):` binds the element and its index.' },
  if: { snippet: 'if (${1:&condition}):\n$0\n~<', doc: 'Shows its children when the condition holds. May be followed by `~ else if (…):` and `~ else:`.' },
  'else if': { snippet: 'else if (${1:&condition}):\n$0', doc: 'Another condition after `~ if`.' },
  else: { snippet: 'else:\n$0', doc: 'Shown when no condition above holds.' },
};

export function completionsV05(input: CompletionInput): CompletionItem[] {
  try {
    return complete(input);
  } catch {
    return [];
  }
}

function complete({ text, line, character, breakpoints = [], sample, vocabulary = LEGACY }: CompletionInput): CompletionItem[] {
  const { tags: TAGS, actions: BUILTIN_ACTIONS, directives: DIRECTIVES } = vocabulary;
  const ctx = cursorContext(text, line, character, vocabulary.mirrored);
  // The document without the word being typed, for names it already uses.
  const lines = text.split(/\r?\n/);
  const current = lines[line] ?? '';
  const wordStart = current.slice(0, character).search(/[@&$]?[\w.]*$/);
  lines[line] = current.slice(0, wordStart) + current.slice(character).replace(/^[\w.]*/, '');
  const others = lines.join('\n');
  switch (ctx.kind) {
    case 'directive':
      return Object.entries(DIRECTIVES).map(([name, doc]) => item(name, CompletionItemKind.Module, doc));
    case 'tag':
      return Object.entries(TAGS)
        .filter(([, spec]) => spec.forms.includes(ctx.form))
        .map(([name, spec]) => ({ ...item(name, CompletionItemKind.Class, tagDoc(name, spec)), detail: formsDetail(spec) }));
    case 'variant': {
      const spec = TAGS[ctx.tag];
      return (spec?.variants ?? []).map((v) => ({
        ...item(v, CompletionItemKind.EnumMember, `\`${ctx.tag}.${v}\``),
        detail: v === spec?.defaultVariant ? 'default' : undefined,
      }));
    }
    case 'attribute': {
      if (ctx.namespace === 'on') return eventsFor(ctx.element, vocabulary).map((e) => item(e, CompletionItemKind.Event, `\`on.${e}=@action\``));
      if (ctx.namespace === 'aria') return Object.entries(ARIA_ATTRS).map(([k, s]) => item(k, CompletionItemKind.Property, attrDoc(`aria.${k}`, s)));
      if (ctx.namespace === 'data') return [];
      const attrs = attributesFor(ctx.element, ctx.parent, vocabulary);
      const items = Object.entries(attrs).map(([k, s]) => ({
        ...item(k, CompletionItemKind.Property, attrDoc(k, s)),
        insertText: s.kind === 'boolean' ? k : `${k}=`,
        command: s.kind === 'boolean' ? undefined : { title: 'Suggest', command: 'editor.action.triggerSuggest' },
      }));
      for (const ns of ['on', 'aria', 'data']) {
        items.push({
          ...item(`${ns}.`, CompletionItemKind.Module, ns === 'on' ? 'Event handlers: `on.press=@action`.' : ns === 'aria' ? 'Accessibility: `aria.label="…"`.' : 'Data attributes for tests and web targets: `data.testid="…"`.'),
          insertText: `${ns}.`,
          command: { title: 'Suggest', command: 'editor.action.triggerSuggest' },
        });
      }
      return items;
    }
    case 'value': {
      const spec = attrSpecFor(ctx.element, ctx.parent, ctx.key, vocabulary);
      return valuesFor(ctx.key, spec).map((v) => item(v, CompletionItemKind.Value));
    }
    case 'breakpoint':
      return [...new Set([...Object.keys(DEFAULT_BREAKPOINTS), ...breakpoints])].map((b) =>
        item(b, CompletionItemKind.Constant, DEFAULT_BREAKPOINTS[b] !== undefined ? `From ${DEFAULT_BREAKPOINTS[b]}px wide.` : 'Declared in `breakpoints { }`.'),
      );
    case 'action': {
      const items = Object.entries(BUILTIN_ACTIONS).map(([name, a]) => ({
        ...item(name, CompletionItemKind.Function, `${a.doc}\n\n\`${a.example}\``),
        detail: 'built-in',
        insertText: a.max === 0 ? name : `${name}($1)`,
        insertTextFormat: a.max === 0 ? InsertTextFormat.PlainText : InsertTextFormat.Snippet,
      }));
      for (const name of usedNames(others, /@([A-Za-z_]\w*)/g)) {
        if (!(name in BUILTIN_ACTIONS)) items.push({ ...item(name, CompletionItemKind.Function), detail: 'app action', insertText: name, insertTextFormat: InsertTextFormat.PlainText });
      }
      return items;
    }
    case 'data': {
      const paths = new Set([...samplePaths(sample), ...usedNames(others, /&([A-Za-z_][\w.]*\w)/g)]);
      return pathItems(paths, ctx.prefix, CompletionItemKind.Field);
    }
    case 'variable': {
      const names = ctx.scope.map((b) => b.name);
      const paths = new Set(names);
      for (const b of ctx.scope) {
        const element = b.source ? elementOf(sample, b.source, ctx.scope) : undefined;
        for (const p of samplePaths(element)) paths.add(`${b.name}.${p}`);
      }
      for (const p of usedNames(others, /\$([A-Za-z_][\w.]*\w)/g)) if (names.includes(p.split('.')[0])) paths.add(p);
      return pathItems(paths, ctx.prefix, CompletionItemKind.Variable);
    }
    case 'control':
      return Object.entries(CONTROL).map(([name, c]) => ({
        ...item(name, CompletionItemKind.Keyword, c.doc),
        insertText: c.snippet,
        insertTextFormat: InsertTextFormat.Snippet,
      }));
    case 'closer': {
      const open = ctx.open;
      if (!open?.tag) return [];
      const label = open.variant ? `${open.tag}.${open.variant}` : open.tag;
      return [item(label, CompletionItemKind.Keyword, `Closes \`> ${label}\`.`)];
    }
    default:
      return [];
  }
}

function item(label: string, kind: CompletionItemKind, doc?: string): CompletionItem {
  const result: CompletionItem = { label, kind };
  if (doc) result.documentation = { kind: MarkupKind.Markdown, value: doc };
  return result;
}

function formsDetail(spec: TagSpec): string {
  const forms = spec.forms.map((f) => (f === 'block' ? '>' : f === 'void' ? '!>' : '/>'));
  return forms.join(' ');
}

export function specOf(ref: ElementRef | undefined, vocabulary: Vocabulary = LEGACY): TagSpec | undefined {
  if (!ref) return undefined;
  return ref.tag === undefined ? BARE_TAG : Object.hasOwn(vocabulary.tags, ref.tag) ? vocabulary.tags[ref.tag] : undefined;
}

/** Every attribute the element may take, including what its parent gives it. */
export function attributesFor(element: ElementRef, parent?: ElementRef, vocabulary: Vocabulary = LEGACY): Record<string, AttrSpec> {
  const spec = specOf(element, vocabulary);
  const parentSpec = specOf(parent, vocabulary);
  const variant = element.variant ?? spec?.defaultVariant;
  const parentVariant = parent?.variant ?? parentSpec?.defaultVariant;
  return {
    ...(spec?.attrs ?? {}),
    ...(variant ? spec?.variantAttrs?.[variant] ?? {} : {}),
    ...(parentSpec?.childAttrs ?? {}),
    ...(parentVariant ? parentSpec?.variantChildAttrs?.[parentVariant] ?? {} : {}),
    ...vocabulary.globals,
  };
}

export function attrSpecFor(element: ElementRef, parent: ElementRef | undefined, key: string, vocabulary: Vocabulary = LEGACY): AttrSpec | undefined {
  if (key.startsWith('aria.')) return ARIA_ATTRS[key.slice(5)];
  if (key.startsWith('on.')) return { kind: 'action', doc: 'Event handler.' };
  if (key.startsWith('data.')) return { kind: 'any', doc: 'Data attribute.' };
  return attributesFor(element, parent, vocabulary)[key];
}

function eventsFor(element: ElementRef, vocabulary: Vocabulary): string[] {
  const spec = specOf(element, vocabulary);
  const events = vocabulary === LEGACY ? ALL_EVENTS : ['press', ...(spec?.events ?? [])];
  return ['press', ...(spec?.events ?? [])].filter((e, i, all) => all.indexOf(e) === i && (events as readonly string[]).includes(e));
}

export function valuesFor(key: string, spec: AttrSpec | undefined): string[] {
  if (!spec) return [];
  if (spec.values) return [...spec.values];
  switch (spec.kind) {
    case 'boolean':
      return ['true', 'false'];
    case 'space':
      return [...SPACE_TOKENS];
    case 'size':
      return ['sm', 'md', 'lg'];
    case 'position':
      return [...POSITIONS];
    case 'pin':
      return [...POSITIONS, 'fill'];
    case 'span':
      return ['full'];
    case 'fill':
      return ['viewport', 'parent'];
    default:
      return key === 'type' ? [...FIELD_TYPES] : [];
  }
}

/** The first element of the list a `~ for` walks, in the sample data. */
export function elementOf(sample: unknown, source: string, scope: LoopBinding[], depth = 0): unknown {
  if (depth > 8) return undefined;
  const [head, ...rest] = source.slice(1).split('.');
  let base: unknown;
  if (source.startsWith('&')) base = lookupPath(sample, [head]);
  else {
    const outer = scope.find((b) => b.name === head);
    base = outer?.source ? elementOf(sample, outer.source, scope.slice(scope.indexOf(outer) + 1), depth + 1) : undefined;
  }
  const list = lookupPath(base, rest);
  return Array.isArray(list) ? list[0] : undefined;
}

export function lookupPath(value: unknown, path: string[]): unknown {
  let current = value;
  for (const segment of path) {
    if (Array.isArray(current)) current = current[0];
    if (current === null || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

function usedNames(text: string, re: RegExp): Set<string> {
  const names = new Set<string>();
  for (const m of text.matchAll(re)) names.add(m[1]);
  return names;
}

/** Dotted paths into a sample object, through the first element of lists. */
export function samplePaths(value: unknown, prefix = '', depth = 0, out: string[] = []): string[] {
  if (depth > 6 || value === null || typeof value !== 'object') return out;
  if (Array.isArray(value)) {
    if (value.length > 0) samplePaths(value[0], prefix, depth + 1, out);
    return out;
  }
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (!/^[A-Za-z_]\w*$/.test(key)) continue;
    const path = prefix ? `${prefix}.${key}` : key;
    out.push(path);
    if (!Array.isArray(child)) samplePaths(child, path, depth + 1, out);
  }
  return out;
}

/** Completes one path segment at a time: `cart.` offers `count`, `items`, … */
function pathItems(paths: Iterable<string>, prefix: string, kind: CompletionItemKind): CompletionItem[] {
  const dot = prefix.lastIndexOf('.');
  const base = dot >= 0 ? prefix.slice(0, dot + 1) : '';
  const segments = new Map<string, boolean>();
  for (const p of paths) {
    if (!p.startsWith(base)) continue;
    const rest = p.slice(base.length);
    if (rest === '') continue;
    const [segment, ...more] = rest.split('.');
    segments.set(segment, (segments.get(segment) ?? false) || more.length > 0);
  }
  return [...segments].map(([segment, hasChildren]) => ({ label: segment, kind, detail: hasChildren ? `${base}${segment}.…` : undefined }));
}
