// Shared project inspection. Both revisions live in one compiler context.
// The caller supplies a separate, confined module reader for each project.
import * as current from '../v06'
import { ScriptDependencies } from './dependencies'
import { checkForReview, type ModuleOptions } from '../jotscript'
import { inspectControls, type BehaviorSnapshot } from './behavior'
import { captureSample } from './instances'
import type { CheckCoverage } from './coverage'
import { outline } from './symbols'

const basename = (name: string) => name.split(/[/\\]/).pop()!
export type ReviewContext = ModuleOptions & current.TemplateOptions & { profile: BehaviorSnapshot['profile'] }
export type Sample = { data: unknown } | { problems: current.Diagnostic[] }

export function reviewScreen(source: string, path: string, context: ReviewContext,
                             readSample?: () => Sample): BehaviorSnapshot {
  const file = basename(path)
  const { profile, props, actions } = context
  const schema = { props, actions }
  let scripts: ScriptDependencies | undefined
  const result = profile === 'local'
    ? checkForReview(source, context, (root, linker) => { scripts = new ScriptDependencies(root, file, linker) })
    : current.compileTemplate(source, context)
  let problems = result.diagnostics
  const canInspect = !problems.some(d => d.severity === 'error')
  let sample: CheckCoverage['sample'] = 'none'
  let view: current.IRDocument | undefined
  const eventLocations = new WeakMap<current.IRAction, current.Span>()
  if (canInspect && readSample && 'render' in result) {
    sample = 'rejected'
    const input = readSample()
    if ('problems' in input) problems = [...problems, ...input.problems]
    else {
      const rendered = result.render(input.data, { eventLocations })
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
  const snapshot = {profile, diagnostics, ...inspectControls(source, file, profile, result.actions, symbols, schema, sample, scripts)}
  if (view) captureSample(snapshot, view, eventLocations)
  return snapshot
}
