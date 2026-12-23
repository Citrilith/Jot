/** Build this adapter once for the compiler distribution. QuickJS runs only this
 * fixed bundle. Project files and imports cross the boundary as data. */
import { art } from '../site/icons'
import { apiMarkdown, apiPage, formatJot, outline } from '../../packages/compiler/src/tooling'
import { checkForReview, checkModule, compileLocal, compileExample, type ModuleSource } from '../../packages/compiler/src/jotscript'
import { parseJotData } from '../../packages/compiler/src/jotdata'
import { parseProjectManifest, starterManifest } from '../../packages/compiler/src/manifest'
import { checkStyle, compileToIR, compileTemplate } from '../../packages/compiler/src/v06'
import { servicePaths } from '../../packages/compiler/src/jotscript/services'
import { validateSettings } from '../../packages/compiler/src/v06/presentation'
import { formatDiagnostic } from '../../packages/compiler/src/v05/diagnostics'
import { dataDiagnostic, fileDiagnostic, manifestDiagnostic } from '../../packages/compiler/src/tooling/check'

import { ScriptDependencies } from '../../packages/compiler/src/tooling/dependencies'
import { uxAdvice } from '../../packages/compiler/src/tooling/ux'
import { compareJotData, formatDataReview } from '../../packages/compiler/src/tooling/data-review'
import { reviewScreen, type Sample } from '../../packages/compiler/src/tooling/review'
import { compareBehavior } from '../../packages/compiler/src/tooling/behavior'
import { printable, formatInspection, formatReview } from '../../packages/compiler/src/tooling/review-output'

declare function jotRead(ext: string, spec: string, from: string, side: number): string | undefined
declare function jotHash(text: string): string
declare function jotLength(text: string): number
declare function jotBytes(text: string): number

// Only the two text measurements used by template expressions are needed in QuickJS.
Object.assign(globalThis, {
  Intl: { Segmenter: class { *segment(text: string) { for (let i = jotLength(text); i > 0; --i) yield i } } },
  TextEncoder: class { encode(text: string) { return { length: jotBytes(text) } } },
})

function readModuleFile(ext: string, spec: string, from: string, side: number): ModuleSource | undefined {
  const result = jotRead(ext, spec, from, side)
  return result ? JSON.parse(result) : undefined
}

interface ProjectInput {
  wireResource?: string
  file: string
  source: string
  manifest: string
  profile: 'local' | 'template' | 'document'
  strict: boolean
  config?: string
  configPath?: string
  style: unknown
  services: unknown
  sample?: Sample
}

function projectContext(entry: ProjectInput, side: number, sources?: Map<string,string>) {
  const {file,profile,style,services,manifest,config,configPath,strict} = entry
  function reader(ext: string) {
    return (spec: string, from: string = file): ModuleSource | undefined => {
      const dep = readModuleFile(ext, spec, from, side)
      if (!dep) return
      if (sources && profile === 'local' && (ext === 'jot' || ext === 'jots')) sources.set(dep.file,dep.source)
      return dep
    }
  }
  const tokens = validateSettings(style), paths = servicePaths(services)
  const settings = { projectConfig: config ?? undefined, projectConfigPath: configPath ?? undefined,
    style: tokens, readStyle: (spec: string, from?: string) =>
      reader(spec.endsWith('.joss') ? 'joss' : 'jotstyle')(spec, from) }
  function readService(name: string) {
    const path = paths?.get(name)
    if (path) return reader('json')(path, manifest)
  }
  const readScript = reader('jots')
  const options = { ...settings, strict, profile, readModule: (spec: string) => readScript(spec)?.source }
  return {settings,options,reader,readScript,readService}
}

// Do the complete comparison in one context. Private argument values and
// declaration bodies never cross back to the host as serialized snapshots.
function review(entries: ProjectInput[], json: boolean) {
  const screens = entries.map((entry, side) => {
    if (entry.profile === 'document') throw new Error('A review requires a local or template screen.')
    const {options,reader,readScript,readService} = projectContext(entry,side)
    const sample = entry.sample
    return reviewScreen(entry.source, entry.file, {
      ...options, profile:entry.profile, filename:entry.file, readScript, readService, readView:reader('jot'),
    }, sample ? () => sample : undefined)
  })
  const first = screens[0]!
  const report = screens[1] ? compareBehavior(first, screens[1]) : undefined
  const failed = report ? report.status === 'invalid' : first.diagnostics.some(d=>d.severity==='error')
  const output = json ? printable(JSON.stringify(report ?? {version:1,...first}))
    : report ? formatReview(report) : formatInspection(first)
  const changed = !!report && (report.changes.length > 0 || !!report.rendered?.changes.length)
  return JSON.stringify({ok:true, messages:[], failed, output, changed, partial:report?.status === 'partial'})
}

function reviewData(entries: { file: string; name: string; source: string }[], json: boolean) {
  const side = (n: number) => {
    const {file, name, source} = entries[n]!
    const readFile = (path: string) => readModuleFile('jd','./' + path,file,n)?.source
    return { source, options:{filename:name, readFile} }
  }
  const report = compareJotData(side(0),side(1))
  const output = json ? printable(JSON.stringify(report)) : formatDataReview(report)
  return JSON.stringify({ok:true, messages:[], failed:report.status === 'invalid', output, changed:report.changes.length > 0})
}

function compile(input: string) {
  const entry = JSON.parse(input)
  const { source, file, name, root, mode, preset, config, data, profile, manifest, skeletons } = entry
  if (mode === 'review-data') return reviewData(entry.entries,entry.json)
  if (mode === 'review') return review(entry.screens,entry.json)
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
        return readModuleFile('jd', './' + path, file, 0)?.source
      } })
      return JSON.stringify({ ok:true, messages:[], value:mode === 'read-data' ? doc.project() : null })
    } catch (error) {
      const diagnostic = mode === 'manifest' ? manifestDiagnostic(file, error) : dataDiagnostic(file, error)
      return JSON.stringify({ ok:false, diagnostics:[diagnostic], messages:[formatDiagnostic(diagnostic, file)] })
    }
  }
  if (mode === 'starter') {
    const formatted = formatJot(source, { configOnly: /(^|[/\\])jotl\.config\.jot$/.test(file) })
    return JSON.stringify({
      source: formatted.source,
      ok: !formatted.diagnostics.some(d => d.severity === 'error'),
      messages: formatted.diagnostics.map(d => formatDiagnostic(d, file)),
    })
  }
  let context: ReturnType<typeof projectContext>
  try { context = projectContext(entry, 0, sources) }
  catch (error) {
    const diagnostic = fileDiagnostic(manifest, 'invalid-config', (error as Error).message)
    return JSON.stringify({ ok:false, diagnostics:[diagnostic], messages:[formatDiagnostic(diagnostic, file)] })
  }
  const { settings, options, reader, readService, readScript } = context
  const schema = (deps: readonly ModuleSource[], rootLayout?: unknown) => {
    // Dev-only in-memory transfers. Persisted and release builds retain the
    // exact source identity, including imported modules and components.
    if (mode === 'dev' && rootLayout) return name + '-dev-' + jotHash(JSON.stringify(rootLayout)).slice(0, 24)
    const text = deps.length ? JSON.stringify([source, ...deps.map(d => d.source)]) : source
    return name + '-' + jotHash(text).slice(0, 24)
  }
  let scripts: ScriptDependencies | undefined
  const local = (checkOnly: boolean) => {
    const opts = { ...settings, skeletons, filename: file, hydrationLocations: mode === 'diagnostics', readScript, readService,
      standalone: mode === 'ios-sim-app' || mode === 'ios-project',
      wireResource: entry.wireResource,
      readView: reader('jot'), schema, bridge:false, checkOnly }
    return entry.ux && mode === 'check'
      ? checkForReview(source,opts,(model,linker) => { scripts = new ScriptDependencies(model,file,linker) })
      : compileLocal(source,opts)
  }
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
  if (entry.ux && mode === 'check' && !result.diagnostics.some(d => d.severity === 'error')) {
    result.diagnostics.push(...uxAdvice(source,scripts))
  }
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
