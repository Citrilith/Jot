import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { type MarkupContent, type TextEdit, Range } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { resolveProject } from 'jotlang/project';
import { codeActions } from '../v06/actions';
import { Features } from '../v06/features';
import { diagnosticsForSource, formatScreen } from '../v06/project';

const root = mkdtempSync(join(tmpdir(), 'jot-editor-'));
const base = join(root, 'index.jot');
const local = join(root, 'app', 'screen.jot');
mkdirSync(join(root, 'app'));
writeFileSync(join(root, 'jotkit.json'), JSON.stringify({ edition: '0.6', profile: 'template', strict: true }));
writeFileSync(join(root, 'app', 'jot.config.json'), JSON.stringify({ profile: 'local' }));
after(() => rmSync(root, { recursive: true, force: true }));

function screen(source: string, path = local) { return { source, path, project: resolveProject(path) }; }
function at(marked: string, path = local) {
  const i = marked.indexOf('|');
  assert.ok(i >= 0);
  const source = marked.slice(0, i) + marked.slice(i + 1);
  const uri = pathToFileURL(path).href;
  const doc = TextDocument.create(uri, 'jotlang', 1, source);
  const pos = doc.positionAt(i);
  const context = screen(source, path);
  const features = new Features(context);
  const items = features.completion(pos);
  return {
    features, source, items, labels: items.map(i => i.label), hover: (features.hover(pos)?.contents as MarkupContent)?.value,
    definition: features.definition(pos),
    fix: () => codeActions(context, { textDocument: { uri }, range: Range.create(pos, pos), context: { diagnostics: [] } }),
    apply: (edits: TextEdit[]) => TextDocument.applyEdits(doc, edits),
    uri,
  };
}

it('reads shared definitions, including BOM columns, and leaves shared interface files alone', () => {
  const module = join(root, 'app', 'labels.jots');
  const lib = '\uFEFFexport fn caption(n: Int) -> String { toString(n) }';
  writeFileSync(module, lib);
  const input = '>> script:\nimport { caption } from "./labels.jots"\n<<\n>> document:\n> text: {caption(2)} <\n<<';
  const features = new Features(screen(input));
  const def = features.definitionTarget({ line: 4, character: 10 });
  assert.equal(def?.file, module);
  assert.equal(def?.range.start.character, 11);
  assert.ok(!features.symbols().some(s => s.name === 'caption'));
  assert.deepEqual(diagnosticsForSource(lib, module), []);
  assert.ok(diagnosticsForSource(lib.replace('toString(n)', 'false'), module).some(d => d.code === 'script-type'));
  assert.deepEqual(diagnosticsForSource('interface Props { name: String }', join(root, 'types.jots')), []);
  const view = at('export let score = 2\n|', module);
  assert.ok(view.labels.includes('score') && view.labels.includes('export') && !view.labels.includes('action'));
});

it('offers only the inputs and outputs of a local component in its attribute list', () => {
  const child = join(root, 'app', 'Step.jot');
  const button = '>> props:\n  title: String\n<<\n>> script:\n  event change(amount: Int)\n<<\n' +
    '>> document:\n  > button [on.press=@change(1)]: &title <\n<<';
  const wrapper = (body: string) => '>> script:\n  import Step from "./Step.jot"\n  action add(n: Int) {}\n<<\n>> document:\n' + body + '\n<<';
  writeFileSync(child, button);
  assert.ok(at(wrapper('> St|')).labels.includes('Step'));
  assert.deepEqual(at(wrapper('> Step [|')).labels.sort(), ['key', 'on.change', 'title']);
  assert.deepEqual(at(wrapper('> Step [on.|')).labels, ['change']);
  assert.deepEqual(at(wrapper('> Step [on.change=@|')).labels, ['add']);
  assert.deepEqual(at(wrapper('> Step [on.change=@add($event.|')).labels, ['amount']);
  assert.match(at(wrapper('> St|ep [title="Run"]: <')).hover!, /Step\(title: String, event change\(amount: Int\)\)/);
  assert.match(at(wrapper('> Step [on.change=@add($event.amo|unt)]: <')).hover!, /amount: Int/);
  const row = '> Step [title="Add" on.change=@add($event.amount)]: <';
  const target = new Features(screen(wrapper(row)));
  const find = (label: string) => target.definitionTarget({ line: 5, character: row.indexOf(label) + 1 });
  assert.equal(find('Step')?.file, child);
  assert.deepEqual(find('title')?.range.start, { line: 1, character: 2 });
  assert.deepEqual(find('on.change')?.range.start, { line: 4, character: 8 });
  assert.deepEqual(find('amount')?.range.start, { line: 4, character: 15 });
  assert.deepEqual(at(button.replace('&title', '&|'), child).labels, ['title']);
  assert.ok(at(button.replace('@change', '@|'), child).labels.includes('change'));
  assert.equal(at(button.replace('&title', '&tit|le'), child).definition?.start.line, 1);
  assert.equal(at(button.replace('@change', '@chan|ge'), child).definition?.start.line, 4);
  assert.deepEqual(at('>> props:\n  message: String\n<<\n>> document:\n> text: &| <\n<<', child).labels, ['message']);
});

it('resolves a shared props field at its exported record in an unsaved module', () => {
  const module = join(root, 'app', 'card.jots');
  const child = join(root, 'app', 'Card.jot');
  const content = '>> props [from="./card.jots" type="Data"]\n>> document:\n> text: &label <\n<<';
  const features = new Features(screen(content, child), file => file === module ? '\uFEFFexport type Data = { label: String }' : undefined);
  const target = features.definitionTarget({ line: 2, character: 10 });
  assert.equal(target?.file, module);
  assert.deepEqual(target?.range.start, { line: 0, character: 22 });
});

it('offers read-only store fields and links qualified action calls to their owning module', () => {
  const module = join(root, 'app', 'score.jots');
  const lib = '@screen\nexport store score {\n  state points = 0\n  derive doubled = points * 2\n  action add(n: Int) { points += n }\n}';
  writeFileSync(module, lib);
  const app = (row: string) => '>> script:\nimport { score } from "./score.jots"\n<<\n>> document:\n' + row + '\n<<';
  const view = at(app('> text: &score.| <'));
  assert.deepEqual(view.labels.sort(), ['doubled', 'points']);
  assert.deepEqual(at(app('!> field [bind=&|]')).labels, []);
  const commands = at(app('> button [on.press=@score.|]: Add <'));
  assert.deepEqual(commands.labels, ['score.add']);
  assert.equal((commands.items[0].textEdit as TextEdit).newText, 'score.add(${1:n})$0');
  assert.match(at(app('> text: &score.doub|led <')).hover!, /derive doubled: Int/);
  const call = at(app('> button [on.press=@score.ad|d(2)]: Add <'));
  assert.match(call.hover!, /action add\(n: Int\)/);
  const definition = call.features.definitionTarget({ line: 4, character: 24 });
  assert.equal(definition?.file, module);
  assert.equal(definition?.range.start.line, 4);
  assert.equal(new Features(screen(lib, module)).symbols()[0].children?.length, 3);
});

const script = [
  '>> script:',
  '  type User = { id: Int, name: String }',
  '  state name = "Ada"',
  '  state users: User[] = []',
  '  derive total = users.length',
  '  fn check(s: String) -> Validation { if s.length == 0 { return Err("Empty") } }',
  '  action rename(next: String) { name = next }',
  '<< script',
].join('\n');
const view = (body: string) => '>> document:\n' + body + '\n<<';
const app = (body: string) => script + '\n' + view(body);
const tmpl = (body: string) => '>> props:\n  user: { id: Int, name: String }\n<<\n>> actions:\n  open(id: Int)\n<<\n' + view(body);

describe('0.6 profile and compiler agreement', () => {
  it('checks unsaved markup and script buffers with exact positions', () => {
    assert.deepEqual(diagnosticsForSource(app('  > button [on.press=@rename("Sam")]: &name <'), local), []);
    const bad = diagnosticsForSource(app('  > button [on.press=@rename(2)]: &name <'), local);
    assert.ok(bad.some(d => d.code === 'type-mismatch' && d.range.start.line === 9));
    const mismatch = diagnosticsForSource(app('  > text: &name <'), base);
    assert.ok(mismatch.some(d => d.code === 'unsupported-script'));
    const unknown = diagnosticsForSource(tmpl('  > text: &user.unknown <'), base);
    assert.ok(unknown.some(d => d.code === 'unknown-member'));
    const badScript = diagnosticsForSource(app('').replace('users.length', 'oops'), local);
    assert.equal(badScript[0].range.start.line, 4);
  });

  it('shows the profile and source of an inherited override on the document', () => {
    assert.match(at(app('').replace('document', 'doc|ument')).hover!, /0\.6 · local · strict[\s\S]+jot\.config\.json/);
    assert.match(at(view('').replace('document', 'doc|ument'), base).hover!, /template[\s\S]+jotkit\.json/);
  });

  it('reports invalid project settings instead of quietly choosing an edition', () => {
    const dir = join(root, 'broken');
    mkdirSync(dir);
    writeFileSync(join(dir, 'jotkit.json'), '{"edition":"2"}');
    const errors = diagnosticsForSource(view(''), join(dir, 'index.jot'));
    assert.equal(errors[0].code, 'invalid-config');
    assert.match(errors[0].message, /jotkit\.json/);
  });

  it('checks shared declarations without running their contents', () => {
    const shared = join(root, 'shared.jots');
    writeFileSync(shared, 'export type Props = { order: { id: Int, label: String } }\nexport declare action buy(id: Int)');
    const prefix = '>> props [from="./shared.jots" type="Props"]\n>> actions [from="./shared.jots"]\n';
    const page = at(prefix + view('> button [on.press=@buy(&order.id)]: &order.|label <'), base);
    assert.deepEqual(page.labels, ['id', 'label']);
    assert.deepEqual(diagnosticsForSource(page.source, base), []);
    assert.ok(at(prefix + view('> button [on.press=@|]: Add <'), base).labels.includes('buy'));
    writeFileSync(shared, 'runSomething()');
    const problem = diagnosticsForSource(page.source, base).find(d => d.message.includes('shared.jots'))!;
    assert.equal(problem.range.start.line, 0);
    assert.match(problem.message, /shared\.jots/);
  });
});

describe('0.6 editing', () => {
  it('completes typed state, read-only values, list members, loop fields and metrics', () => {
    const fields = at(app('> text: &| <'));
    assert.deepEqual(fields.labels, ['name', 'users', 'total']);
    assert.equal(fields.items.find(i => i.label === 'total')?.detail, 'derive total: Int');
    assert.deepEqual(at(app('!> field [bind = &|]')).labels, ['name', 'users']);
    assert.deepEqual(at(app('> text: &users.| <')).labels, ['length']);
    assert.deepEqual(at(app('> text: &name.| <')).labels, ['length', 'byteLength', 'codePoints', 'utf16Length']);
    const loop = (v: string) => app('~ for (&users as $user, $i):\n  > text: ' + v + ' <\n~<');
    assert.deepEqual(at(loop('$user.|')).labels, ['id', 'name']);
    assert.match(at(loop('$user.na|me')).hover!, /name: String/);
    assert.deepEqual(at(loop('$|')).labels, ['user', 'i']);
    assert.deepEqual(at(tmpl('> text: &user.| <'), base).labels, ['id', 'name']);
  });

  it('distinguishes pure functions, validators and callable handlers', () => {
    const actions = at(app('> button [on.press = @|]: Save <'));
    assert.ok(actions.labels.includes('rename'));
    assert.ok(actions.labels.includes('nav.back'));
    assert.ok(!actions.labels.includes('back'));
    assert.ok(!actions.labels.includes('form.submit'));
    assert.ok(!actions.labels.includes('check'));
    assert.deepEqual(at(app('!> field [validate=|]')).labels, ['check']);
    const declared = at(tmpl('> button [on.press=@op|en(&user.id)]: Buy <'), base);
    assert.match(declared.hover!, /open\(id: Int\)/);
    assert.equal(declared.definition?.start.line, 4);
    assert.equal(declared.definition?.start.character, 2);
  });

  it('replaces the entire typed namespace and preserves existing call arguments', () => {
    const form = at(app('> form:\r\n  > button [on.press = @form.s|]: Send <\r\n<'));
    assert.deepEqual(form.labels, ['form.submit', 'form.reset', 'form.cancel']);
    const change = form.items.find(i => i.label === 'form.submit')!.textEdit as TextEdit;
    assert.match(form.apply([change]), /@form\.submit\]/);
    const complete = at(app('> button [on.press=@ren|ame("a")]: Send <'));
    const edit = complete.items.find(i => i.label === 'rename')!.textEdit as TextEdit;
    assert.equal(complete.apply([edit]), complete.source);
  });

  it('knows the edition vocabulary, including padded values and inline button.link', () => {
    assert.ok(at(app('!> field [|]')).labels.includes('persist'));
    assert.ok(at(app('!> image [|]')).labels.includes('decorative'));
    assert.ok(!at(app('!> image [|]')).labels.includes('url'));
    assert.deepEqual(at(app('!> field [validateOn \t = |]')).labels, ['adaptive', 'input', 'blur', 'submit']);
    assert.deepEqual(at(app('> text: /> button.|: Buy </ <')).labels, ['link']);
    assert.ok(at(app('> form [on.|]:\n<')).labels.includes('cancel'));
    assert.ok(at('>> |', base).labels.includes('props'));
    assert.ok(!at('>> |', base).labels.includes('script'));
    assert.ok(at('>> |').labels.includes('script'));
    assert.match(at(app('!> field [per|sist]')).hover!, /named field/);
  });

  it('navigates actions and values and exposes inferred script types', () => {
    const body = at(app('> button [on.press=@rena|me("Ben")]: &name <'));
    assert.match(body.hover!, /action rename\(next: String\)/);
    assert.deepEqual(body.definition, Range.create(6, 9, 6, 15));
    assert.deepEqual(at(app('> text: &na|me <')).definition, Range.create(2, 8, 2, 12));
    assert.equal(body.features.symbols().length, 6);
    const active = at(app('').replace('users.length', 'users.|length'));
    assert.ok(active.labels.includes('map'));
    assert.ok(active.labels.includes('reduce'));
    assert.ok(!active.labels.includes('join'));
    assert.ok(at(app('').replace('state name', 'st|ate name')).labels.includes('action'));
  });

  it('formats CRLF and UTF-16 exactly and applies a valid structural quick fix', () => {
    const source = '\ufeff>> meta [title = "🌿"]\r\n>> document:\r\n> text [id = "home"]: Hi <\r\n<<';
    const doc = TextDocument.create('file:///view.jot', 'jotlang', 2, source);
    const output = TextDocument.applyEdits(doc, formatScreen(screen(source), false, 4));
    assert.equal(output, source.replace('title = ', 'title=').replace('> text [id = ', '\t> text [id='));
    const page = at(view('  > card: > hea|ding.2: Score < <'));
    const [action] = page.fix();
    assert.equal(action.kind, 'quickfix');
    const next = page.apply(action.edit!.changes![page.uri]);
    assert.equal(next, view('  > card:\n    > heading.2: Score <\n  <'));
    assert.deepEqual(diagnosticsForSource(next, local), []);
    assert.deepEqual(at(view('> text: 12 >| 8 <')).fix(), []);
  });

  it('offers legacy remote conversions only as explicit 0.5 refactors', () => {
    const dir = join(root, 'legacy');
    mkdirSync(dir);
    writeFileSync(join(dir, 'jotkit.json'), '{"edition":"0.5"}');
    const page = view('> button [on.press=@ba|ck]: Back <');
    const old = at(page, join(dir, 'page.jot'));
    const [action] = old.fix();
    assert.match(action.title, /legacy remote host/);
    assert.equal(action.kind, 'refactor.rewrite');
    assert.match(old.apply(action.edit!.changes![old.uri]), /@nav.back/);
    assert.deepEqual(at(page, base).fix(), []);
  });
});
