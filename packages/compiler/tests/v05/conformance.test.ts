/**
 * Conformance corpus (conformance/cases): each `NNN-name.jot` has either
 * `NNN-name.ir.json` (valid input) or `NNN-name.diagnostics.json` (invalid input).
 * An optional `NNN-name.config.jot` is passed as the project config, and an
 * optional `NNN-name.data.json` renders the document with that data (D37).
 * The Flutter suite renders the same `.ir.json` files.
 *
 * Regenerate expectations after an intended change with:
 *   JOTL_UPDATE=1 npx vitest run tests/v05/conformance.test.ts
 */
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { compileToIR } from '../../src/v05/index'

const dir = resolve(__dirname, '../../../../conformance/cases')
const update = process.env.JOTL_UPDATE === '1'
const cases = readdirSync(dir)
  .filter((f) => f.endsWith('.jot') && !f.endsWith('.config.jot'))
  .map((f) => f.slice(0, -4))
  .sort()

describe('v0.5 conformance', () => {
  it('has cases', () => {
    expect(cases.length).toBeGreaterThan(0)
  })

  for (const name of cases) {
    it(name, () => {
      const source = readFileSync(join(dir, `${name}.jot`), 'utf8')
      const configPath = join(dir, `${name}.config.jot`)
      const dataPath = join(dir, `${name}.data.json`)
      const result = compileToIR(source, {
        ...(existsSync(configPath) ? { projectConfig: readFileSync(configPath, 'utf8'), projectConfigPath: `${name}.config.jot` } : {}),
        ...(existsSync(dataPath) ? { data: JSON.parse(readFileSync(dataPath, 'utf8')) } : {}),
      })
      const irPath = join(dir, `${name}.ir.json`)
      const diagPath = join(dir, `${name}.diagnostics.json`)

      if (update) {
        if (result.ir) writeFileSync(irPath, JSON.stringify(result.ir, null, 2) + '\n')
        else writeFileSync(diagPath, JSON.stringify(result.diagnostics, null, 2) + '\n')
        rmSync(result.ir ? diagPath : irPath, { force: true })
        return
      }

      if (existsSync(irPath)) {
        expect(result.diagnostics.filter((d) => d.severity === 'error')).toEqual([])
        expect(result.ir).toEqual(JSON.parse(readFileSync(irPath, 'utf8')))
      } else if (existsSync(diagPath)) {
        expect(result.ir).toBeNull()
        expect(result.diagnostics).toEqual(JSON.parse(readFileSync(diagPath, 'utf8')))
      } else {
        throw new Error(`${name} has no .ir.json or .diagnostics.json expectation`)
      }
    })
  }
})
