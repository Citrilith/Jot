#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { isMainThread, workerData, parentPort } from 'node:worker_threads'
import { compile } from './compiler/index'
import { serve } from './cli/serve'
import { runLocal } from './cli/local'
import { createProject, doctor } from './cli/kit'
import { runDev } from './cli/dev'
import { runFormat } from './cli/format'
import { runMigration } from './cli/migrate'
import { readDataFile } from './cli/v05'
import { checkProjectFile, compileProjectFile, resolveProject, ProjectError } from './project'
import { formatDiagnostic } from './v05/diagnostics'
import { irToDart } from './v05/dart'

function printHelp(): void {
  console.log(`Jot 0.6 preview · jotlang

Usage:
  jotlang init <directory> [--template app|components|blank | --example <name>]
                                             Start a local Jot project
  jotlang init --list                         List runnable examples
  jotlang dev <input.jot> [--port <n>] [--offline]   Live local preview
  jotlang doctor [--json]                      Check installed Rust support
  jotlang compile <input.jot> [options]
  jotlang build <input.jot> [--target native|library|static|wasm|web|rust|all|ios|ios-sim|android|mac-app|ios-sim-app]
                         [--out-dir <path>] [--arch <cpu>] [--app-name <name>] [--release] [--offline] [--persist] [--skeletons]
  jotlang check <input.jot> [--data <file.json|file.jd> | --template] [--json]
  jotlang migrate [path] --from 0.5 --to 0.6 [--remote] [--write] [--json]
  jotlang fmt <input.jot> [--edition 0.6] [--check | --write]
  jotlang info <input.jot>              Show edition, profile and project settings
  jotlang serve <input.jot> [options]   (alias: server)

compile options:
  -o, --output <file>   Write the result to this file (default: stdout)
  -t, --target <name>   html (legacy default), ir or flutter-dart (IR 0.5)
  --ir-version <v>      Choose 0.5 or the 0.6 preview independently of source
  --data <file.json|file.jd>    Render with this data: references, {expressions},
                        loops and conditions are resolved (ir and flutter-dart)

compile and check:
  --edition <v>         Select 0.5 or 0.6. Existing projects default to 0.5.
  --profile <name>      document, template or local
  --strict              Require known input types and action signatures (0.6)

check:
  Check .jot screens, .jots modules, .joss sheets or .jd data.
  Reports diagnostics and exits with 1 when there are errors.
  --data <file.json|file.jd>    Check the document rendered with this data
  --template            Check a server template without data
  --json                Print diagnostics as a JSON array on stdout

A jotkit.jd project pins its edition. Existing jotkit.json projects are supported.
Use one manifest per directory. A nested jot.config.json can set
the profile. Breakpoints still come from jotl.config.jot.

migrate:
  Preview a file or project directory. --remote confirms the five legacy
  remote actions. --profile template selects the profile for an unpinned
  project. --write applies a clean project migration and pins its edition.

fmt:
  Format 0.6 markup to stdout by default. Use --check in CI and
  --write to replace the original file after successful parsing.

dev options:
  --port <n>            Loopback port (default 3848, 0 picks a free port)
  -o, --out-dir <path>  Temporary build location (default build/.dev-<name>)
  --offline             Use installed Rust dependencies
  --skeletons           Preview automatic loading layouts inside local resource boundaries

serve options:
  --host <addr>         Bind address (default: 127.0.0.1)
  --port <n>            Port (default: 3847)
  --open                Open the preview in your default browser

Global:
  -h, --help            Show this help

Examples:
  jotlang compile page.jot -o page.html
  jotlang compile screen.jot --target ir -o screen.ir.json
  jotlang compile screen.jot --target ir --data screen.data.json
  jotlang compile screen.jot --target flutter-dart -o lib/screen.jot.dart
  jotlang check screen.jot --json
  jotlang check screen.jot --edition 0.6 --template --strict
  jotlang compile screen.jot --edition 0.6 --data data.json --ir-version 0.5
  jotlang serve page.jot --open
`)
}

function main(): void {
  if (!isMainThread && workerData?.operation === 'jotkit:preview') {
    runLocal(workerData.args, true, file => parentPort?.postMessage({ file }))
    return
  }
  const argv = process.argv.slice(2)
  if (argv.length === 0 || argv[0] === '-h' || argv[0] === '--help') {
    printHelp()
    process.exit(argv.length === 0 ? 1 : 0)
  }

  const command = argv[0]
  if (command === 'init') {
    createProject(argv.slice(1))
    return
  }
  if (command === 'doctor') {
    doctor(argv.slice(1))
    return
  }
  if (command === 'migrate') {
    runMigration(argv.slice(1))
    return
  }
  if (command === 'fmt' || command === 'format') {
    runFormat(argv.slice(1))
    return
  }
  if (command === 'dev') {
    runDev(argv.slice(1))
    return
  }
  if (command === 'build') {
    runLocal(argv.slice(1))
    return
  }
  if (command === 'serve' || command === 'server') {
    runServe(argv.slice(1))
    return
  }
  if (command !== 'compile' && command !== 'check' && command !== 'info') throw new Error(`Unknown command: ${command}`)

  const { values, positionals } = parseArgs({
    args: argv.slice(1),
    allowPositionals: true,
    options: {
      edition: { type: 'string' }, profile: { type: 'string' }, strict: { type: 'boolean' },
      data: { type: 'string' }, template: { type: 'boolean' }, json: { type: 'boolean' },
      'ir-version': { type: 'string' }, target: { type: 'string', short: 't' },
      output: { type: 'string', short: 'o' },
    },
  })
  const [path] = positionals
  if (!path || positionals.length !== 1) throw new Error('Provide exactly one input file.')
  const { edition, profile, strict, template } = values
  if (edition !== undefined && edition !== '0.5' && edition !== '0.6') throw new Error('Choose --edition 0.5 or 0.6.')
  if (profile !== undefined && profile !== 'document' && profile !== 'template' && profile !== 'local') {
    throw new Error('Choose --profile document, template or local.')
  }
  const version = values['ir-version']
  if (version !== undefined && version !== '0.5' && version !== '0.6') throw new Error('Choose --ir-version 0.5 or 0.6.')
  if (command !== 'compile' && (values.target || values.output)) throw new Error('--target and --output apply to compile.')
  if (command !== 'check' && (values.json || template)) throw new Error('--template and --json apply to check.')
  if (template && profile && profile !== 'template') throw new Error('--template conflicts with the selected profile.')
  const overrides = { edition, profile, strict, template, targetIR: version } as const
  if (command === 'check') {
    const result = checkProjectFile(path, { ...overrides, dataFile: values.data })
    if (values.json) process.stdout.write(JSON.stringify(result.diagnostics, null, 2) + '\n')
    else if (result.diagnostics.length === 0) console.log(`${path}: no problems`)
    else for (const d of result.diagnostics) console.error(formatDiagnostic(d, path))
    if (result.diagnostics.some(d => d.severity === 'error')) process.exitCode = 1
    return
  }
  const data = values.data === undefined ? undefined : readDataFile(values.data)
  const settings = { ...overrides, data }
  const project = resolveProject(path, settings)
  if (command === 'info') {
    process.stdout.write(JSON.stringify(project, null, 2) + '\n')
    return
  }

  const target = values.target ?? (project.manifest || edition || version || profile || strict ? 'ir' : 'html')
  let output: string
  if (target === 'html') {
    if (data !== undefined || version || edition || profile || strict || project.edition === '0.6') {
      throw new Error('HTML is the legacy compiler. Use --target ir for versioned Jot.')
    }
    output = compile(readFileSync(resolve(path), 'utf8'))
  } else if (target === 'ir' || target === 'flutter-dart') {
    if (target === 'flutter-dart' && version === '0.6') throw new Error('The Flutter wrapper requires IR 0.5.')
    const result = compileProjectFile(path, { ...settings, project, targetIR: target === 'flutter-dart' ? '0.5' : version })
    for (const d of result.diagnostics) console.error(formatDiagnostic(d, path))
    if (!result.ir) { process.exitCode = 1; return }
    if (target === 'flutter-dart') {
      if (result.ir.jotl !== '0.5') throw new Error('Flutter requires a compatible IR 0.5 document.')
      output = irToDart({ ...result.ir, jotl: result.ir.jotl }, { sourceName: path, dataName: values.data })
    } else output = JSON.stringify(result.ir, null, 2) + '\n'
  } else {
    throw new Error(`Unknown target: ${target} (expected html, ir or flutter-dart)`)
  }
  if (values.output) {
    if (resolve(values.output) === resolve(path)) throw new Error('Choose an output path different from the source.')
    writeFileSync(resolve(values.output), output, 'utf8')
  } else process.stdout.write(output.endsWith('\n') ? output : output + '\n')
}

function runServe(args: string[]): void {
  const inputPath = args[0]
  if (!inputPath) {
    console.error('Missing input file for serve.')
    printHelp()
    process.exit(1)
  }

  let host = '127.0.0.1'
  let port = 3847
  let open = false

  for (let i = 1; i < args.length; i += 1) {
    const arg = args[i] ?? ''
    if (arg === '--host') {
      host = args[i + 1] ?? host
      i += 1
      continue
    }
    if (arg === '--port') {
      const raw = args[i + 1]
      if (raw === undefined) {
        console.error('Missing value for --port')
        process.exit(1)
      }
      const parsed = Number(raw)
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
        console.error('Invalid --port')
        process.exit(1)
      }
      port = parsed
      i += 1
      continue
    }
    if (arg === '--open') {
      open = true
      continue
    }
    if (arg === '-h' || arg === '--help') {
      printHelp()
      process.exit(0)
    }
    if (arg.startsWith('-')) {
      console.error(`Unknown option: ${arg}`)
      process.exit(1)
    }
  }

  serve(inputPath, { host, port, open })
}

try { main() } catch (error) {
  const message = error instanceof Error ? error.message : String(error)
  console.error(error instanceof ProjectError ? error.file + ': ' + message : message)
  process.exitCode = 1
}
