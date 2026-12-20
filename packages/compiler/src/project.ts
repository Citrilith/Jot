/** Node project host shared by the CLI and the language server. */
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { findProjectConfig, readDataFile } from './cli/v05'
import { readDataDocument, readTextFile, hasManifest } from './cli/data'
import { JotDataError } from './jotdata'
import { manifestNames, parseProjectManifest } from './manifest'
import * as old from './v05'
import * as current from './v06'
import { type StyleSettings, validateSettings } from './v06/presentation'
import { servicePaths } from './jotscript/services'
import { checkModule, compileLocal, type ModuleOptions } from './jotscript'
import { inspectControls, type BehaviorSnapshot } from './tooling/behavior'
import { type CheckCoverage, type Contracts } from './tooling/coverage'
import { outline } from './tooling/symbols'
import { captureSample } from './tooling/instances'
import { dataDiagnostic, fileDiagnostic, manifestDiagnostic } from './tooling/check'

export type Edition = '0.5' | '0.6'
export interface Overrides {
  edition?: Edition
  strict?: boolean
  profile?: current.Profile
}
export interface Project {
  root: string
  manifest?: string
  edition: Edition
  profile: current.Profile
  profileSource: string
  strict: boolean
  services?: ReadonlyMap<string, string>
  style?: StyleSettings
}

export class ProjectError extends Error {
  constructor(readonly file: string, message: string, readonly line = 1) { super(message) }
}

function readJSON(path: string): Record<string, unknown> {
  let result: unknown
  try { result = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')) } catch (e) {
    throw new ProjectError(path, `Cannot read the project settings. ${(e as Error).message}`)
  }
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw new ProjectError(path, 'Expected a JSON object.')
  return result as Record<string, unknown>
}

function readManifest(path: string, unsaved?: string) {
  try { return parseProjectManifest(unsaved ?? readTextFile(path), path) }
  catch (e) {
    const diagnostic = manifestDiagnostic(path, e)
    throw new ProjectError(path, diagnostic.message, diagnostic.line)
  }
}

/** Choose exactly one project boundary. A malformed or linked file must not
 * silently fall through to a parent or to the other format. */
function projectManifest(dir: string, unsaved?: string) {
  const found = manifestNames.map(name => join(dir, name)).filter(file => file === unsaved || lstatSync(file, { throwIfNoEntry: false }))
  if (found.length > 1) throw new ProjectError(found[0]!, 'Found both jotkit.jd and jotkit.json. Keep one manifest in ' + dir)
  return found[0]
}

function profile(value: unknown, path: string): current.Profile {
  if (value === 'document' || value === 'template' || value === 'local') return value
  throw new ProjectError(path, 'Choose a profile of document, template or local.')
}

/** A proposed root is only used by a migration preview for an unpinned folder. */
export function resolveProject(path: string, overrides: Overrides = {}, proposed?: { root: string; profile: current.Profile }): Project {
  return resolveInputs(path, overrides, proposed)
}

function resolveInputs(path: string, overrides: Overrides, proposed?: { root: string; profile: current.Profile }, source?: string): Project {
  const unsaved = source === undefined ? undefined : resolve(path)
  const folder = dirname(resolve(path))
  let dir = folder, override: string | undefined
  let result: Project = { root: folder, edition: '0.5', profile: 'document', strict: false, profileSource: 'default' }
  while (true) {
    const existing = projectManifest(dir, unsaved)
    const manifest = existing ?? join(dir, 'jotkit.jd')
    const local = join(dir, 'jot.config.json')
    if (!override && existsSync(local)) override = local
    if (existing || proposed?.root === dir) {
      const base: Record<string, unknown> = existing ? readManifest(manifest, manifest === unsaved ? source : undefined) : { edition: '0.5', profile: proposed!.profile }
      if (base.edition !== '0.5' && base.edition !== '0.6') throw new ProjectError(manifest, 'Set `edition` to "0.5" or "0.6".')
      if ('strict' in base && typeof base.strict !== 'boolean') throw new ProjectError(manifest, 'The strict setting must be a boolean.')
      result = {
        manifest, root: dir, edition: base.edition, strict: base.strict === true,
        profile: 'profile' in base ? profile(base.profile, manifest) : 'document',
        profileSource: 'profile' in base ? manifest : 'default',
      }
      if (base.edition === '0.6' && base.services !== undefined) {
        try { result.services = servicePaths(base.services) }
        catch (e) { throw new ProjectError(manifest, (e as Error).message) }
      }
      if (base.edition === '0.6' && base.style !== undefined) {
        try { result.style = validateSettings(base.style) }
        catch (e) { throw new ProjectError(manifest, (e as Error).message) }
      }
      if (override) {
        const local = readJSON(override)
        if (Object.keys(local).some(key => key !== 'profile')) throw new ProjectError(override, 'A directory override can set only the profile.')
        result.profile = profile(local.profile, override)
        result.profileSource = override
      }
      break
    }
    if (dirname(dir) === dir) break
    dir = dirname(dir)
  }
  if (overrides.edition !== undefined) result.edition = overrides.edition
  if (overrides.strict !== undefined) result.strict = overrides.strict
  if (overrides.profile !== undefined) {
    result.profile = profile(overrides.profile, path)
    result.profileSource = 'explicit'
  }
  return result
}

function inside(root: string, path: string): boolean {
  const rel = relative(root, path)
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)
}

export function readDeclaration(project: Project, path: string, specifier: string): string | undefined {
  if (!specifier.endsWith('.jots') || !/^\.\.?\//.test(specifier) || specifier.includes('\\')) return
  const candidate = resolve(dirname(path), specifier)
  if (!inside(project.root, candidate) || !existsSync(candidate)) return
  let owner = dirname(candidate)
  while (owner !== resolve(project.root)) {
    if (hasManifest(owner) || dirname(owner) === owner) return
    owner = dirname(owner)
  }
  const real = realpathSync(candidate)
  if (!inside(realpathSync(project.root), real) || !real.endsWith('.jots') || !statSync(real).isFile()) return
  return readFileSync(real, 'utf8')
}

/** Node adapter for local source imports. Every resolution, including a transitive one,
 * stays inside the current package. Missing files are watchable for live repair. */
export function scriptSettings(path: string, project: Project, watch?: (file: string) => void,
                               buffer?: (file: string) => string | undefined): ModuleOptions {
  const sources = new Map<string, string>()
  const root = resolve(project.root)
  function reader(...extensions: string[]): NonNullable<ModuleOptions['readScript']> {
    return (specifier, from = resolve(path)) => {
      if (!extensions.some(ext => specifier.endsWith(ext)) || !/^\.\.?\//.test(specifier) || /[\\\x00-\x1f?#]/.test(specifier)) return
      const file = resolve(dirname(from), specifier)
      if (!inside(root, file)) return
      const cached = sources.get(file)
      if (cached !== undefined) return { file, source: cached }
      let folder = root
      try {
        for (const entry of relative(root, file).split(sep).slice(0, -1)) {
          folder = join(folder, entry)
          const stat = lstatSync(folder, { throwIfNoEntry: false })
          if (stat && !stat.isDirectory()) return
          for (const name of manifestNames) watch?.(join(folder, name))
          if (hasManifest(folder)) return
        }
        const stat = lstatSync(file, { throwIfNoEntry: false })
        if (stat && (!stat.isFile() || stat.size > 8 * 1024 * 1024)) return
        watch?.(file)
        const active = buffer?.(file)
        if (active === undefined && !stat) return
        const source = active ?? readFileSync(file, 'utf8')
        sources.set(file, source)
        return { file, source }
      } catch { return }
    }
  }
  return { filename: resolve(path), readScript: reader('.jots'), readView: reader('.jot'),
    readService: name => {
      const specifier = project.services?.get(name)
      if (specifier) return reader('.json')(specifier, project.manifest ?? join(root, 'jotkit.jd'))
    },
    readStyle: reader('.joss', '.jotstyle'), style: project.style }
}

export function projectSettings(path: string, project: Project): Pick<current.TemplateOptions, 'projectConfig' | 'projectConfigPath'> {
  const config = findProjectConfig(path)
  return config && (!project.manifest || inside(project.root, config))
    ? { projectConfig: readFileSync(config, 'utf8'), projectConfigPath: config } : {}
}

export interface ProjectOptions extends Overrides, current.TargetOptions {
  /** Use an unsaved buffer when checking from the editor. */
  source?: string
  buffer?: (file: string) => string | undefined
  data?: unknown
  check?: boolean
  template?: boolean
  project?: Project
}

/** A failed input read belongs to the data file, including an imported JD
 * document. Never silently retry the check without the requested inputs. */
export function checkProjectFile(path: string, options: ProjectOptions & { dataFile?: string } = {}): current.CompileIRResult {
  const { dataFile, ...settings } = options
  if (dataFile !== undefined) {
    try {
      settings.data = readDataFile(dataFile)
    } catch (error) {
      return { ir: null, diagnostics: [dataDiagnostic(resolve(dataFile), error)] }
    }
  }
  return compileProjectFile(resolve(path), { ...settings, check: true })
}

export function compileProjectFile(path: string, options: ProjectOptions = {}): current.CompileIRResult {
  try {
    const isManifest = manifestNames.some(name => basename(path) === name)
    if (options.check && path.endsWith('.jd') && !isManifest) {
      readDataDocument(path, options.source, options.buffer)
      return { ir: null, diagnostics: [] }
    }
    if (options.check && isManifest) {
      const active = resolveInputs(path, options, undefined, options.source)
      if (active.manifest !== resolve(path)) throw new ProjectError(path, 'Project manifest not found.')
      return { ir: null, diagnostics: [] }
    }
    const project = options.project ?? resolveProject(path, options)
    const source = options.source ?? readFileSync(path, 'utf8')
    const settings = projectSettings(path, project)
    if (options.check && /\.(joss|jotstyle)$/.test(path)) {
      return { ir: null, diagnostics: current.checkStyle(source, { ...settings, style: project.style, filename: path }) }
    }
    if (project.edition === '0.5') {
      if (options.targetIR === '0.6') throw new ProjectError(path, 'Edition 0.5 produces IR 0.5.')
      if ((options.template || (options.check && project.profile === 'template')) && options.data === undefined) {
        return { ir: null, diagnostics: old.compileTemplate(source, settings).diagnostics }
      }
      return old.compileToIR(source, { ...settings, data: options.data })
    }
    const mode = options.template || (options.data !== undefined && project.profileSource === 'default') ? 'template' : project.profile
    if (mode === 'local') {
      if (!options.check || options.data !== undefined) {
        throw new ProjectError(path, 'A local screen needs a JotKit build. Use check to verify it without running it.')
      }
      const modules = scriptSettings(path, project, undefined, options.buffer)
      const diagnostics = path.endsWith('.jots') ? checkModule(source, modules)
        : compileLocal(source, { ...settings, ...modules, checkOnly: true }).diagnostics
      return { ir: null, diagnostics }
    }
    if (mode === 'document' && options.data !== undefined) {
      throw new ProjectError(path, 'The document profile preserves references. Choose the template profile to render data.')
    }
    const opts: current.TemplateOptions = {
      ...settings, strict: project.strict, profile: mode, targetIR: options.targetIR,
      style: project.style, readStyle: scriptSettings(path, project, undefined, options.buffer).readStyle,
      readModule: name => readDeclaration(project, path, name),
    }
    if (options.check && options.data === undefined && mode !== 'document') {
      return { ir: null, diagnostics: current.compileTemplate(source, opts).diagnostics }
    }
    return current.compileToIR(source, { ...opts, data: options.data })
  } catch (error) {
    if (error instanceof JotDataError) return { ir: null, diagnostics: [dataDiagnostic(resolve(path), error)] }
    if (error instanceof ProjectError) {
      return { ir: null, diagnostics: [fileDiagnostic(error.file, 'invalid-config', error.message, error.line)] }
    }
    if (options.check && error instanceof Error && ('errno' in error || path.endsWith('.jd'))) {
      return { ir: null, diagnostics: [fileDiagnostic(resolve(path), 'read-error', 'Cannot read this file.')] }
    }
    throw error
  }
}

export { compareBehavior, type BehaviorReport, type BehaviorSnapshot, type BehaviorChange, type Control } from './tooling/behavior'
export type { CheckCoverage, CheckedInput, CheckedHandler } from './tooling/coverage'
export { compareRendered, type RenderedComparison, type RenderedSite, type RenderedEdit } from './tooling/instances'

export interface ReviewOptions extends Contracts {
  /** Explicit template sample. The reviewer never guesses a nearby data file. */
  dataFile?: string
}

/** Review a saved 0.6 entry point using its own project boundary. */
export function reviewProjectFile(path: string, options: ReviewOptions = {}): BehaviorSnapshot {
  path = resolve(path)
  const project = resolveProject(path)
  if (project.edition !== '0.6' || project.profile === 'document' || !path.endsWith('.jot')) {
    throw new ProjectError(path, 'Review requires a Jot 0.6 local or template screen.')
  }
  const file = basename(path)
  const profile = project.profile
  const source = readTextFile(path)
  const settings = projectSettings(path, project)
  const modules = scriptSettings(path, project)
  if (profile === 'local' && (options.dataFile !== undefined || options.props || options.actions)) {
    throw new ProjectError(path, 'External samples and contracts require a template screen.')
  }
  const {dataFile, props, actions} = options
  const schema = { props, actions }
  const declarations = new Map<string, string | undefined>()
  const readModule = (name: string) => {
    if (!declarations.has(name)) declarations.set(name, readDeclaration(project, path, name))
    return declarations.get(name)
  }
  const context = { ...settings, ...modules, ...schema, profile, strict: project.strict, readModule }
  const result = profile === 'local'
    ? compileLocal(source, { ...context, checkOnly: true })
    : current.compileTemplate(source, context)
  let problems = result.diagnostics
  const canInspect = !problems.some(d => d.severity === 'error')
  let sample: CheckCoverage['sample'] = 'none'
  let view: current.IRDocument | undefined
  const eventLocations = new WeakMap<current.IRAction, current.Span>()
  if (canInspect && dataFile !== undefined && 'render' in result) {
    let data: unknown
    sample = 'rejected'
    try { data = readDataFile(dataFile) }
    catch (error) { problems = [...problems, dataDiagnostic(resolve(dataFile), error)] }
    if (data !== undefined) {
      const rendered = result.render(data, { eventLocations })
      problems = rendered.diagnostics
      if (rendered.ir) {
        sample = 'checked'
        view = rendered.ir
      }
    }
  }
  const diagnostics = problems.map(({file: other, code, severity, line, column, endLine, endColumn}) => ({
    file: other ? basename(other) : file, code, severity, line, column, endLine, endColumn,
  }))
  if (!canInspect) return {profile, controls: [], diagnostics}
  const {symbols} = outline(source, context)
  const snapshot = {profile, diagnostics, ...inspectControls(source, file, profile, result.actions, symbols, schema, sample)}
  if (view) captureSample(snapshot, view, eventLocations)
  return snapshot
}
