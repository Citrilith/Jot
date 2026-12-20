// Theme metadata colors the whole screen. The optional accent rule shows
// how the same palette reaches a public control part. Never take ownership
// of an edited rule, a combined metadata line or duplicate declarations.
const themes = {
  ocean:'bg=brand color=onBrand borderColor=brand radius=lg',
  juniper:'bg=brand color=onBrand borderColor=accent radius=sm',
  sunset:'bg=brand color=onBrand borderColor=brand radius=xl',
  iris:'bg=brand color=onBrand borderColor=brand radius=md',
  graphite:'bg=brand color=onBrand borderColor=brand radius=xs',
}
const accent = /^[ \t]*\.accent[ \t]+\[([^\]\r\n]*)\][ \t]*$/gm
const marker = /^>> meta \[theme=([a-z]+)\]\r?\n(?:\r?\n)?/
const authored = /^[ \t]*>>[ \t]+meta\b[^\n]*\btheme[ \t]*=/m

export function appearance(original,text,name) {
  const luma = [...original.matchAll(accent)][0]?.[1]
  const matches = [...text.matchAll(accent)]
  // Keep structural surfaces quiet. The selected tab, expanded question
  // and destructive action use their own semantic fills in each palette.
  const structural = /^\s*> (?:tabs|accordion|disclosure|dialog|breadcrumbs)\b/m.test(original)
  const options = structural
    ? Object.fromEntries(['luma', ...Object.keys(themes)].map(id => [id,luma]))
    : { luma, ...themes }
  if (!luma || matches.length !== 1) return { key:'custom' }
  const [line] = matches
  const source = line[1]
  const start = line.index + line[0].indexOf('[')+1
  const header = text.match(marker)
  const offset = header?.[0].length || 0
  const variant = header?.[1] ?? 'luma'
  const selection = [start,source.length]
  if (authored.test(text.slice(offset)) || !Object.hasOwn(options,variant) || start < offset) return { key:'custom',selection }
  const key = options[variant] === source ? variant : 'custom'
  if (!Object.hasOwn(options,name) || key === 'custom') return { key,selection }
  const prefix = name === 'luma' ? '' : '>> meta [theme='+name+']\n\n'
  const replacement = options[name]
  return { key, selection:[start-offset+prefix.length,replacement.length],
    text:prefix+text.slice(offset,start)+replacement+text.slice(start+source.length) }
}
