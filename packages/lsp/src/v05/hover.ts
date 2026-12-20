/**
 * v0.5 hover: tags, variants, attributes, actions, directives, control lines
 * and, with sample data, the value of a `&` path.
 */

import { Hover, MarkupKind } from 'vscode-languageserver/node';

import { attrSpecFor, CONTROL, LEGACY, type Vocabulary, elementOf, lookupPath } from './completions';
import { attributeListAt, enclosingBlock, lineIndent, loopBindings, wordAt } from './context';
import { attrDoc, tagDoc } from './docs';

export interface HoverInput {
  vocabulary?: Vocabulary;
  text: string;
  line: number;
  character: number;
  sample?: unknown;
}

export function hoverV05(input: HoverInput): Hover | null {
  try {
    return hover(input);
  } catch {
    return null;
  }
}

function hover({ text, line, character, sample, vocabulary = LEGACY }: HoverInput): Hover | null {
  const { tags: TAGS, actions: BUILTIN_ACTIONS, directives: DIRECTIVES } = vocabulary;
  const w = wordAt(text, line, character);
  if (!w) return null;
  const range = { start: { line, character: w.start }, end: { line, character: w.end } };
  const result = (value: string): Hover => ({ contents: { kind: MarkupKind.Markdown, value }, range });
  const before = w.line.slice(0, w.start);

  if (w.word.startsWith('@')) {
    const name = w.word.slice(1);
    const a = Object.hasOwn(BUILTIN_ACTIONS, name) && BUILTIN_ACTIONS[name];
    return result(a ? `**@${name}** (built-in)\n\n${a.doc}\n\n\`${a.example}\`` : `**@${name}**\n\nAn app action: handled by the host app or the server’s \`actions\`.`);
  }
  if (w.word.startsWith('&')) {
    const path = w.word.slice(1);
    const value = lookupPath(sample, path.split('.'));
    return result(value === undefined ? `\`&${path}\` — data from the screen’s loader.` : `\`&${path}\` — sample value:\n\n${json(value)}`);
  }
  if (w.word.startsWith('$')) {
    const [name, ...rest] = w.word.slice(1).split('.');
    const opener = vocabulary.mirrored ? '~>' : '~';
    const scope = loopBindings(text.split(/\r?\n/), line, vocabulary.mirrored);
    const binding = scope.find((b) => b.name === name);
    if (!binding) return result(`\`${w.word}\` — not bound here: loop variables come from an enclosing \`${opener} for (… as $${name})\`.`);
    if (!binding.source) return result(`\`$${name}\` — the index in the enclosing \`${opener} for\`, from 0.`);
    const element = elementOf(sample, binding.source, scope.slice(scope.indexOf(binding) + 1));
    const value = element === undefined ? undefined : lookupPath(element, rest);
    const what = `\`${w.word}\` — ${rest.length ? 'a field of ' : ''}an element of \`${binding.source}\`.`;
    return result(value === undefined ? what : `${what} Sample value:\n\n${json(value)}`);
  }

  // Directives and control lines.
  if (/^\s*>>\s*$/.test(before) && DIRECTIVES[w.word]) return result(`**>> ${w.word}**\n\n${DIRECTIVES[w.word]}`);
  if (/^\s*~\s*$/.test(before) || /^\s*~\s*else\s+$/.test(before)) {
    const key = /else\s+$/.test(before) && w.word === 'if' ? 'else if' : w.word;
    if (CONTROL[key]) return result(`**~ ${key}**\n\n${CONTROL[key].doc}`);
  }

  // Inside an attribute list: the attribute under the cursor.
  const element = attributeListAt(text, line, character);
  if (element) {
    const key = w.word.split('^')[0];
    const after = w.line.slice(w.end);
    const isKey = /^(?:\^[\w-]+)?=|^[\s\]]|^$/.test(after) && !/=\s*["']?$/.test(before);
    if (isKey) {
      const lines = text.split(/\r?\n/);
      let openerLine = line;
      while (openerLine > 0 && !/^\s*(?:>|!>)|\/>/.test(lines[openerLine])) openerLine--;
      const parent = enclosingBlock(lines, openerLine, lineIndent(lines[openerLine]));
      const spec = attrSpecFor(element, parent, key, vocabulary);
      if (spec) return result(attrDoc(key, spec));
    }
    return null;
  }

  // A tag after `>`, `!>`, `/>`, `<`, or its variant after the dot.
  const [tag, variant] = w.word.split('.');
  if (/(?:^\s*(?:>|!>|<)|\/>)\s*$/.test(before)) {
    const spec = TAGS[tag];
    if (spec) {
      if (variant && spec.variants?.includes(variant)) return result(`**${tag}.${variant}**${variant === spec.defaultVariant ? ' (default)' : ''}\n\n${tagDoc(tag, spec)}`);
      return result(`**${tag}**\n\n${tagDoc(tag, spec)}`);
    }
  }
  return null;
}

function json(value: unknown): string {
  const text = JSON.stringify(value, null, 2) ?? String(value);
  const lines = text.split('\n');
  return '```json\n' + (lines.length > 12 ? [...lines.slice(0, 12), '…'] : lines).join('\n') + '\n```';
}
