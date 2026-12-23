import type { BehaviorSnapshot, BehaviorReport, BehaviorChange, Control } from './behavior'
import type { RenderedComparison } from './instances'

const titles: Record<BehaviorChange['kind'], string> = {
  action: 'Action changed', arguments: 'Arguments changed', label: 'Label changed',
  dependency: 'Dependency changed', binding: 'Binding changed', implementation: 'Implementation changed',
  added: 'Event added', removed: 'Event removed',
}

// Source text and file names may contain terminal escapes or directional overrides.
export function printable(line: string) {
  return line.replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu,
    c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))
}

function where({ file, line, column }: { file:string; line:number; column:number }) {
  return `${file}:${line}:${column}`
}

function describe(side: string, control: Control, kind: BehaviorChange['kind']) {
  const { location, label, tag, accessibleName, target, event, resolution, writes } = control
  const name = label ? JSON.stringify(label) : tag
  const aria = accessibleName && accessibleName !== label ? ` (accessible name ${JSON.stringify(accessibleName)})` : ''
  const args = control.arguments.map(a => `${a.source}: ${a.type}`).join(', ')
  const details: string[] = [resolution]
  if (kind === 'implementation' && control.declaration) details.push('declared at ' + where(control.declaration))
  if (control.bindings.length) details.push('reads ' + control.bindings.join(', '))
  if (writes.length) details.push('may write ' + writes.join(', '))
  for (const dep of [control, ...(control.dependencies ?? [])]) {
    if (dep.service) details.push(dep.service.effect + ' ' + dep.service.operation + ' (' + dep.service.resource + ')')
  }
  if (resolution !== 'local' || !control.declaration) details.push('effects unknown')
  return `  ${side}  ${where(location)}  ${name}${aria}  on.${event} → @${target}(${args})  ·  ${details.join(' · ')}`
}

function evidence(screen: BehaviorSnapshot) {
  if (!screen.coverage) return 'Inspection unavailable. Fix the reported errors and try again.'
  if (screen.profile === 'local') return 'Local types checked. Live inputs and host effects unverified.'
  switch (screen.coverage.sample) {
    case 'checked': return 'Template rendered with the supplied sample. Host effects unverified.'
    case 'rejected': return 'Sample rejected. Input values unverified.'
    case 'none': return 'Source checked without sample data. Input values unverified.'
  }
}

export function formatInspection(screen: BehaviorSnapshot) {
  const lines = [`Jot inspection  ·  ${screen.profile}`, evidence(screen)]
  for (const d of screen.diagnostics) lines.push(`${where(d)}  ${d.severity}  ${d.code}`)
  if (screen.coverage) {
    const {inputs, handlers} = screen.coverage
    lines.push('', `Inputs and state (${inputs.length})`)
    for (const input of inputs) {
      lines.push(`  &${input.name}: ${input.type}  ·  ${input.kind} · ${input.origin} · ${input.value}`)
    }
    lines.push('', `Event handlers (${handlers.length})`)
    for (const handler of handlers) {
      const params = handler.parameters?.join(', ') ?? '…'
      const sites = handler.uses.map(s => s.line + ':' + s.column).join(', ')
      lines.push(`  @${handler.name}(${params})  ·  ${handler.resolution} · ${handler.origin} · ${sites}`)
    }
  }
  if (screen.services?.length) {
    lines.push('', `Linked service operations (${screen.services.length})`)
    for (const use of screen.services) lines.push(`  ${use.effect} ${use.operation} · ${use.lifetime} · ${use.resource}`)
  }
  const controls = screen.controls.filter(c => c.dependencies?.length || c.service)
  if (controls.length) {
    lines.push('', 'Control dependencies')
    for (const control of controls) {
      const names = control.dependencies?.map(d => d.name) ?? []
      if (control.service) names.push(control.service.operation)
      lines.push(`  ${where(control.location)}  @${control.target} → ${names.join(', ')}`)
    }
  }
  return lines.map(printable).join('\n')
}

function renderedLines({matched, retargetedRows, changes, unmatched}: RenderedComparison) {
  const rows = retargetedRows === 1 ? 'row' : 'rows'
  const lines = ['', `Rendered controls  ·  ${matched} matched · ${retargetedRows} keyed ${rows} changed action or arguments`]
  for (const {kinds, before, after} of changes.slice(0, 12)) {
    const site = after ?? before
    if (!site) continue
    const at = site.location
    const row = site.rows.length ? 'row ' + site.rows.join('.') + ' · ' : ''
    const source = at ? ` at ${at.line}:${at.column}` : ''
    lines.push(`  ${row}${site.tag} on.${site.event}${source} · ${kinds.join(', ')}`)
  }
  if (changes.length > 12) lines.push(`  ${changes.length-12} more changes. Use --json for all rows.`)
  if (unmatched.length) lines.push(`  ${unmatched.length} unmatched rendered sites across both samples.`)
  return lines
}

export function formatReview(report: BehaviorReport) {
  const { before, after, changes, matched, unmatched } = report
  const lines = [`Jot behavior review  ·  ${before.profile} → ${after.profile}`]
  if (evidence(before) === evidence(after)) lines.push(evidence(before))
  else lines.push('Before  ' + evidence(before), 'After   ' + evidence(after))
  for (const side of ['before', 'after'] as const) {
    for (const diagnostic of report[side].diagnostics) {
      lines.push(`${side}  ${where(diagnostic)}  ${diagnostic.severity}  ${diagnostic.code}`)
    }
  }
  if (report.status === 'invalid') {
    lines.push('Review unavailable. Fix the reported errors and compare again.')
  } else {
    lines.push(`Matched ${matched} event ${matched === 1 ? 'site' : 'sites'}  ·  ${before.controls.length} before, ${after.controls.length} after`)
    if (!changes.length) {
      lines.push(!matched ? 'No controls could be matched.'
        : report.rendered ? 'Matched source bindings are unchanged.' : 'No changes among matched controls.')
    }
    for (const { kind, before, after, dependencies } of changes) {
      lines.push('', titles[kind] ?? kind)
      for (const dependency of dependencies ?? []) {
        lines.push(`  ${dependency.kind} ${dependency.name} at ${where(dependency.location)}`)
      }
      if (before) lines.push(describe('Before', before, kind))
      if (after) lines.push(describe('After ', after, kind))
      if (!before || !after) continue
      if (kind === 'binding' && before.accessibleName === after.accessibleName &&
          JSON.stringify(before.bindings) === JSON.stringify(after.bindings)) {
        lines.push('  Same references. Expression details hidden.')
      }
      if (kind === 'arguments' && JSON.stringify(before.arguments) === JSON.stringify(after.arguments)) {
        lines.push('  Literal or expression details hidden.')
      }
      if (kind === 'label' && before.label === after.label) {
        lines.push('  Label expression changed. Expression details hidden.')
      }
    }
    if (unmatched.length) {
      const counts = { unidentified: 0, ambiguous: 0 }
      for (const { reason } of unmatched) counts[reason]++
      const summary = Object.entries(counts).filter(([, n]) => n).map(([reason, n]) => `${n} ${reason}`)
      lines.push('', `Unmatched event sites across both files  ·  ${summary.join(', ')}. Use --json for locations.`)
    }
    if (report.rendered) lines.push(...renderedLines(report.rendered))
  }
  return lines.map(printable).join('\n')
}
