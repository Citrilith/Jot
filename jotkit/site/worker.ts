import { playable } from './program'
import { compileExample } from '../../packages/compiler/src/jotscript'

// This worker has no import resolver, project files or host actions. An edit
// is parsed and checked as Jot data. Source is never run as JavaScript.
self.onmessage = ({ data: { id, text } }) => {
  try {
    const { program, diagnostics } = compileExample(text)
    postMessage({ id, program:playable(program), diagnostics })
  } catch (error) {
    const message = error instanceof RangeError ? 'This example is too deeply nested.' : 'Could not check this example. Simplify the last edit.'
    postMessage({ id, diagnostics: [{ line: 1, column: 1, severity: 'error', message }] })
  }
}
