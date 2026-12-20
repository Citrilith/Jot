import { strict as assert } from 'node:assert';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { type MarkupContent, type TextEdit, Range } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { Features } from '../v06/features';
import { codeActions } from '../v06/actions';
import { diagnosticsForSource, screenFor } from '../v06/project';

const root = mkdtempSync(join(tmpdir(), 'jot-hints-'));
after(() => rmSync(root, { recursive: true, force: true }));
writeFileSync(join(root, 'jotkit.json'), '{"edition":"0.6","profile":"local"}');

function at(marked: string, file = 'main.jot', buffer?: (path: string) => string | undefined) {
  const path = join(root, file);
  const uri = pathToFileURL(path).href;
  const index = marked.indexOf('¦');
  assert.ok(index >= 0);
  const source = marked.replace('¦', '');
  const doc = TextDocument.create(uri, file.endsWith('jots') ? 'jotscript' : 'jotlang', 1, source);
  const pos = doc.positionAt(index);
  const screen = screenFor(doc)!;
  const features = new Features(screen, buffer);
  const items = features.completion(pos);
  return {
    source,
    items,
    labels: items.map((i) => i.label),
    feature: features,
    hover: (features.hover(pos)?.contents as MarkupContent)?.value,
    target: features.definitionTarget(pos),
    signature: features.signatureHelp(pos),
    action: () =>
      codeActions(
        screen,
        { textDocument: { uri }, range: Range.create(pos, pos), context: { diagnostics: [] } },
        buffer,
      ),
    apply: (edits: TextEdit[]) => TextDocument.applyEdits(doc, edits),
    uri,
  };
}

const setup =
  [
    '>> script:',
    '  %% One square on the board.',
    '  %% @field points Value printed on the tile.',
    '  type Tile = { id: Int, points: Int, cleared: Bool }',
    '  state tiles: Tile[] = [{ id: 2, points: 4, cleared: false }]',
    '  state name = "Fern"',
    '  %% Add two scores.',
    '  %% @param left Previous score.',
    '  %% @param right Points to add.',
    '  %% @returns Combined score.',
    '  %% @example total(3, 2)',
    '  fn total(left: Int, right: Int) -> Int { left + right }',
    '  %% Select one tile.',
    '  %% @param id Stable tile identifier.',
    '  %% @param points Value on this turn.',
    '  action choose(id: Int, points: Int) {}',
  ].join('\n') + '\n';
const view = (body: string, script = '') => setup + script + '\n<< script\n>> document:\n' + body + '\n<< document\n';
const script = (body: string) => view('  > text: Ready <', body);

test('shows checked documentation and numbered editable fields on a loop action', () => {
  const input = at(view('  ~> for (&tiles as $tile):\n    > button [on.press=@cho¦]: Pick <\n  <~'));
  const item = input.items.find((i) => i.label === 'choose')!;
  assert.match((item.documentation as MarkupContent).value, /Select one tile/);
  assert.equal((item.textEdit as TextEdit).newText, 'choose(${1:\\$tile.id}, ${2:\\$tile.points})$0');
  const hovered = at(view('  > button [on.press=@cho¦ose(3, 5)]: Pick <'));
  assert.match(hovered.hover!, /Stable tile identifier/);
  assert.match(hovered.hover!, /action choose\(id: Int, points: Int\)/);
  assert.equal(hovered.target?.range.start.line, 15);
});

test('signature help follows nested calls, comments and quoted commas', () => {
  const inner = at(script('  derive score = total(1, total(0,¦))')).signature!;
  assert.equal(inner.activeParameter, 1);
  assert.equal(inner.signatures[0].parameters?.[1].documentation, 'Points to add.');
  assert.match((inner.signatures[0].documentation as MarkupContent).value, /Combined score/);
  assert.equal(at(script('  derive score = total(total(1, 2), %{ a,b( }% ¦)')).signature?.activeParameter, 1);
  assert.equal(at(view('  > button [on.press=@choose(1, ¦)]: Pick <')).signature?.activeParameter, 1);
  assert.equal(at(script('  derive next = name.replaceAll("a,b", ¦)')).signature?.activeParameter, 1);
  assert.equal(at(script('  derive n = tiles.reduce((sum,t) => sum + t.points, ¦)')).signature?.activeParameter, 1);
  assert.equal(at(script('  derive n = total(1, 2)¦')).signature, null);
  assert.equal(at(script('  %% @example total(1, ¦')).signature, null);
});

test('completes unclosed calls, records, lambdas and chains without leaking an inner name', () => {
  for (const line of [
    '  derive live = tiles.filter(t => t.¦)',
    '  derive live = tiles.filter(t => !t.cleared).map(t => t.¦)',
    '  derive score = tiles.reduce((sum, t) => sum + t.¦, 0)',
    '  action play(t: Tile) {\n    let count = 1\n    t.¦\n  }',
    '  action play(t: Tile) {\n    let copy = t\n    copy.¦\n  }',
    '  derive tile = tiles.get(0)?.¦',
  ]) {
    const page = at(script(line));
    assert.deepEqual(page.labels, ['id', 'points', 'cleared'], line);
    assert.match((page.items[1].documentation as MarkupContent).value, /Value printed/);
  }
  assert.ok(!at(script('  derive live = tiles.filter(t => true)\n  ¦')).labels.includes('t'));
  assert.ok(!at(script('  derive live = tiles.get(0).¦')).labels.includes('points'));
  const value = at(script('  derive live = tiles.map(t => t.poi¦nts)'));
  assert.match(value.hover!, /Value printed/);
  assert.equal(value.target?.range.start.line, 3);
});

test('list and string methods match the receiver and keep existing arguments', () => {
  const methods = at(script('  derive rest = tiles.skip(1).¦'));
  assert.ok(methods.labels.includes('skip') && methods.labels.includes('reduce'));
  assert.ok(!methods.labels.includes('join'));
  assert.match(methods.items.find((i) => i.label === 'map')!.insertText!, /=>/);
  assert.equal(at(script('  derive a = tiles.ta¦ke(2)')).items.find((i) => i.label === 'take')!.insertText, 'take');
  assert.ok(at(script('  derive a = name.split(",").¦')).labels.includes('join'));
  assert.match(at(script('  derive n = tiles.fi¦lter(t => true)')).hover!, /matching items/);
  assert.deepEqual(at(script('  % name.¦')).labels, []);
  assert.deepEqual(at(script('  %{ secret\n   name.¦\n  }%')).labels, []);
  assert.deepEqual(at(script('  let link = "https://example.net/name.¦"')).labels, []);
});

test('offers the same %% documentation scaffold in .jot and .jots and preserves BOM / CRLF', () => {
  const screen = at(script('  %%¦\n  action score(value: Int) {}'));
  assert.equal(screen.items[0].label, 'Document action score');
  assert.match((screen.items[0].textEdit as TextEdit).newText, /@param value/);
  const fn = at('\uFEFFexport fn do¦uble(value: Int) -> Int { value * 2 }\r\n', 'scores.jots');
  const actions = fn.action();
  assert.equal(actions.length, 1);
  const output = fn.apply(actions[0].edit!.changes![fn.uri]);
  assert.equal(output, '\uFEFF%%\r\n%% @param value\r\n%% @returns\r\n' + fn.source.slice(1));
  assert.deepEqual(at(output.replace('double', 'dou¦ble'), 'scores.jots').action(), []);
  assert.deepEqual(diagnosticsForSource(output, join(root, 'scores.jots')), []);
  assert.deepEqual(at('%% @¦\nexport fn double(n: Int) -> Int { n * 2 }', 'scores.jots').labels, [
    '@param n',
    '@returns',
    '@example',
    '@deprecated',
  ]);
  assert.deepEqual(at(script('  %% Ordinary text¦')).labels, []);
});

test('uses unsaved import docs and does not turn comment examples into Markdown actions', () => {
  const lib =
    '\uFEFF%% Score a move. [run](command:danger)\r\n%% @param n First count.\r\n%% @example ```\r\nexport fn bonus(n: Int) -> Int { n * 2 }';
  const fn = at(
    '>> script:\n  import { bonus } from "./score.jots"\n  derive points = bon¦us(3)\n<< script\n>> document:\n<< document',
    'view.jot',
    (file) => (file === join(root, 'score.jots') ? lib : undefined),
  );
  assert.match(fn.hover!, /Score a move/);
  assert.doesNotMatch(fn.hover!, /\]\(command:/);
  assert.match(fn.hover!, /````jot/);
  assert.equal(fn.target?.file, join(root, 'score.jots'));
  assert.equal(fn.target?.range.start.line, 3);
});

test('teaches a Jot event and binding without needing to remember a sigil first', () => {
  const events = at(view('  > button [on.¦]: Pick <'));
  assert.equal(events.items.find((i) => i.label === 'press')?.insertText, 'press=@');
  const handler = at(view('  > button [on.press = ¦]: Pick <')).items.find((i) => i.label === 'choose')!;
  assert.equal((handler.textEdit as TextEdit).newText, '@choose(${1:id}, ${2:points})$0');
  const existing = at(view('  > button [on.press=cho¦ose(1, 2)]: Pick <'));
  const edit = existing.items.find((i) => i.label === 'choose')?.textEdit as TextEdit;
  assert.match(existing.apply([edit]), /on.press=@choose\(1, 2\)/);
  const bind = at(view('  !> field [bind=¦]'));
  assert.deepEqual(bind.labels, ['tiles', 'name']);
  assert.equal((bind.items[1].textEdit as TextEdit).newText, '&name');
  assert.deepEqual(at(view('  > button [aria.label="ask @¦"]: Pick <')).labels, []);
  assert.deepEqual(at(view('  > button [aria.label="&na¦"]: Pick <')).labels, []);
  assert.deepEqual(at(view('  > text: \\@¦ <')).labels, []);
  assert.equal(at('>> scr¦').items.find((i) => i.label === 'script')?.insertText, 'script:\n  $0\n<< script');
});

test('navigates documented record fields in a loop and respects component restrictions', () => {
  const value = at(view('  ~> for (&tiles as $tile):\n    > text: $tile.po¦ints <\n  <~'));
  assert.match(value.hover!, /Value printed/);
  assert.equal(value.target?.range.start.line, 3);
  const component = at('>> props:\n  id: Int\n<<\n>> script:\n  event pick(id: Int)\n  ¦\n<<\n>> document:\n<<');
  assert.ok(!component.labels.includes('type') && !component.labels.includes('async'));
  assert.ok(component.labels.includes('action') && component.labels.includes('import'));
  assert.ok(at(script('  ¦')).labels.includes('type'));
});

test('places documentation above a store lifetime and before module declarations', () => {
  const page = at('@session\nexport store sc¦ore { state points = 0 }', 'library.jots');
  const edit = page.action()[0].edit!.changes![page.uri];
  assert.equal(page.apply(edit), '%%\n' + page.source);
  const item = at('%%¦\n' + page.source, 'library.jots').items[0];
  assert.equal(item.label, 'Document store score');
});

test('documents component inputs, component events and their caller with matching names', () => {
  const child =
    '>> props:\n  title: String\n<<\n>> script:\n  %% Pick a tile.\n  %% @param id Stable identifier.\n  event pick(id: Int)\n<<\n>> document:\n  > button [on.press=@pick(1)]: &title <\n<<';
  const item = at('%%¦\n' + child, 'Tile.jot').items[0];
  assert.match((item.textEdit as TextEdit).newText, /@prop title/);
  const parent =
    '>> script:\n  import Tile from "./Tile.jot"\n  action choose(id: Int) {}\n<<\n>> document:\n  > Tile [title="Go" on.pick=@¦]: <\n<<';
  const event = at(parent, 'main.jot', (file) => (file === join(root, 'Tile.jot') ? child : undefined));
  assert.equal((event.items[0].textEdit as TextEdit).newText, 'choose(${1:\\$event.id})$0');
});

test('honors real comment boundaries and retains the control, closing and style hints in Zed', () => {
  assert.equal((at(view('  %{¦')).items[0].textEdit as TextEdit).newText, '%{ $0 }%');
  assert.deepEqual(at(view('  %{¦}%')).labels, []);
  assert.deepEqual(at(view('  %{\n  %% @¦\n  }%')).labels, []);
  assert.deepEqual(at(view('  %{\n  ~> if¦\n  }%')).labels, []);
  assert.equal(at(view('  %{\n  ~> i¦f (true):\n  }%')).hover, undefined);
  assert.ok(at(view('  ~> ¦')).labels.includes('boundary'));
  assert.ok(at(view('  <¦')).labels.includes('<~'));
  assert.match(at(view('  ~> load¦ing:\n  <~')).hover!, /~> loading/);
  for (const suffix of ['jotstyle', 'joss']) {
    const sheet = join(root, 'theme.' + suffix);
    const source = '.title [color=muted]\n.title [color=muted]\n';
    assert.equal(diagnosticsForSource(source, sheet)[0]?.code, 'duplicate-style');
    assert.equal(screenFor(TextDocument.create(pathToFileURL(sheet).href, 'jotstyle', 1, source)), undefined);
  }
});

test('checks unsaved JotData, distinguishing ordinary data from project settings', () => {
  const manifest = join(root, 'new', 'jotkit.jd');
  const data = join(root, 'settings.jd');
  const valid = '>> jotkit\n  edition: "0.6"\n  profile: local';
  const numeric = valid.replace('"0.6"', '0.6');
  assert.deepEqual(diagnosticsForSource(valid, manifest), []);
  assert.equal(diagnosticsForSource(numeric, manifest)[0]?.code, 'invalid-config');
  assert.deepEqual(diagnosticsForSource(numeric, data), []);
  assert.equal(diagnosticsForSource(valid, join(root, 'jotkit.jd'))[0]?.code, 'invalid-config');
  assert.equal(diagnosticsForSource('>> sample\n  code: 007', data)[0]?.code, 'jd-leading-zero');
  assert.equal(screenFor(TextDocument.create(pathToFileURL(data).href, 'jotdata', 1, valid)), undefined);
});

test('0.6 control scaffolds use matching modern delimiters', () => {
  for (const prefix of ['~', '~> ', '~> f']) {
    const item = at(view('  ' + prefix + '¦')).items.find((i) => i.label === 'for')!;
    const edit = item.textEdit as TextEdit;
    assert.equal(edit.range.start.character, 2);
    assert.match(edit.newText, /^~> for .*<~$/s);
  }
});
