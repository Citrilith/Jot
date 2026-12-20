/** JotKit project settings shared by the Node host and the embedded compiler. */
import { parseJotManifest } from './jotdata'

export const manifestNames = ['jotkit.jd', 'jotkit.json'] as const

/** JSON.parse keeps only the last property. Scan the validated JSON for repeated
 * decoded keys. Only a property name can precede a colon in valid JSON. */
function uniqueKeys(text: string) {
  const objects: Set<string>[] = []
  for (const token of text.matchAll(/"(?:[^"\\]|\\.)*"|[{}]/g)) {
    if (token[0] === '{') objects.push(new Set())
    else if (token[0] === '}') objects.pop()
    else {
      const i = token.index!
      let end = i + token[0].length
      while (end < text.length && /\s/.test(text[end]!)) end++
      if (text[end] !== ':') continue
      const key: string = JSON.parse(token[0])
      const current = objects[objects.length - 1]!
      if (current.has(key)) {
        const line = text.slice(0, i).split(/\r\n?|\n/).length
        throw new Error(`Duplicate key ${token[0]} in jotkit.json on line ${line}.`)
      }
      current.add(key)
    }
  }
}

export function parseProjectManifest(source: string, filename: string): Record<string, unknown> {
  const text = source.replace(/^\uFEFF/, '')
  if (filename.endsWith('.jd')) return parseJotManifest(text)
  const value = JSON.parse(text)
  if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error('Expected a JSON object.')
  uniqueKeys(text)
  return value
}

/** Only for new projects. Changes to existing files preserve their format. */
export function starterManifest(profile: string, options: { appId?: string; webPreset?: string; strict?: boolean } = {}) {
  const lines = ['>> jotkit', '  edition: "0.6"', '  profile: ' + profile]
  if (options.strict !== undefined) lines.push('  strict: ' + options.strict)
  if (options.appId) lines.push('  appId: ' + JSON.stringify(options.appId))
  if (options.webPreset) lines.push('  webPreset: ' + JSON.stringify(options.webPreset))
  return lines.join('\n') + '\n'
}
