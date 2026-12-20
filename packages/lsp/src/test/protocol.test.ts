import { strict as assert } from 'node:assert';
import { fork } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import type {
  CodeAction, CompletionItem, DocumentDiagnosticReport, DocumentSymbol, Hover,
  InitializeResult, Location, MarkupContent, SignatureHelp, TextEdit,
} from 'vscode-languageserver/node';

test('the bundled server checks an unsaved local screen, formats and resolves actions over IPC',
  { timeout: 12000 }, async t => {
    const dir = mkdtempSync(join(tmpdir(), 'jot-lsp-ipc-'));
    const file = join(dir, 'main.jot');
    const manifest = join(dir, 'jotkit.json');
    writeFileSync(file, 'not this buffer');
    writeFileSync(manifest, '{"edition":"0.6","profile":"local"}');
    const server = fork(process.env.JOT_TEST_LSP || join(__dirname, '..', 'server.js'), ['--node-ipc'], {
      cwd: dir, silent: true, execArgv: [],
    });
    t.after(() => {
      if (server.exitCode === null) server.kill();
      rmSync(dir, { recursive: true, force: true });
    });
    let id = 0;
    type Reply = { id: number; result?: unknown; error?: { message: string } };
    const replies = new Map<number, (reply: Reply) => void>();
    server.on('message', (reply: Reply) => replies.get(reply.id)?.(reply));
    function call<T>(method: string, params?: unknown) {
      const n = ++id;
      return new Promise<T>((resolve, reject) => {
        replies.set(n, reply => {
          replies.delete(n);
          if (reply.error) reject(new Error(method + ' ' + reply.error.message));
          else resolve(reply.result as T);
        });
        server.send({ jsonrpc: '2.0', id: n, method, params });
      });
    }
    function notify(method: string, params: unknown) {
      server.send({ jsonrpc: '2.0', method, params });
    }

    const init = await call<InitializeResult>('initialize', {
      processId: process.pid, rootUri: pathToFileURL(dir).href, capabilities: {},
    });
    assert.equal(init.capabilities.documentFormattingProvider, true);
    assert.ok(init.capabilities.codeActionProvider);
    assert.deepEqual(init.capabilities.signatureHelpProvider?.triggerCharacters, ['(', ',']);
    assert.ok(init.capabilities.completionProvider?.triggerCharacters?.includes('%'));
    notify('initialized', {});
    const textDocument = { uri: pathToFileURL(file).href };
    const text = [
      '>> script:', '  state count = 0', '  action add() { count += 1 }', '<<',
      '>> document:', '> button [on.press = @add]: &count <', '<<',
    ].join('\n');
    notify('textDocument/didOpen', { textDocument: { ...textDocument, version: 1, languageId: 'jotlang', text } });
    const diagnostics = () => call<DocumentDiagnosticReport>('textDocument/diagnostic', { textDocument });
    assert.deepEqual(await diagnostics(), { kind: 'full', items: [] });

    assert.equal(await call('jot/edition', textDocument), '0.6');
    assert.equal(await call('jot/apiReference', {uri:pathToFileURL(manifest).href}), null);
    const ref = await call<string>('jot/apiReference', textDocument);
    assert.match(ref,/action add\(\)/);
    assert.doesNotMatch(ref,/not this buffer|count \+=/);
    const position = { line: 5, character: 23 };
    const items = await call<CompletionItem[]>('textDocument/completion', { textDocument, position });
    assert.ok(items.some(i => i.label === 'add'));
    const hover = await call<Hover>('textDocument/hover', { textDocument, position });
    assert.match((hover.contents as MarkupContent).value, /action add/);
    const definition = await call<Location>('textDocument/definition', { textDocument, position });
    assert.equal(definition.uri, textDocument.uri);
    assert.equal(definition.range.start.line, 2);
    const names = await call<DocumentSymbol[]>('textDocument/documentSymbol', { textDocument });
    assert.deepEqual(names.map(n => n.name), ['count', 'add']);
    const edits = await call<TextEdit[]>('textDocument/formatting', {
      textDocument, options: { insertSpaces: true, tabSize: 2 },
    });
    assert.ok(edits.some(e => e.newText === '='));

    const nested = '>> document:\n  > card: > heading.2: Score < <\n<<';
    notify('textDocument/didChange', {
      textDocument: { ...textDocument, version: 2 }, contentChanges: [{ text: nested }],
    });
    const invalid = await diagnostics();
    assert.equal(invalid.kind, 'full');
    const problem = invalid.items.find(d => d.code === 'structural-in-text')!;
    assert.ok(problem);
    const fixes = await call<CodeAction[]>('textDocument/codeAction', {
      textDocument, range: problem.range, context: { diagnostics: [problem] },
    });
    assert.equal(fixes[0].kind, 'quickfix');
    assert.match(fixes[0].edit!.changes![textDocument.uri][0].newText, /card:\n    > heading/);

    const modulePath = join(dir, 'common.jots');
    writeFileSync(modulePath, 'export let saved = 3');
    const library = { uri: pathToFileURL(modulePath).href };
    const live = 'let hidden = 0\n%% Double the score.\n%% @param n Collected points.\nexport fn twice(n: Int) -> Int { n * 2 }';
    notify('textDocument/didOpen', { textDocument: { ...library, version: 1, languageId: 'jotscript', text: live } });
    const linked = '>> script:\n  import { twice } from "./common.jots"\n  derive value = twice(2)\n<<\n>> document:\n> text: &value <\n<<';
    notify('textDocument/didChange', {
      textDocument: { ...textDocument, version: 3 }, contentChanges: [{ text: linked }],
    });
    assert.deepEqual(await diagnostics(), { kind: 'full', items: [] });
    const place = { line: 2, character: 19 };
    const imported = await call<Location>('textDocument/definition', { textDocument, position: place });
    assert.equal(imported.uri, library.uri);
    assert.deepEqual(imported.range.start, { line: 3, character: 10 });
    const hint = await call<SignatureHelp>('textDocument/signatureHelp', {
      textDocument, position:{line:2,character:linked.split('\n')[2].indexOf('2')},
    });
    assert.equal(hint.signatures[0].parameters?.[0].documentation,'Collected points.');
    assert.match(await call<string>('jot/apiReference', library), /Double the score/);
    assert.match(await call<string>('jot/apiReference', textDocument), /Collected points/);
    const completions = await call<CompletionItem[]>('textDocument/completion', { textDocument, position: place });
    assert.ok(completions.some(c => c.label === 'twice' && c.detail?.includes('-> Int')));
    assert.ok(!completions.some(c => c.label === 'hidden'));
    const symbols = await call<DocumentSymbol[]>('textDocument/documentSymbol', { textDocument: library });
    assert.deepEqual(symbols.map(s => s.name), ['hidden', 'twice']);
    assert.deepEqual(await call('textDocument/formatting', {
      textDocument: library, options: { insertSpaces: true, tabSize: 2 },
    }), []);
    notify('textDocument/didChange', {
      textDocument: { ...library, version: 2 }, contentChanges: [{ text: live.replace('n * 2', 'false') }],
    });
    const broken = await diagnostics();
    assert.equal(broken.kind, 'full');
    assert.ok(broken.items.some(d => d.code === 'script-type' && d.message.includes('common.jots')));
    notify('textDocument/didClose', { textDocument: library });
    const onDisk = await diagnostics();
    assert.equal(onDisk.kind, 'full');
    assert.ok(onDisk.items.some(d => d.code === 'missing-export'));
    assert.equal(readFileSync(modulePath, 'utf8'), 'export let saved = 3');

    const child = { uri: pathToFileURL(join(dir, 'Step.jot')).href };
    const view = '>> props:\n  title: String\n<<\n>> document:\n  > text: &title <\n<<';
    const parent = '>> script:\n  import Step from "./Step.jot"\n<<\n>> document:\n  > Step [title="A"]: <\n<<';
    notify('textDocument/didOpen', { textDocument: { ...child, version: 1, languageId: 'jotlang', text: view } });
    notify('textDocument/didChange', {
      textDocument: { ...textDocument, version: 4 }, contentChanges: [{ text: parent }],
    });
    assert.deepEqual(await diagnostics(), { kind: 'full', items: [] });
    const title = await call<Location>('textDocument/definition', { textDocument, position: { line: 4, character: 11 } });
    assert.equal(title.uri, child.uri);
    assert.deepEqual(title.range.start, { line: 1, character: 2 });
    const pushed = new Promise<void>(resolve => {
      function onMessage(msg: { method: string; params: { uri: string; diagnostics: {code: string}[] } }) {
        if (msg.method !== 'textDocument/publishDiagnostics' || msg.params.uri !== textDocument.uri) return;
        if (!msg.params.diagnostics.some(d => d.code === 'script-type')) return;
        server.off('message', onMessage);
        resolve();
      }
      server.on('message', onMessage);
    });
    notify('textDocument/didChange', {
      textDocument: { ...child, version: 2 }, contentChanges: [{ text: view.replace('String', 'Int') }],
    });
    await pushed;
    notify('textDocument/didClose', { textDocument: child });
    const missing = await diagnostics();
    assert.equal(missing.kind, 'full');
    assert.ok(missing.items.some(d => d.code === 'missing-component'));

    // A new, unsaved Joss file participates in the same graph as the screen.
    const sheet = { uri: pathToFileURL(join(dir, 'board.joss')).href };
    const styled = '>> style [from="./board.joss"]\n>> document:\n  > text [class="score"]: 9 <\n<<';
    notify('textDocument/didOpen', {
      textDocument: { ...sheet, version: 1, languageId: 'joss', text: '.score [color=accent]' },
    });
    notify('textDocument/didChange', {
      textDocument: { ...textDocument, version: 5 }, contentChanges: [{ text: styled }],
    });
    assert.deepEqual(await diagnostics(), { kind: 'full', items: [] });
    notify('textDocument/didChange', {
      textDocument: { ...sheet, version: 2 }, contentChanges: [{ text: '% total\n.score [color=accnt]' }],
    });
    const sheetErrors = await call<DocumentDiagnosticReport>('textDocument/diagnostic', { textDocument: sheet });
    assert.equal(sheetErrors.kind, 'full');
    assert.equal(sheetErrors.items[0]?.code, 'invalid-style-value');
    assert.equal(sheetErrors.items[0]?.range.start.line, 1);
    const styleErrors = await diagnostics();
    assert.equal(styleErrors.kind, 'full');
    assert.ok(styleErrors.items.some(d => d.code === 'invalid-style-value' && d.message.includes('board.joss')));
    notify('textDocument/didClose', { textDocument: sheet });
    const closed = await diagnostics();
    assert.equal(closed.kind, 'full');
    assert.ok(closed.items.some(d => d.code === 'missing-style'));

    const data = { uri: pathToFileURL(join(dir, 'score.jd')).href };
    notify('textDocument/didOpen', {
      textDocument: { ...data, version: 1, languageId: 'jotdata', text: '>> scores\n  count: 2\n  count: 3' },
    });
    const dataCheck = () => call<DocumentDiagnosticReport>('textDocument/diagnostic', { textDocument: data });
    const duplicate = await dataCheck();
    assert.equal(duplicate.kind, 'full');
    assert.equal(duplicate.items[0]?.code, 'jd-duplicate');
    assert.equal(duplicate.items[0]?.range.start.line, 2);
    notify('textDocument/didChange', {
      textDocument: { ...data, version: 2 }, contentChanges: [{ text: '>> scores\n  count: 2\n  first: &count' }],
    });
    assert.deepEqual(await dataCheck(), { kind: 'full', items: [] });
    assert.deepEqual(await call('textDocument/formatting', {
      textDocument: data, options: { insertSpaces: true, tabSize: 2 },
    }), []);
    assert.deepEqual(await call('textDocument/completion', { textDocument: data, position }), []);
    assert.equal(await call('textDocument/hover', { textDocument: data, position }), null);
    assert.equal(await call('jot/apiReference', data), null);
    assert.equal(await call('jot/edition', data), null);
    const totals = { uri: pathToFileURL(join(dir, 'totals.jd')).href };
    notify('textDocument/didOpen', {
      textDocument: {
        ...totals, version: 1, languageId: 'jotdata',
        text: '>> import [scores: "./score.jd"]\n>> totals\n  latest: &scores.count',
      },
    });
    const checkTotals = () => call<DocumentDiagnosticReport>('textDocument/diagnostic', { textDocument: totals });
    assert.deepEqual(await checkTotals(), { kind: 'full', items: [] });
    notify('textDocument/didChange', {
      textDocument: { ...data, version: 3 }, contentChanges: [{ text: '>> scores\n  count: 007' }],
    });
    const invalidImport = await checkTotals();
    assert.equal(invalidImport.kind, 'full');
    assert.equal(invalidImport.items[0]?.code, 'jd-leading-zero');
    assert.deepEqual(invalidImport.items[0]?.relatedInformation?.[0]?.location, {
      uri: data.uri,
      range: { start: { line: 1, character: 0 }, end: { line: 1, character: 1 } },
    });
    notify('textDocument/didClose', { textDocument: data });
    const missingFile = await checkTotals();
    assert.equal(missingFile.kind, 'full');
    assert.equal(missingFile.items[0]?.code, 'jd-missing-file');
    notify('textDocument/didClose', { textDocument: totals });

    writeFileSync(manifest, '{"edition":"0.5"}');
    notify('workspace/didChangeWatchedFiles', { changes: [{ uri: pathToFileURL(manifest).href, type: 2 }] });
    notify('textDocument/didChange', {
      textDocument: { ...textDocument, version: 6 }, contentChanges: [{ text }],
    });
    assert.equal(await call('jot/edition', textDocument), '0.5');
    assert.equal(await call('jot/apiReference', textDocument), null);
    const legacy = await diagnostics();
    assert.equal(legacy.kind, 'full');
    assert.ok(legacy.items.some(d => d.code === 'unsupported-directive'));
    assert.equal(readFileSync(file, 'utf8'), 'not this buffer');
    notify('textDocument/didClose', { textDocument });
    await call('shutdown');
    const ended = new Promise(resolve => server.once('exit', resolve));
    notify('exit', null);
    assert.equal(await ended, 0);
  });
