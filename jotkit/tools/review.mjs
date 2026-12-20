// Compare two saved 0.6 screens without running either application.
import { parseArgs } from 'node:util'

const usage = 'Usage: node jotkit/tools/review.mjs before/main.jot after/main.jot [--json]'
const requirements = 'Use Jot 0.6 with the local or template profile in each jotkit.jd or jotkit.json.'
const help = `${usage}

${requirements}
The report compares event bindings in source. It cannot verify runtime data or host behavior.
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

function format(report) {
  const { before, after, changes, matched, unmatched } = report
  const lines = [`Jot behavior review  ·  ${before.profile} → ${after.profile}`]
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
      lines.push(matched ? 'No changes among matched controls.' : 'No controls could be matched.')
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
  }
  return lines.map(printable).join('\n')
}

async function main() {
  let args
  try {
    args = parseArgs({ allowPositionals: true, options: {
      json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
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
  if (positionals.length !== 2) {
    console.error(usage)
    return 2
  }
  const tools = await import('../../packages/compiler/dist/project.js').catch(() => null)
  if (!tools?.reviewProjectFile || !tools.compareBehavior) {
    console.error('Build the review tools with npm run build --workspace jotlang.')
    return 1
  }
  try {
    const report = tools.compareBehavior(tools.reviewProjectFile(positionals[0]), tools.reviewProjectFile(positionals[1]))
    console.log(values.json ? printable(JSON.stringify(report)) : format(report))
    return report.status === 'invalid' ? 1 : 0
  } catch {
    // Filesystem errors can contain absolute paths or fragments of private manifests.
    console.error('Review unavailable. Check both .jot files. ' + requirements)
    return 1
  }
}

process.exitCode = await main()
