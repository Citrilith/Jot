import { strict as assert } from 'node:assert';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { CompletionItem, DiagnosticSeverity, MarkupContent } from 'vscode-languageserver/node';

import { completionsV05 } from '../v05/completions';
import { cursorContext, loopVariables } from '../v05/context';
import { diagnosticsV05 } from '../v05/diagnostics';
import { hoverV05 } from '../v05/hover';
import { declaredBreakpoints, loadSample } from '../v05/project';

/** Splits a document at `|`, the cursor. */
function at(source: string): { text: string; line: number; character: number } {
  const offset = source.indexOf('|');
  assert.ok(offset >= 0, 'no cursor in source');
  const text = source.slice(0, offset) + source.slice(offset + 1);
  const before = text.slice(0, offset).split('\n');
  return { text, line: before.length - 1, character: before[before.length - 1].length };
}

function labels(items: CompletionItem[]): string[] {
  return items.map((i) => i.label);
}

function complete(source: string, extra: { sample?: unknown; breakpoints?: string[] } = {}): string[] {
  return labels(completionsV05({ ...at(source), ...extra }));
}

function hoverText(source: string, sample?: unknown): string | undefined {
  const h = hoverV05({ ...at(source), sample });
  return h ? (h.contents as MarkupContent).value : undefined;
}

const SCREEN = `>> document:
  > flex [dir=row gap=md]:
    > button.primary [on.press=@navigate("/cart")]: Cart <
  <
<<
`;

describe('v0.5 diagnostics', () => {
  it('reports nothing for a valid screen', () => {
    assert.deepEqual(diagnosticsV05(SCREEN), []);
  });

  it('reports an unknown tag with a 0-based range and the hint', () => {
    const [d, ...rest] = diagnosticsV05('>> document:\n  > heding: Hi <\n<<\n');
    assert.equal(rest.length, 0);
    assert.equal(d.code, 'unknown-tag');
    assert.equal(d.severity, DiagnosticSeverity.Error);
    assert.equal(d.source, 'jotl');
    assert.deepEqual(d.range, { start: { line: 1, character: 4 }, end: { line: 1, character: 10 } });
    assert.match(d.message, /heding/);
    assert.match(d.message, /heading/);
  });

  it('uses the nearest jotl.config.jot for breakpoints', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jotl-lsp-'));
    const screen = '>> document:\n  > text [align^phone=center]: Hi <\n<<\n';
    assert.equal(diagnosticsV05(screen, join(dir, 'a.jot'))[0]?.code, 'unknown-breakpoint');
    writeFileSync(join(dir, 'jotl.config.jot'), '>> config:\n  breakpoints { phone: 400px }\n<<\n');
    assert.deepEqual(diagnosticsV05(screen, join(dir, 'a.jot')), []);
  });

  it('checks jotl.config.jot itself', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jotl-lsp-'));
    const path = join(dir, 'jotl.config.jot');
    assert.deepEqual(diagnosticsV05('>> config:\n  breakpoints { phone: 400px }\n<<\n', path), []);
    assert.ok(diagnosticsV05('>> config:\n  breakpoints { phone 400px }\n<<\n', path).length > 0);
  });
});

describe('v0.5 cursor context', () => {
  it('reads the form of the tag being typed', () => {
    assert.deepEqual(cursorContext(...args('  > fl|')), { kind: 'tag', form: 'block', prefix: 'fl' });
    assert.deepEqual(cursorContext(...args('  !> |')), { kind: 'tag', form: 'void', prefix: '' });
    assert.deepEqual(cursorContext(...args('  > text: Hi /> b|')), { kind: 'tag', form: 'inline', prefix: 'b' });
  });

  it('finds the element and its parent for attributes', () => {
    const ctx = cursorContext(...args('>> document:\n  > grid.fixed [cols=2]:\n    > card [|'));
    assert.equal(ctx.kind, 'attribute');
    if (ctx.kind !== 'attribute') return;
    assert.deepEqual(ctx.element, { tag: 'card', variant: undefined });
    assert.deepEqual(ctx.parent, { tag: 'grid', variant: 'fixed' });
  });

  it('follows attribute lists over several lines and skips strings', () => {
    const ctx = cursorContext(...args('  > button [\n    aria.label="a ] b"\n    on.|'));
    assert.equal(ctx.kind, 'attribute');
    if (ctx.kind === 'attribute') assert.equal(ctx.namespace, 'on');
  });

  it('is not inside a list after it closes', () => {
    assert.equal(cursorContext(...args('  > text [align=center]: Hi |')).kind, 'none');
    assert.equal(cursorContext(...args('  > text: see [this|')).kind, 'none');
  });

  it('binds loop variables from enclosing ~ for lines', () => {
    const { text, line } = at('~ for (&orders as $o, $i):\n  ~ for (&o.items as $item):\n    > text: |\n  ~<\n~<');
    assert.deepEqual(loopVariables(text.split('\n'), line).sort(), ['i', 'item', 'o']);
  });
});

function args(source: string): [string, number, number] {
  const { text, line, character } = at(source);
  return [text, line, character];
}

describe('v0.5 completions', () => {
  it('offers block tags after >, void tags after !>, inline tags after />', () => {
    const block = complete('>> document:\n  > |');
    assert.ok(block.includes('flex') && block.includes('heading') && block.includes('card'));
    assert.ok(!block.includes('field') && !block.includes('badge'));
    const voids = complete('>> document:\n  !> |');
    assert.ok(voids.includes('field') && voids.includes('image') && voids.includes('divider'));
    assert.ok(!voids.includes('flex'));
    const inline = complete('>> document:\n  > text: Hi /> |');
    assert.ok(inline.includes('badge') && inline.includes('link') && inline.includes('icon'));
    assert.ok(!inline.includes('card'));
  });

  it('offers variants after the dot', () => {
    assert.deepEqual(complete('  > button.|'), ['secondary', 'primary', 'ghost', 'danger']);
    assert.deepEqual(complete('  > heading.|'), ['1', '2', '3', '4', '5', '6']);
  });

  it('offers the tag’s attributes, the parent’s child attributes and the namespaces', () => {
    const attrs = complete('>> document:\n  > flex [dir=row]:\n    > card [|');
    for (const a of ['gap', 'pad', 'align', 'grow', 'id', 'key', 'class', 'on.', 'aria.', 'data.']) assert.ok(attrs.includes(a), a);
    const grid = complete('>> document:\n  > grid.flow:\n    > card [|');
    assert.ok(grid.includes('span') && !grid.includes('col'));
    const fixed = complete('>> document:\n  > grid:\n    > card [|');
    assert.ok(fixed.includes('col') && fixed.includes('area'));
    assert.ok(complete('  > grid.flow [|').includes('cols'));
  });

  it('offers events and aria names after the namespace', () => {
    assert.deepEqual(complete('  > button [on.|'), ['press']);
    assert.deepEqual(complete('  !> field [on.|'), ['press', 'change', 'input', 'focus', 'blur']);
    assert.ok(complete('  > button [aria.|').includes('label'));
  });

  it('offers values after =', () => {
    assert.deepEqual(complete('  > flex [dir=|'), ['col', 'row']);
    assert.deepEqual(complete('  > flex [gap=|'), ['none', 'xs', 'sm', 'md', 'lg', 'xl', 'xxl']);
    assert.deepEqual(complete('  > flex [gap^tablet=|'), ['none', 'xs', 'sm', 'md', 'lg', 'xl', 'xxl']);
    assert.ok(complete('  !> field [type="|').includes('email'));
    assert.ok(complete('>> document:\n  > stack:\n    > card [pin=|').includes('bottom-left'));
    assert.deepEqual(complete('  > button [aria.pressed=|'), ['true', 'false']);
  });

  it('offers default and declared breakpoints after ^', () => {
    assert.deepEqual(complete('  > flex [gap^|', { breakpoints: ['phone'] }), ['tablet', 'desktop', 'wide', 'phone']);
  });

  it('offers built-in and used actions after @', () => {
    const actions = complete('  > button [on.press=@addToCart]: Add <\n  > button [on.press=@|');
    assert.deepEqual(actions, ['navigate', 'back', 'reload', 'open', 'post', 'addToCart']);
  });

  it('offers data paths from sample data and the document, one segment at a time', () => {
    const sample = { cart: { count: 2, items: [{ name: 'Tote', price: 30 }] }, user: { name: 'Ada' } };
    assert.deepEqual(complete('  > text: &|', { sample }), ['cart', 'user']);
    assert.deepEqual(complete('  > text: &cart.|', { sample }), ['count', 'items']);
    assert.deepEqual(complete('  > text: &cart.items.|', { sample }), []);
    assert.deepEqual(complete('  > text: &promo.title <\n  > text: &pr|'), ['promo']);
  });

  it('offers loop variables in scope after $', () => {
    const items = complete('~ for (&products as $p):\n  > text: $p.name <\n  > text: $|\n~<\n> text: $q.x <');
    assert.deepEqual(items, ['p']);
    assert.deepEqual(complete('~ for (&products as $p):\n  > text: $p.name <\n  > text: $p.|\n~<'), ['name']);
    const sample = { orders: [{ id: 1, lines: [{ sku: 'a', qty: 2 }] }] };
    const nested = '~ for (&orders as $o, $i):\n  ~ for ($o.lines as $l):\n    > text: $|\n  ~<\n~<';
    assert.deepEqual(complete(nested, { sample }), ['l', 'o', 'i']);
    assert.deepEqual(complete(nested.replace('$|', '$o.|'), { sample }), ['id', 'lines']);
    assert.deepEqual(complete(nested.replace('$|', '$l.|'), { sample }), ['sku', 'qty']);
  });

  it('offers control keywords after ~ and the open tag after <', () => {
    assert.deepEqual(complete('  ~ |'), ['for', 'if', 'else if', 'else']);
    assert.deepEqual(complete('>> document:\n  > card.flat [pad=md]:\n    > text: Hi <\n  < |'), ['card.flat']);
  });

  it('offers directives after >>', () => {
    assert.deepEqual(complete('>> |'), ['meta', 'style', 'config', 'document']);
  });

  it('never throws', () => {
    for (const text of ['', '[', '> [', '> x [a="', '~ for (', '&', '@', '$', '<', '>>', '/>', '!>']) {
      assert.ok(Array.isArray(completionsV05({ text, line: 0, character: text.length })));
    }
  });
});

describe('v0.5 hover', () => {
  it('documents tags and variants', () => {
    assert.match(hoverText('  > fl|ex [dir=row]:')!, /\*\*flex\*\*[\s\S]*Linear layout[\s\S]*Gives its children: grow/);
    assert.match(hoverText('  > button.pri|mary: Go <')!, /\*\*button\.primary\*\*/);
    assert.match(hoverText('  !> ima|ge [src="a.png"]')!, /`!> image`/);
    assert.match(hoverText('  < car|d')!, /Self-contained/);
  });

  it('documents attributes, including a parent’s child attributes', () => {
    assert.match(hoverText('  > flex [ju|stify=between]:')!, /Main-axis distribution[\s\S]*between/);
    assert.match(hoverText('>> document:\n  > stack:\n    > card [pi|n=fill]:')!, /Position of this child/);
    assert.match(hoverText('  > button [aria.la|bel="Go"]:')!, /Accessible label/);
    assert.equal(hoverText('  > flex [dir=ro|w]:'), undefined);
  });

  it('documents actions and data paths', () => {
    assert.match(hoverText('  > button [on.press=@navi|gate("/")]:')!, /built-in[\s\S]*navigate/);
    assert.match(hoverText('  > button [on.press=@addTo|Cart]:')!, /app action/);
    assert.match(hoverText('  > text: &cart.co|unt <', { cart: { count: 2 } })!, /sample value:[\s\S]*2/);
    assert.match(hoverText('  > text: &cart.co|unt <')!, /data from the screen/);
    const loop = '~ for (&orders as $o, $i):\n  ~ for ($o.lines as $l):\n    > text: $l.q|ty $i <\n  ~<\n~<';
    const sample = { orders: [{ lines: [{ qty: 2 }] }] };
    assert.match(hoverText(loop, sample)!, /a field of an element of `\$o.lines`\. Sample value:[\s\S]*2/);
    assert.match(hoverText(loop.replace('$l.q|ty $i', '$l.qty $|i'), sample)!, /the index/);
    assert.match(hoverText('> text: $no|pe <')!, /not bound here/);
  });

  it('documents control lines and directives', () => {
    assert.match(hoverText('~ fo|r (&a as $x):')!, /Repeats/);
    assert.match(hoverText('~ else i|f (&a):')!, /Another condition/);
    assert.match(hoverText('>> docu|ment:')!, /content/);
  });
});

describe('project', () => {
  it('reads breakpoint names from config sections', () => {
    assert.deepEqual(declaredBreakpoints('>> config:\n  breakpoints { phone: 400px, tv: 1920px }\n<<', undefined), ['phone', 'tv']);
  });

  it('loads x.data.json next to x.jot', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jotl-lsp-'));
    writeFileSync(join(dir, 'a.data.json'), '{"title": "Hi"}');
    writeFileSync(join(dir, 'b.data.json'), '{oops');
    assert.deepEqual(loadSample(join(dir, 'a.jot')), { title: 'Hi' });
    assert.equal(loadSample(join(dir, 'b.jot')), undefined);
    assert.equal(loadSample(join(dir, 'c.jot')), undefined);
  });
});
