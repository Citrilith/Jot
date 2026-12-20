/** Build this adapter once for the compiler distribution. QuickJS runs only this
 * fixed bundle. Project files and imports cross the boundary as data. */
import { art } from '../site/icons'
import { apiMarkdown, apiPage, formatJot, outline } from '../../packages/compiler/src/tooling'
import { checkModule, compileLocal, compileExample, type ModuleSource } from '../../packages/compiler/src/jotscript'
import { parseJotData } from '../../packages/compiler/src/jotdata'
import { parseProjectManifest, starterManifest } from '../../packages/compiler/src/manifest'
import { checkStyle, compileToIR, compileTemplate } from '../../packages/compiler/src/v06'
import { servicePaths } from '../../packages/compiler/src/jotscript/services'
import { validateSettings } from '../../packages/compiler/src/v06/presentation'
import { formatDiagnostic } from '../../packages/compiler/src/v05/diagnostics'
import { dataDiagnostic, fileDiagnostic, manifestDiagnostic } from '../../packages/compiler/src/tooling/check'

declare function jotRead(ext: string, spec: string, from: string): string | undefined
declare function jotHash(text: string): string
declare function jotLength(text: string): number
declare function jotBytes(text: string): number

// Only the two text measurements used by template expressions are needed in QuickJS.
Object.assign(globalThis, {
  Intl: { Segmenter: class { *segment(text: string) { for (let i = jotLength(text); i > 0; --i) yield i } } },
  TextEncoder: class { encode(text: string) { return { length: jotBytes(text) } } },
})

function compile(input: string) {
  const { source, file, name, root, mode, preset, config, configPath, strict, data, profile, style, services, manifest, skeletons } = JSON.parse(input)
  // Document only inputs visited by the checked module graph.
  const sources = mode === 'docs' ? new Map<string,string>([[file,source]]) : undefined
  if (mode === 'new-manifest') {
    return JSON.stringify({ ok:true, messages:[], source:starterManifest('local', { strict:true, appId:name, webPreset:preset }) })
  }
  if (mode === 'manifest' || mode === 'read-data' || mode === 'check-data') {
    try {
      if (mode === 'manifest') {
        return JSON.stringify({ ok:true, messages:[], value:parseProjectManifest(source, file) })
      }
      const doc = parseJotData(source, { filename:name, readFile(path) {
        return reader('jd')('./' + path, file)?.source
      } })
      return JSON.stringify({ ok:true, messages:[], value:mode === 'read-data' ? doc.project() : null })
    } catch (error) {
      const diagnostic = mode === 'manifest' ? manifestDiagnostic(file, error) : dataDiagnostic(file, error)
      return JSON.stringify({ ok:false, diagnostics:[diagnostic], messages:[formatDiagnostic(diagnostic, file)] })
    }
  }
  if (mode === 'starter') {
    const formatted = formatJot(source)
    return JSON.stringify({
      source: formatted.source,
      ok: !formatted.diagnostics.some(d => d.severity === 'error'),
      messages: formatted.diagnostics.map(d => formatDiagnostic(d, file)),
    })
  }
  function reader(ext: string) {
    return (spec: string, from: string = file): ModuleSource | undefined => {
      const result = jotRead(ext, spec, from)
      if (!result) return
      const dep: ModuleSource = JSON.parse(result)
      if (sources && profile === 'local' && (ext === 'jot' || ext === 'jots')) sources.set(dep.file,dep.source)
      return dep
    }
  }
  let tokens, paths
  try { tokens = validateSettings(style); paths = servicePaths(services) }
  catch (error) {
    const diagnostic = fileDiagnostic(manifest, 'invalid-config', (error as Error).message)
    return JSON.stringify({ ok:false, diagnostics:[diagnostic], messages:[formatDiagnostic(diagnostic, file)] })
  }
  const settings = { projectConfig: config ?? undefined, projectConfigPath: configPath ?? undefined,
    style: tokens, readStyle: (spec: string, from?: string) =>
      reader(spec.endsWith('.joss') ? 'joss' : 'jotstyle')(spec, from) }
  function readService(name: string) {
    const path = paths?.get(name)
    if (path) return reader('json')(path, manifest)
  }
  const readScript = reader('jots')
  const options = { ...settings, strict, profile, readModule: (spec: string) => readScript(spec)?.source }
  const schema = (deps: readonly ModuleSource[], rootLayout?: unknown) => {
    // Dev-only in-memory transfers. Persisted and release builds retain the
    // exact source identity, including imported modules and components.
    if (mode === 'dev' && rootLayout) return name + '-dev-' + jotHash(JSON.stringify(rootLayout)).slice(0, 24)
    const text = deps.length ? JSON.stringify([source, ...deps.map(d => d.source)]) : source
    return name + '-' + jotHash(text).slice(0, 24)
  }
  const local = (checkOnly: boolean) => compileLocal(source, {
    skeletons,
    ...settings, filename: file, hydrationLocations: mode === 'diagnostics', readScript, readService, readView: reader('jot'), schema, bridge:false, checkOnly,
  })
  if (mode === 'check' && (/\.(?:joss|jotstyle|jots)$/.test(file) || file === manifest)) {
    const diagnostics = file === manifest ? [] : file.endsWith('.jots')
      ? checkModule(source, { filename:file, readScript, readService })
      : checkStyle(source, { ...settings, filename:file })
    return JSON.stringify({ diagnostics, ok:!diagnostics.some(d => d.severity === 'error'),
      messages:diagnostics.map(d => formatDiagnostic(d, file)) })
  }
  if (sources) {
    const diagnostics = file.endsWith('.jots') ? checkModule(source, { filename:file, readScript, readService })
      : profile === 'local' ? local(true).diagnostics : compileTemplate(source, options).diagnostics
    const messages = diagnostics.map(d => formatDiagnostic(d, file))
    if (diagnostics.some(d => d.severity === 'error')) return JSON.stringify({ ok:false, messages })
    const pages = [...sources].map(([filename,body]) => {
      const relative = filename.slice(root.length).replace(/\\/g, '/').replace(/^\/+/, '')
      return apiPage(relative, outline(body, {
        ...options, filename, readView:reader('jot'), readScript, readService,
      }))
    })
    return JSON.stringify({ ok:true, messages, api:{ version:1, edition:'0.6', files:pages }, markdown:apiMarkdown(pages) })
  }
  let result = profile === 'template' || profile === 'document'
    ? (mode === 'check' && data === undefined ? compileTemplate(source, options) : compileToIR(source, { ...options, data }))
    : mode === 'preview' && config == null ? compileExample(source, settings)
    : local(mode === 'check')
  // The standalone interpreter has no module loader. Confirm imports against
  // the real project before telling someone to edit a path that may be valid.
  if (mode === 'preview' && profile === 'local' && config == null) {
    const missing = result.diagnostics.find(d => d.code === 'missing-module' || d.code === 'missing-component')
    if (missing) {
      const checked = local(true)
      result = checked.diagnostics.some(d => d.severity === 'error') ? checked : {
        program: null,
        diagnostics: [{ ...missing, code: 'preview-import',
          message: 'This project imports other files. Use --target web with Cargo and the wasm32-unknown-unknown Rust target.' }],
      }
    }
  }
  return JSON.stringify({
    ...(mode === 'check' ? { diagnostics:result.diagnostics } : { ...result, presetIcons: preset ? art : undefined }),
    ok: !result.diagnostics.some(d => d.severity === 'error'),
    messages: result.diagnostics.map(d => formatDiagnostic(d, file)),
  })
}

Object.assign(globalThis, { jotCompile: compile })
