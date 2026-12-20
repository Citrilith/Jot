/**
 * VS Code extension entry point.
 *
 * Spawns the JOTLANG language server as a child process and establishes an LSP
 * connection over IPC. The server owns analysis, the client editor commands.
 */

import * as path from 'path';
import { commands, Disposable, ExtensionContext, languages, window, workspace } from 'vscode';
import { readFileSync } from 'node:fs';
import { LanguageClient, LanguageClientOptions, ServerOptions, TransportKind } from 'vscode-languageclient/node';

let client: LanguageClient | undefined;

export async function activate(context: ExtensionContext): Promise<void> {
  // Path to the bundled LSP server. esbuild produces this from jotlang-lsp's
  // server.js entry point, with all its dependencies inlined.
  const serverModule = context.asAbsolutePath(path.join('out', 'server.js'));

  const serverOptions: ServerOptions = {
    run: { module: serverModule, transport: TransportKind.ipc },
    debug: {
      module: serverModule,
      transport: TransportKind.ipc,
      options: { execArgv: ['--nolazy', '--inspect=6009'] },
    },
  };

  const files = workspace.createFileSystemWatcher(
    '**/{*.jot,*.jots,*.joss,*.jotstyle,*.data.json,*.jd,jotkit.json,jot.config.json}',
  );
  context.subscriptions.push(files);
  const clientOptions: LanguageClientOptions = {
    // The server resolves each .jot edition from project settings.
    // The separate jotlang-v04 language mode remains available.
    initializationOptions: { jotEditorCommands: true },
    documentSelector: [
      { scheme: 'file', language: 'jotlang' },
      { scheme: 'file', language: 'jotscript' },
      { scheme: 'file', language: 'joss' },
      { scheme: 'file', language: 'jotdata' },
      { scheme: 'file', language: 'jotlang-v04' },
    ],
    synchronize: {
      fileEvents: files,
    },
  };

  client = new LanguageClient('jotlangLanguageServer', 'JOTLANG Language Server', serverOptions, clientOptions);

  const server = client;
  await server.start();

  context.subscriptions.push(
    commands.registerCommand('jotlang.showApiDocs', async () => {
      const source = window.activeTextEditor?.document;
      if (!source) return;
      const content = await server.sendRequest<string | null>('jot/apiReference', { uri: source.uri.toString() });
      if (!content) {
        void window.showInformationMessage('Open a Jot 0.6 screen or a local JotScript module to view its API.');
        return;
      }
      if (source !== window.activeTextEditor?.document) return;
      const reference = await workspace.openTextDocument({ language: 'markdown', content });
      if (source === window.activeTextEditor?.document) await window.showTextDocument(reference, { preview: true });
    }),
  );

  // New projects share % and %{ … }% in markup and scripts. When a 0.5
  // document is active its original block closer must still be inserted.
  let legacy: Disposable | undefined;
  let request = 0;
  async function configureComments() {
    const active = window.activeTextEditor?.document;
    const current = ++request;
    const edition =
      active?.languageId === 'jotlang' && active.uri.scheme === 'file'
        ? await server.sendRequest<string | null>('jot/edition', { uri: active.uri.toString() })
        : null;
    if (current !== request) return;
    if (edition === '0.5') {
      if (legacy) return;
      const config = JSON.parse(readFileSync(context.asAbsolutePath('legacy-configuration.json'), 'utf8'));
      legacy = languages.setLanguageConfiguration('jotlang', {
        comments: config.comments,
        autoClosingPairs: config.autoClosingPairs,
      });
    } else {
      legacy?.dispose();
      legacy = undefined;
    }
  }
  function settingsChanged(uri: { fsPath: string }) {
    if (['jotkit.jd', 'jotkit.json', 'jot.config.json'].includes(path.basename(uri.fsPath))) void configureComments();
  }
  context.subscriptions.push(
    files.onDidCreate(settingsChanged),
    files.onDidChange(settingsChanged),
    files.onDidDelete(settingsChanged),
    window.onDidChangeActiveTextEditor(configureComments),
    new Disposable(() => {
      request++;
      legacy?.dispose();
    }),
  );
  await configureComments();
}

export function deactivate(): Thenable<void> | undefined {
  if (!client) return undefined;
  return client.stop();
}
