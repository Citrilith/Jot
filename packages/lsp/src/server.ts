#!/usr/bin/env node
/**
 * JOTL Language Server.
 *
 * Entry point for the LSP. Handles initialization, document lifecycle, and
 * dispatches requests to feature providers.
 *
 * Invoked via stdio by the VS Code extension or any other LSP client.
 */

import {
  createConnection,
  TextDocuments,
  ProposedFeatures,
  InitializeParams,
  TextDocumentSyncKind,
  InitializeResult,
  CompletionItem,
  Hover,
  Diagnostic,
  TextDocumentPositionParams,
  DocumentDiagnosticReportKind,
  DocumentDiagnosticParams,
  DocumentDiagnosticReport,
} from 'vscode-languageserver/node';

import { TextDocument } from 'vscode-languageserver-textdocument';
import { pathToFileURL } from 'node:url';
import { basename } from 'node:path';
import { apiMarkdown, apiPage } from 'jotlang/tooling';

import { tokenize } from './parser/tokenizer';
import { buildTokenIndex } from './parser/index';
import { computeDiagnostics } from './features/diagnostics';
import { computeCompletions } from './features/completions';
import { computeHover } from './features/hover';
import { completionsV05 } from './v05/completions';
import { currentScreen, diagnosticsForSource, formatScreen, nonMarkup, screenFor } from './v06/project';
import { Features } from './v06/features';
import { codeActions } from './v06/actions';
import { hoverV05 } from './v05/hover';
import { declaredBreakpoints, findProjectConfig, loadSample, uriToPath } from './v05/project';

const connection = createConnection(ProposedFeatures.all);
const documents = new TextDocuments(TextDocument);

// ─────────────────────────────────────────────────────
// Per-document cache of tokenization results
// ─────────────────────────────────────────────────────
interface CachedAnalysis {
  version: number;
  tokens: ReturnType<typeof tokenize>;
  index: ReturnType<typeof buildTokenIndex>;
}

const cache = new Map<string, CachedAnalysis>();

function analyze(doc: TextDocument): CachedAnalysis {
  const cached = cache.get(doc.uri);
  if (cached && cached.version === doc.version) return cached;

  const tokenResult = tokenize(doc.getText());
  const index = buildTokenIndex(tokenResult.tokens);
  const analysis: CachedAnalysis = {
    version: doc.version,
    tokens: tokenResult,
    index,
  };
  cache.set(doc.uri, analysis);
  return analysis;
}

/**
 * The project selects a .jot edition. The jotlang-v04 mode stays separate.
 */
function isV04(doc: TextDocument): boolean {
  return doc.languageId === 'jotlang-v04';
}

function buffer(path: string) { return documents.get(pathToFileURL(path).href)?.getText(); }

// Track the files actually read by a check, including missing dependencies and unsaved
// transitive components. Changes to an unrelated screen do not invalidate every editor.
const reads = new Map<string, Set<string>>();
function diagnosticsFor(doc: TextDocument): Diagnostic[] {
  if (isV04(doc)) return computeDiagnostics(analyze(doc).tokens);
  if (nonMarkup(doc) && !uriToPath(doc.uri)) return [];
  const dependencies = new Set<string>();
  reads.set(doc.uri, dependencies);
  return diagnosticsForSource(doc.getText(), uriToPath(doc.uri), file => {
    dependencies.add(pathToFileURL(file).href);
    return buffer(file);
  });
}

// ─────────────────────────────────────────────────────
// Initialization
// ─────────────────────────────────────────────────────
// Native clients trigger completion and parameter popups themselves.
// VS Code commands only make sense for the extension that requested them.
let editorCommands = false;
connection.onInitialize((params: InitializeParams): InitializeResult => {
  editorCommands = params.initializationOptions?.jotEditorCommands === true;
  return {
    capabilities: {
      textDocumentSync: TextDocumentSyncKind.Incremental,
      completionProvider: {
        resolveProvider: false,
        triggerCharacters: ['>', '/', '!', '.', '[', ' ', '=', '&', '@', '$', '^', '~', '<', '%', '{', '(', ','],
      },
      signatureHelpProvider: { triggerCharacters: ['(', ','], retriggerCharacters: [',', ')'] },
      hoverProvider: true,
      documentFormattingProvider: true,
      definitionProvider: true,
      documentSymbolProvider: true,
      codeActionProvider: { codeActionKinds: ['quickfix', 'refactor.rewrite'] },
      diagnosticProvider: {
        interFileDependencies: true,
        workspaceDiagnostics: false,
      },
    },
    serverInfo: {
      name: 'jotlang-lsp',
      version: '0.8.0',
    },
  };
});

connection.onInitialized(() => {
  connection.console.log('Jot language server initialized for 0.5 and 0.6 projects, with jotlang-v04 support.');
});

// ─────────────────────────────────────────────────────
// Document lifecycle → diagnostics
// ─────────────────────────────────────────────────────
documents.onDidChangeContent(change => {
  connection.sendDiagnostics({
    uri: change.document.uri,
    diagnostics: diagnosticsFor(change.document),
  });
  refreshImports(change.document.uri);
});

connection.onDidChangeWatchedFiles(() => {
  for (const doc of documents.all()) {
    if (!isV04(doc)) connection.sendDiagnostics({ uri: doc.uri, diagnostics: diagnosticsFor(doc) });
  }
});

function refreshImports(except: string) {
  for (const doc of documents.all()) {
    if (doc.uri !== except && reads.get(doc.uri)?.has(except)) {
      connection.sendDiagnostics({ uri: doc.uri, diagnostics: diagnosticsFor(doc) });
    }
  }
}

documents.onDidClose(e => {
  cache.delete(e.document.uri);
  reads.delete(e.document.uri);
  refreshImports(e.document.uri);
  connection.sendDiagnostics({ uri: e.document.uri, diagnostics: [] });
});

// Pull diagnostics — LSP 3.17+ clients (including current VS Code) may request
// diagnostics explicitly via this method instead of relying on pushed
// notifications. We support both to work with any client generation.
connection.languages.diagnostics.on(
  async (params: DocumentDiagnosticParams): Promise<DocumentDiagnosticReport> => {
    const doc = documents.get(params.textDocument.uri);
    if (!doc) {
      return {
        kind: DocumentDiagnosticReportKind.Full,
        items: [],
      };
    }
    return {
      kind: DocumentDiagnosticReportKind.Full,
      items: diagnosticsFor(doc),
    };
  },
);

// ─────────────────────────────────────────────────────
// Completions
// ─────────────────────────────────────────────────────
connection.onCompletion((params: TextDocumentPositionParams): CompletionItem[] => {
  const doc = documents.get(params.textDocument.uri);
  if (!doc) return [];
  if (!isV04(doc)) {
    const screen = currentScreen(doc);
    if (screen) {
      const items = new Features(screen, buffer).completion(params.position);
      if (!editorCommands) for (const item of items) {
        if (item.command?.command.startsWith('editor.action.')) delete item.command;
      }
      return items;
    }
    if (nonMarkup(doc)) return [];
    const path = uriToPath(doc.uri);
    const config = path ? findProjectConfig(path) : undefined;
    return completionsV05({
      text: doc.getText(),
      line: params.position.line,
      character: params.position.character,
      breakpoints: declaredBreakpoints(config?.text, doc.getText()),
      sample: path ? loadSample(path) : undefined,
    });
  }
  const analysis = analyze(doc);
  return computeCompletions({
    index: analysis.index,
    line: params.position.line,
    column: params.position.character,
    source: doc.getText(),
  });
});

// ─────────────────────────────────────────────────────
// Hover
// ─────────────────────────────────────────────────────
// The client asks only about open buffers. Never interpret a request URI
// as a path to a file that has not been opened by the user.
connection.onRequest('jot/edition', ({uri}:{uri:string}) => {
  const doc = documents.get(uri);
  return doc && screenFor(doc)?.project.edition || null;
});

connection.onRequest('jot/apiReference', ({uri}:{uri:string}) => {
  const doc = documents.get(uri);
  const screen = doc && currentScreen(doc);
  if (!screen) return null;
  const {info} = new Features(screen,buffer);
  return apiMarkdown([apiPage(basename(screen.path),info,true)]);
});

connection.onSignatureHelp(params => {
  const doc = documents.get(params.textDocument.uri);
  const screen = doc && currentScreen(doc);
  return screen ? new Features(screen,buffer).signatureHelp(params.position) : null;
});

connection.onHover((params: TextDocumentPositionParams): Hover | null => {
  const doc = documents.get(params.textDocument.uri);
  if (!doc) return null;
  if (!isV04(doc)) {
    const screen = currentScreen(doc);
    if (screen) return new Features(screen, buffer).hover(params.position);
    if (nonMarkup(doc)) return null;
    const path = uriToPath(doc.uri);
    return hoverV05({
      text: doc.getText(),
      line: params.position.line,
      character: params.position.character,
      sample: path ? loadSample(path) : undefined,
    });
  }
  const analysis = analyze(doc);
  return computeHover({
    index: analysis.index,
    line: params.position.line,
    column: params.position.character,
  });
});

// ─────────────────────────────────────────────────────
// Markup editing and navigation
// ─────────────────────────────────────────────────────
connection.onDocumentFormatting(params => {
  const doc = documents.get(params.textDocument.uri);
  const screen = doc && currentScreen(doc);
  return screen ? formatScreen(screen, params.options.insertSpaces, params.options.tabSize) : [];
});

connection.onCodeAction(params => {
  const doc = documents.get(params.textDocument.uri);
  const screen = doc && (nonMarkup(doc) ? currentScreen(doc) : screenFor(doc));
  return screen ? codeActions(screen, params, buffer) : [];
});

connection.onDefinition(params => {
  const doc = documents.get(params.textDocument.uri);
  const screen = doc && currentScreen(doc);
  if (!doc || !screen) return null;
  const target = new Features(screen, buffer).definitionTarget(params.position);
  return target ? { uri: target.file === screen.path ? doc.uri : pathToFileURL(target.file).href, range: target.range } : null;
});

connection.onDocumentSymbol(params => {
  const doc = documents.get(params.textDocument.uri);
  const screen = doc && currentScreen(doc);
  return screen ? new Features(screen, buffer).symbols() : [];
});

documents.listen(connection);
connection.listen();
