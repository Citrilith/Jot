// Compare two saved 0.6 screens without running either application.
import { parseArgs } from 'node:util'

const usage = `Usage: node jotkit/tools/review.mjs before/main.jot after/main.jot [--data sample.jd | --before-data old.jd --after-data new.jd] [--json]
       node jotkit/tools/review.mjs --inspect main.jot [--data sample.jd] [--json]`
const requirements = 'Use Jot 0.6 with the local or template profile in each jotkit.jd or jotkit.json.'
const help = `${usage}

${requirements}
Use --inspect to list input types and handler signatures for one screen.
Supply a JD or JSON template sample with --data. Host code is never run.
A valid comparison exits 0 even when behavior changes. Check failures exit 1.
Use --json for the full control inventory and unmatched locations.`

const titles = {
  action: 'Action changed', arguments: 'Arguments changed', label: 'Label changed',
  binding: 'Binding changed', implementation: 'Implementation changed',
  added: 'Event added', removed: 'Event removed',
}

// Source text and file names may contain terminal escapes or directional overrides.
function printable(line) {
  return line.replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu,
    c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))
}

function where({ file, line, column }) {
  return `${file}:${line}:${column}`
}

function describe(side, control, kind) {
  const { location, label, tag, accessibleName, target, event, resolution, writes } = control
  const name = label ? JSON.stringify(label) : tag
  const aria = accessibleName && accessibleName !== label ? ` (accessible name ${JSON.stringify(accessibleName)})` : ''
  const args = control.arguments.map(a => `${a.source}: ${a.type}`).join(', ')
  const details = [resolution]
  if (kind === 'implementation' && control.declaration) details.push('declared at ' + where(control.declaration))
  if (control.bindings.length) details.push('reads ' + control.bindings.join(', '))
  if (writes.length) details.push('may write ' + writes.join(', '))
  if (resolution !== 'local' || !control.declaration) details.push('effects unknown')
  return `  ${side}  ${where(location)}  ${name}${aria}  on.${event} → @${target}(${args})  ·  ${details.join(' · ')}`
}

function evidence(screen) {
  if (!screen.coverage) return 'Inspection unavailable. Fix the reported errors and try again.'
  if (screen.profile === 'local') return 'Local types checked. Live inputs and host effects unverified.'
  switch (screen.coverage.sample) {
    case 'checked': return 'Template rendered with the supplied sample. Host effects unverified.'
    case 'rejected': return 'Sample rejected. Input values unverified.'
    case 'none': return 'Source checked without sample data. Input values unverified.'
  }
}

function inspect(screen) {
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
  return lines.map(printable).join('\n')
}

function renderedLines({matched, retargetedRows, changes, unmatched}) {
  const rows = retargetedRows === 1 ? 'row' : 'rows'
  const lines = ['', `Rendered controls  ·  ${matched} matched · ${retargetedRows} keyed ${rows} changed action or arguments`]
  for (const {kinds, before, after} of changes.slice(0, 12)) {
    const site = after ?? before
    const at = site.location
    const row = site.rows.length ? 'row ' + site.rows.join('.') + ' · ' : ''
    const source = at ? ` at ${at.line}:${at.column}` : ''
    lines.push(`  ${row}${site.tag} on.${site.event}${source} · ${kinds.join(', ')}`)
  }
  if (changes.length > 12) lines.push(`  ${changes.length-12} more changes. Use --json for all rows.`)
  if (unmatched.length) lines.push(`  ${unmatched.length} unmatched rendered sites across both samples.`)
  return lines
}

function format(report) {
  const { before, after, changes, matched, unmatched } = report
  const lines = [`Jot behavior review  ·  ${before.profile} → ${after.profile}`]
  if (evidence(before) === evidence(after)) lines.push(evidence(before))
  else lines.push('Before  ' + evidence(before), 'After   ' + evidence(after))
  for (const side of ['before', 'after']) {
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
    for (const { kind, before, after } of changes) {
      lines.push('', titles[kind] ?? kind)
      if (before) lines.push(describe('Before', before, kind))
      if (after) lines.push(describe('After ', after, kind))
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

async function main() {
  let args
  try {
    args = parseArgs({ allowPositionals: true, options: {
      json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
      inspect: { type: 'boolean' }, data: { type: 'string' },
      'before-data': { type: 'string' }, 'after-data': { type: 'string' },
    } })
  } catch {
    console.error(usage)
    return 2
  }
  const { values, positionals } = args
  if (values.help) {
    console.log(help)
    return 0
  }
  const split = values['before-data'] !== undefined || values['after-data'] !== undefined
  if (positionals.length !== (values.inspect ? 1 : 2) ||
      (split && (values.inspect || values.data !== undefined || !values['before-data'] || !values['after-data']))) {
    console.error(usage)
    return 2
  }
  const tools = await import('../../packages/compiler/dist/project.js').catch(() => null)
  if (!tools?.reviewProjectFile || !tools.compareBehavior) {
    console.error('Build the review tools with npm run build --workspace jotlang.')
    return 1
  }
  try {
    const read = (file, dataFile = values.data) => tools.reviewProjectFile(file, {dataFile})
    if (values.inspect) {
      const screen = read(positionals[0])
      console.log(values.json ? printable(JSON.stringify({ version: 1, ...screen })) : inspect(screen))
      return screen.diagnostics.some(d => d.severity === 'error') ? 1 : 0
    }
    const report = tools.compareBehavior(read(positionals[0], values['before-data']), read(positionals[1], values['after-data']))
    console.log(values.json ? printable(JSON.stringify(report)) : format(report))
    return report.status === 'invalid' ? 1 : 0
  } catch {
    // Filesystem errors can contain absolute paths or fragments of private manifests.
    console.error('Review unavailable. Check the .jot paths. ' + requirements +
      (values.data !== undefined || split ? ' Use sample data only with templates.' : ''))
    return 1
  }
}

process.exitCode = await main()
