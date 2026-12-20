// Compare two saved 0.6 screens without running either application.
import { basename } from 'node:path'
import { parseArgs } from 'node:util'

const usage = `Usage: node jotkit/tools/review.mjs before/main.jot after/main.jot [--data sample.jd | --before-data old.jd --after-data new.jd] [--json]
       node jotkit/tools/review.mjs before.jd after.jd [--json]
       node jotkit/tools/review.mjs --inspect main.jot [--data sample.jd] [--json]`
const requirements = 'Use Jot 0.6 with the local or template profile in each jotkit.jd or jotkit.json.'
const help = `${usage}

${requirements}
Use --inspect to list input types and handler signatures for one screen.
Supply a JD or JSON template sample with --data. Host code is never run.
A valid comparison exits 0 even when behavior changes. Check failures exit 1.
Use --json for the full control inventory and unmatched locations.
Use --fail-on-change to fail on edits. Use --require-complete to fail on unmatched sites.`

async function main() {
  let args
  try {
    args = parseArgs({ allowPositionals: true, options: {
      json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
      'fail-on-change': { type:'boolean' }, 'require-complete': { type:'boolean' },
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
  if ((values.inspect && (values['fail-on-change'] || values['require-complete'])) || positionals.length !== (values.inspect ? 1 : 2) ||
      (split && (values.inspect || values.data !== undefined || !values['before-data'] || !values['after-data']))) {
    console.error(usage)
    return 2
  }
  const jd = positionals.some(file => file.endsWith('.jd'))
  if (jd && (values['require-complete'] || values.inspect || split || values.data !== undefined ||
      positionals.some(file => !file.endsWith('.jd') || basename(file) === 'jotkit.jd'))) {
    console.error(usage)
    return 2
  }
  const tools = await import('../../packages/compiler/dist/project.js').catch(() => null)
  if (!tools?.reviewProjectFile || !tools.compareBehavior || !tools.formatReview) {
    console.error('Build the review tools with npm run build --workspace jotlang.')
    return 1
  }
  try {
    if (jd) {
      const report = tools.reviewDataFiles(...positionals)
      console.log(values.json ? tools.printable(JSON.stringify(report)) : tools.formatDataReview(report))
      return report.status === 'invalid' || (values['fail-on-change'] && report.changes.length) ? 1 : 0
    }
    const read = (file, dataFile = values.data) => tools.reviewProjectFile(file, {dataFile})
    if (values.inspect) {
      const screen = read(positionals[0])
      console.log(values.json ? tools.printable(JSON.stringify({ version: 1, ...screen })) : tools.formatInspection(screen))
      return screen.diagnostics.some(d => d.severity === 'error') ? 1 : 0
    }
    const report = tools.compareBehavior(read(positionals[0], values['before-data']), read(positionals[1], values['after-data']))
    console.log(values.json ? tools.printable(JSON.stringify(report)) : tools.formatReview(report))
    const changed = report.changes.length > 0 || !!report.rendered?.changes.length
    return report.status === 'invalid' || (values['fail-on-change'] && changed) ||
      (values['require-complete'] && report.status === 'partial') ? 1 : 0
  } catch {
    if (jd) {
      console.error('Review unavailable. Check the JD paths and imports.')
      return 1
    }
    // Filesystem errors can contain absolute paths or fragments of private manifests.
    console.error('Review unavailable. Check the .jot paths. ' + requirements +
      (values.data !== undefined || split ? ' Use sample data only with templates.' : ''))
    return 1
  }
}

process.exitCode = await main()
