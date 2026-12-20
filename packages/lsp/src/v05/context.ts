/**
 * Where the cursor is in a v0.5 document, for completions and hover.
 *
 * It reads the text around the cursor rather than a syntax tree, so it also
 * works on the half-typed lines completions are asked for. Nesting comes from
 * indentation, which JOTL uses by convention (two spaces per level).
 */

export interface ElementRef {
  /** `undefined` for a bare tag (`> [pad=md]:`). */
  tag?: string;
  variant?: string;
}

export type CursorContext =
  | { kind: 'directive'; prefix: string }
  | { kind: 'tag'; form: 'block' | 'void' | 'inline'; prefix: string }
  | { kind: 'variant'; tag: string; prefix: string }
  | { kind: 'attribute'; element: ElementRef; parent?: ElementRef; namespace?: 'on' | 'aria' | 'data'; prefix: string }
  | { kind: 'value'; element: ElementRef; parent?: ElementRef; key: string; prefix: string }
  | { kind: 'breakpoint'; prefix: string }
  | { kind: 'action'; prefix: string }
  | { kind: 'data'; prefix: string }
  | { kind: 'variable'; prefix: string; scope: LoopBinding[] }
  | { kind: 'control'; prefix: string }
  | { kind: 'closer'; prefix: string; open?: ElementRef }
  | { kind: 'none' };

const NAME = '[A-Za-z_][\\w-]*';
const TAG_BEFORE_BRACKET = new RegExp(`(?:^\\s*(?:>>|!>|>)|/>)\\s*(?:(${NAME})(?:\\.([\\w-]+))?)?\\s*$`);
const OPENER = new RegExp(`^(\\s*)>\\s*(?:(${NAME})(?:\\.([\\w-]+))?)?\\s*(?:\\[|:)`);

export function lineIndent(line: string): number {
  return /^[ \t]*/.exec(line)![0].replace(/\t/g, '  ').length;
}

/** Whether an opener line leaves its block open (no `<` at the end). */
function opensBlock(line: string): boolean {
  if (!OPENER.test(line)) return false;
  const withoutComment = line.replace(/\s%(?!\{).*$/, '');
  return !/\s<\s*$/.test(withoutComment) && !/:\s*<\s*$/.test(withoutComment);
}

/** The innermost block whose children are indented deeper than [indent], above [line]. */
export function enclosingBlock(lines: string[], line: number, indent: number): ElementRef | undefined {
  for (let i = line - 1; i >= 0; i--) {
    const text = lines[i];
    if (text.trim() === '' || /^\s*%/.test(text)) continue;
    const own = lineIndent(text);
    if (own >= indent) continue;
    if (opensBlock(text)) {
      const m = OPENER.exec(text)!;
      return { tag: m[2], variant: m[3] };
    }
    if (/^\s*>>/.test(text)) return undefined;
  }
  return undefined;
}

/** A `$` name bound by `~ for (SOURCE as $name, $index)`. */
export interface LoopBinding {
  name: string;
  /** The list it walks, `&path` or `$var.path`; undefined for the index. */
  source?: string;
}

/** The `$` names bound by the `~ for` lines that enclose [line], innermost first. */
export function loopBindings(lines: string[], line: number, mirrored = false): LoopBinding[] {
  const bindings: LoopBinding[] = [];
  let indent = lineIndent(lines[line] ?? '');
  for (let i = line - 1; i >= 0 && indent > 0; i--) {
    const text = lines[i];
    if (text.trim() === '') continue;
    const own = lineIndent(text);
    if (own >= indent) continue;
    indent = own;
    const header = mirrored ? text.replace(/^(\s*)~>/, '$1~ ') : text;
    const m = /^\s*~\s*for\s*\(\s*([&$][A-Za-z_][\w.]*)?.*?\bas\s+\$([A-Za-z_]\w*)(?:\s*,\s*\$([A-Za-z_]\w*))?/.exec(header);
    if (!m) continue;
    bindings.push({ name: m[2], source: m[1] });
    if (m[3]) bindings.push({ name: m[3] });
  }
  return bindings;
}

export function loopVariables(lines: string[], line: number): string[] {
  return loopBindings(lines, line).map((b) => b.name);
}

/** The `[` of the attribute list the cursor is in, if any, as an offset into [before]. */
function openAttributeList(before: string): number | undefined {
  // Look back at most a few lines: attribute lists are short.
  const start = Math.max(0, before.length - 4000);
  const stack: number[] = [];
  let quote: string | undefined;
  for (let i = start; i < before.length; i++) {
    const c = before[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = undefined;
      continue;
    }
    if (stack.length > 0) {
      if (c === '"' || c === "'") quote = c;
      else if (c === '%') {
        const end = before.indexOf('\n', i);
        if (end < 0) return stack[stack.length - 1];
        i = end;
      } else if (c === '[') stack.push(i);
      else if (c === ']') stack.pop();
      continue;
    }
    if (c === '[') {
      const lineStart = before.lastIndexOf('\n', i - 1) + 1;
      const head = before.slice(lineStart, i);
      if (TAG_BEFORE_BRACKET.test(head) || /#("[^"]*"|'[^']*')\s*$/.test(head)) stack.push(i);
    }
  }
  // An open string inside a list is a value being typed: still in the list.
  return stack[stack.length - 1];
}

export function cursorContext(text: string, line: number, character: number, mirrored = false): CursorContext {
  text = text.replace(/\r\n?/g, '\n');
  const lines = text.split('\n');
  const current = lines[line] ?? '';
  const prefix = current.slice(0, character);

  // References and actions read the same in text and in attribute values.
  let m = /(?:^|[^\w&$@])@([A-Za-z_]\w*)?$/.exec(prefix);
  if (m) return { kind: 'action', prefix: m[1] ?? '' };
  m = /(?:^|[^\w&$@])&([A-Za-z_][\w.]*)?$/.exec(prefix);
  if (m) return { kind: 'data', prefix: m[1] ?? '' };
  m = /(?:^|[^\w&$@])\$([A-Za-z_][\w.]*)?$/.exec(prefix);
  if (m) return { kind: 'variable', prefix: m[1] ?? '', scope: loopBindings(lines, line, mirrored) };

  const offset = lines.slice(0, line).reduce((n, l) => n + l.length + 1, 0) + prefix.length;
  const bracket = openAttributeList(lines.join('\n').slice(0, offset));
  if (bracket !== undefined) return attributeContext(lines, text, bracket, offset);

  m = /^\s*>>\s*(\w*)$/.exec(prefix);
  if (m) return { kind: 'directive', prefix: m[1] };
  m = new RegExp(`(?:^\\s*(>|!>)|(/>))\\s*(${NAME})\\.([\\w-]*)$`).exec(prefix);
  if (m) return { kind: 'variant', tag: m[3], prefix: m[4] };
  m = new RegExp(`^\\s*(>|!>)\\s*(${NAME})?$`).exec(prefix);
  if (m) return { kind: 'tag', form: m[1] === '!>' ? 'void' : 'block', prefix: m[2] ?? '' };
  m = new RegExp(`/>\\s*(${NAME})?$`).exec(prefix);
  if (m) return { kind: 'tag', form: 'inline', prefix: m[1] ?? '' };
  m = (mirrored ? /^\s*~>?\s*((?:else\s+)?\w*)$/ : /^\s*~\s*(\w*)$/).exec(prefix);
  if (m) return { kind: 'control', prefix: m[1] };
  m = /^(\s*)<\s*([\w.-]*)$/.exec(prefix);
  if (m && !prefix.trimStart().startsWith('<<')) {
    return { kind: 'closer', prefix: m[2], open: enclosingBlock(lines, line, lineIndent(current) + 1) };
  }
  return { kind: 'none' };
}

function attributeContext(lines: string[], text: string, bracket: number, offset: number): CursorContext {
  const lineStart = text.lastIndexOf('\n', bracket - 1) + 1;
  const head = text.slice(lineStart, bracket);
  const tagMatch = TAG_BEFORE_BRACKET.exec(head);
  const element: ElementRef = { tag: tagMatch?.[1], variant: tagMatch?.[2] };
  const openerLine = text.slice(0, lineStart).split('\n').length - 1;
  const parent = /^\s*\/>/.test(head) || !/^\s*>|^\s*!>/.test(head) ? undefined : enclosingBlock(lines, openerLine, lineIndent(lines[openerLine] ?? ''));

  // The entry being typed: after the last whitespace outside strings.
  const inside = text.slice(bracket + 1, offset);
  let quote: string | undefined;
  let tokenStart = 0;
  for (let i = 0; i < inside.length; i++) {
    const c = inside[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = undefined;
    } else if (c === '"' || c === "'") quote = c;
    else if (/\s/.test(c)) tokenStart = i + 1;
  }
  const last = inside.slice(tokenStart);
  // A 0.6 assignment may have padding on either side of the equals sign.
  const padded = /(?:^|[\s])([A-Za-z_][\w-]*(?:\.[\w-]+)?(?:\^[\w-]*)?)[ \t]*=[ \t]*(["']?[^"'\s]*)$/.exec(inside);
  const token = padded ? padded[1] + '=' + padded[2] : last;

  let m = /^([A-Za-z_][\w-]*(?:\.[\w-]+)?)(?:\^[\w-]*)?=(["']?)([^"'\s]*)$/.exec(token);
  if (m) {
    if (quote && !m[2]) return { kind: 'none' };
    return { kind: 'value', element, parent, key: m[1], prefix: m[3] };
  }
  if (quote) return { kind: 'none' };
  m = /^[A-Za-z_][\w-]*\^([\w-]*)$/.exec(token);
  if (m) return { kind: 'breakpoint', prefix: m[1] };
  m = /^(on|aria|data)\.([\w-]*)$/.exec(token);
  if (m) return { kind: 'attribute', element, parent, namespace: m[1] as 'on' | 'aria' | 'data', prefix: m[2] };
  m = /^([A-Za-z_][\w-]*)?$/.exec(token);
  if (m) return { kind: 'attribute', element, parent, prefix: m[1] ?? '' };
  return { kind: 'none' };
}

/** The word at a position, with the characters that may precede it (`@`, `&`, `$`, `.`). */
export function wordAt(text: string, line: number, character: number): { word: string; start: number; end: number; line: string } | undefined {
  const current = text.split(/\r?\n/)[line] ?? '';
  const re = /[@&$]?[A-Za-z_][\w-]*(?:\.[\w-]+)*/g;
  for (const m of current.matchAll(re)) {
    const start = m.index!;
    const end = start + m[0].length;
    if (character >= start && character <= end) return { word: m[0], start, end, line: current };
  }
  return undefined;
}

/** The attribute list around a position, if the position is inside one. */
export function attributeListAt(text: string, line: number, character: number): ElementRef | undefined {
  text = text.replace(/\r\n?/g, '\n');
  const lines = text.split('\n');
  const offset = lines.slice(0, line).reduce((n, l) => n + l.length + 1, 0) + character;
  const bracket = openAttributeList(text.slice(0, offset));
  if (bracket === undefined) return undefined;
  const lineStart = text.lastIndexOf('\n', bracket - 1) + 1;
  const m = TAG_BEFORE_BRACKET.exec(text.slice(lineStart, bracket));
  return { tag: m?.[1], variant: m?.[2] };
}
