import type { StyleOptions } from '../v06/styles'
import type { Diagnostic } from '../v05/diagnostics'
import { ScriptModel } from './model'
import { type NamedImport, type ScriptUnit, ScriptError, parseUnit } from './syntax'
import type { External, Imports, Store } from './types'
import { isReserved } from '../v06/vocab'
import { serviceModule } from './services'

export interface ModuleSource {
  /** A canonical project-local identifier supplied by the host. */
  file: string
  source: string
}

export interface ModuleOptions extends StyleOptions {
  /** Resolve an explicit app/name entry from the active project's services map. */
  readService?: (specifier: string) => ModuleSource | undefined
  readView?: (specifier: string, from?: string) => ModuleSource | undefined
  /** Called only for explicit relative imports. Implementations must enforce their own project boundary. */
  readScript?: (specifier: string, from?: string) => ModuleSource | undefined
}

interface Linked extends ModuleSource {
  model: ScriptModel
  exports: Imports
}

function supported(unit: ScriptUnit) {
  const view = unit.views[0] ?? unit.events[0]
  if (view) throw new ScriptError(view.at, 'Views and events belong to a .jot file.', 'module-declaration')
  for (const d of unit.items) {
    if (d.kind !== 'record' && d.kind !== 'fn' && d.kind !== 'let' && d.kind !== 'store') {
      throw new ScriptError(d.at, 'Put shared state and actions inside a scoped store or keep them on the owning screen.', 'module-declaration')
    }
  }
}

export function moduleDiagnostic(error: ScriptError): Diagnostic {
  const diagnostic: Diagnostic = { ...error.at, severity: 'error', code: error.code, message: error.message }
  if (error.file) diagnostic.file = error.file
  if (error.hint) diagnostic.hint = error.hint
  return diagnostic
}

/** A single build owns the graph. An imported symbol carries its original type identity and
 * generated method. No declarations are textually included into a caller's lexical scope. */
export class ScriptLinker {
  private readonly loaded = new Map<string, Linked>()
  private readonly visiting = new Set<string>()
  private total = 0
  readonly dependencies: ModuleSource[] = []
  readonly models: ScriptModel[] = []
  readonly stores = new Map<string, Store>()

  constructor(private options: ModuleOptions) {}

  *linkedModels() {
    for (const { file, model } of this.loaded.values()) yield { file, model }
  }

  imports(unit: ScriptUnit, from = this.options.filename): Imports {
    const bindings: Imports = new Map()
    for (const spec of unit.imports) {
      const imported = spec.specifier === 'jot/wire' ? undefined : this.load(spec, from)
      for (const { name, at } of spec.names) {
        if (bindings.has(name)) throw new ScriptError(at, `Duplicate import \`${name}\`.`, 'duplicate-import')
        if (!imported) {
          if (name !== 'wire') throw new ScriptError(at, 'jot/wire exports only `wire`.', 'missing-export')
          bindings.set(name, { kind: 'wire' })
          continue
        }
        const symbol = imported.exports.get(name)
        if (!symbol) {
          throw new ScriptError(at, `${spec.specifier} does not export \`${name}\`.`, 'missing-export', 'Use an explicit export in the defining module.')
        }
        if (symbol.kind === 'store') {
          const existing = this.stores.get(name)
          if (existing && existing !== symbol) throw new ScriptError(at, `Two stores share the name \`${name}\` in this application.`, 'duplicate-store')
          this.stores.set(name, symbol)
        }
        bindings.set(name, symbol)
      }
    }
    return bindings
  }

  /** Compile pure module declarations once. A store sees those declarations, including
   * private helpers, but owns a separate mutable model and a separate namespace. */
  compile(unit: ScriptUnit, file: string, prefix?: string) {
    supported(unit)
    const imports = this.imports(unit, file)
    for (const [name, target] of imports) if (target.kind === 'store') {
      const location = unit.imports.flatMap(i => i.names).find(i => i.name === name)!
      throw new ScriptError(location.at, 'Import the store in a .jot view. Shared modules can import pure definitions.', 'store-dependency')
    }
    const model = new ScriptModel(unit.items, imports, { module: prefix ?? 'm' + this.loaded.size + '_' })
    const local = new Map(imports)
    const visible: Imports = new Map()
    for (const declaration of unit.items) {
      const { name } = declaration
      const site = { declaration, file }
      let symbol: External
      switch (declaration.kind) {
        case 'record': symbol = { ...site, kind: 'record', type: model.types.records.get(name)! }; break
        case 'fn': symbol = { ...site, kind: 'fn', signature: model.types.signatures.get(name)! }; break
        case 'let': symbol = { ...site, kind: 'let', term: model.cells.get(name)! }; break
        default: continue
      }
      local.set(name, symbol)
      if (unit.exports.has(name)) visible.set(name, symbol)
    }
    for (const declaration of unit.items) {
      if (declaration.kind !== 'store') continue
      if (isReserved(declaration.name + '.member')) {
        throw new ScriptError(declaration.at, 'This store name is reserved for built-in commands.', 'store-name')
      }
      const memberModel = new ScriptModel(declaration.members, local, { inStore: declaration })
      visible.set(declaration.name, { file, declaration, kind: 'store', model: memberModel })
    }
    return { model, exports: visible }
  }

  private load({ specifier, at }: NamedImport, from?: string): Linked {
    const service = /^app\/[A-Za-z_]\w*$/.test(specifier)
    if (!service && !/^\.{1,2}\/.+\.jots$/.test(specifier) || /[\\\x00-\x1f?#]/.test(specifier)) {
      throw new ScriptError(at, 'Import a relative .jots file inside this project.', 'invalid-import')
    }
    const module = service ? this.options.readService?.(specifier) : this.options.readScript?.(specifier, from)
    if (!module) throw new ScriptError(at, `Cannot resolve ${JSON.stringify(specifier)} in this project.`, 'missing-module')
    const { file, source } = module
    if (this.visiting.has(file) || file === this.options.filename) {
      throw new ScriptError(at, `Import cycle through ${JSON.stringify(specifier)}.`, 'import-cycle')
    }
    const cached = this.loaded.get(file)
    if (cached) {
      const contract = [...cached.exports.values()].find(s => s.kind === 'service')
      if (service ? contract?.module !== specifier : contract) throw new ScriptError(at, 'Conflicting service paths.', 'service-contract')
      return cached
    }
    this.total += source.length
    if (this.visiting.size >= 64 || this.loaded.size + this.visiting.size >= 256 || this.total > 8 * 1024 * 1024) {
      throw new ScriptError(at, 'The script import graph exceeds the local compiler limits.', 'module-limit')
    }
    this.visiting.add(file)
    try {
      const compiled = service ? serviceModule(module, specifier, 'm' + this.loaded.size + '_')
        : this.compile(parseUnit(source), file)
      const linked: Linked = { ...module, ...compiled }
      this.loaded.set(file, linked)
      this.dependencies.push(module)
      this.models.push(linked.model)
      return linked
    } catch (error) {
      if (error instanceof ScriptError) error.file ??= file
      throw error
    } finally { this.visiting.delete(file) }
  }
}

/** Verify one .jots file, including private bodies and its transitive imports. */
export function checkModule(source: string, options: ModuleOptions = {}): Diagnostic[] {
  try {
    const unit = parseUnit(source)
    const linker = new ScriptLinker(options)
    linker.compile(unit, options.filename ?? '<module>', 'entry_')
    return []
  } catch (error) {
    if (error instanceof ScriptError) return [moduleDiagnostic(error)]
    throw error
  }
}
