// Exercise the extension's client wiring without starting a GUI. The language
// server's real request handlers are covered by the separate IPC test.
const test = require('node:test')
const assert = require('node:assert/strict')
const { buildSync } = require('esbuild')
const { join } = require('node:path')
const vm = require('node:vm')
const root = join(__dirname, '..')

test('selects Joss for standalone and embedded styles while retaining legacy CSS', () => {
  const { languages, grammars } = require('../package.json').contributes
  const sheet = languages.find(language => language.id === 'joss')
  assert.deepEqual(sheet.extensions, ['.joss', '.jotstyle'])
  assert.equal(require(join(root, sheet.configuration)).comments.lineComment, '%')
  const grammar = grammars.find(rule => rule.language === 'joss')
  assert.equal(require(join(root, grammar.path)).scopeName, 'source.joss')
  const screen = grammars.find(rule => rule.language === 'jotlang')
  const embedded = require(join(root, screen.path)).repository['embedded-joss']
  assert.equal(screen.embeddedLanguages[embedded.contentName], 'joss')
  assert.equal(embedded.patterns[0].include, grammar.scopeName)
  const opener = new RegExp(embedded.begin)
  assert.match('>> style:', opener)
  assert.match('>> style [type=joss]:', opener)
  assert.doesNotMatch('>> style [type=css]:', opener)
  assert.doesNotMatch('>> style [from="./guide.joss"]', opener)
})

test('registers JD separately, including labels, quoted names, imports and references', () => {
  const { languages, grammars } = require('../package.json').contributes
  assert.deepEqual(languages.find(language => language.id === 'jotdata').extensions, ['.jd'])
  const grammar = require(join(root, grammars.find(rule => rule.language === 'jotdata').path))
  assert.equal(grammar.scopeName, 'source.jotdata')
  const [directive, heading] = grammar.patterns
  assert.match('>> import [data: "./data.jd"]', new RegExp(directive.match))
  assert.doesNotMatch('>> "import"', new RegExp(directive.match))
  assert.equal(new RegExp(heading.match).exec('  # Water Jet [cost: 3]')[2], 'Water Jet')
  assert.equal(new RegExp(heading.match).exec('  # "jotlang.trace.server"')[2], '"jotlang.trace.server"')
  const reference = grammar.repository['quoted-or-link'].patterns.find(rule => rule.name.includes('reference'))
  const path = '&spells["Water Jet"].effects[0]'
  assert.equal(new RegExp(reference.match).exec(path)[0], path)
})

test('activates the reference command and switches comment syntax with the selected project', async (t) => {
  const actions = new Map()
  const handlers = new Map()
  const text = []
  const views = []
  let legacy,
    edition = '0.5',
    stopped = false,
    response = 'unsaved reference'
  class Disposable {
    constructor(dispose = () => {}) {
      this.dispose = dispose
    }
  }
  const event = (name) => (fn) => {
    handlers.set(name, fn)
    return new Disposable(() => handlers.delete(name))
  }
  const window = {
    activeTextEditor: {
      document: { uri: { scheme: 'file', toString: () => 'file:///project/main.jot' }, languageId: 'jotlang' },
    },
    onDidChangeActiveTextEditor: event('editor'),
    showTextDocument: async (ref) => views.push(ref),
    showInformationMessage: async (msg) => text.push(msg),
  }
  const vscode = {
    commands: {
      registerCommand(name, fn) {
        actions.set(name, fn)
        return new Disposable(() => actions.delete(name))
      },
    },
    Disposable,
    window,
    workspace: {
      createFileSystemWatcher: (pattern) => {
        assert.ok(pattern.includes('*.joss') && pattern.includes('*.jotstyle'))
        assert.ok(pattern.includes('*.jd,'))
        return Object.assign(new Disposable(), {
          onDidCreate: event('created'),
          onDidChange: event('changed'),
          onDidDelete: event('deleted'),
        })
      },
      openTextDocument: async (options) => options,
    },
    languages: {
      setLanguageConfiguration(language, config) {
        assert.equal(language, 'jotlang')
        legacy = config
        return new Disposable(() => {
          legacy = undefined
        })
      },
    },
  }
  class Client {
    constructor(id, name, server, options) {
      assert.equal(server.run.module, join(root, 'out', 'server.js'))
      assert.ok(options.initializationOptions.jotEditorCommands)
      assert.ok(options.documentSelector.some(selector => selector.language === 'joss'))
      assert.ok(options.documentSelector.some(selector => selector.language === 'jotdata'))
    }
    async start() {}
    async stop() {
      stopped = true
    }
    async sendRequest(method, { uri }) {
      assert.equal(uri, 'file:///project/main.jot')
      assert.ok(['jot/edition', 'jot/apiReference'].includes(method))
      return method === 'jot/edition' ? edition : response
    }
  }
  const { outputFiles } = buildSync({
    entryPoints: [join(root, 'src', 'extension.ts')],
    write: false,
    platform: 'node',
    format: 'cjs',
    target: 'node18',
  })
  const mod = { exports: {} }
  vm.runInNewContext(outputFiles[0].text, {
    module: mod,
    require: (id) =>
      id === 'vscode'
        ? vscode
        : id === 'vscode-languageclient/node'
          ? { LanguageClient: Client, TransportKind: { ipc: 1 } }
          : require(id),
  })
  const context = { subscriptions: [], asAbsolutePath: (name) => join(root, name) }
  await mod.exports.activate(context)
  assert.equal(legacy.comments.blockComment[1], '%}')
  edition = '0.6'
  handlers.get('changed')({ fsPath: '/project/jotkit.json' })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(legacy, undefined)
  const run = actions.get('jotlang.showApiDocs')
  await run()
  assert.equal(views[0].language, 'markdown')
  assert.equal(views[0].content, 'unsaved reference')
  response = null
  await run()
  assert.equal(text.length, 1)
  response = 'stale'
  const pending = run()
  window.activeTextEditor = undefined
  await handlers.get('editor')()
  await pending
  assert.equal(views.length, 1)
  await mod.exports.deactivate()
  for (const sub of context.subscriptions) sub.dispose()
  assert.equal(actions.size, 0)
  assert.ok(stopped)
})
