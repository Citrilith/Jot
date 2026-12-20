// The checked gallery model owns the layout choices. An entry describes
// one exact replacement in the starter, never a search through user edits.
export function exampleSource(source, layouts, owner, id) {
  const choices = layouts.filter(v => v.owner === owner)
  if (!choices.length || choices[0].id === id) return source
  const chosen = choices.find(v => v.id === id)
  const initial = choices[0].code
  if (!chosen || !initial || source.split(initial).length !== 2) throw Error('Missing layout for '+owner)
  return source.replace(initial, () => chosen.code)
}

export function selection(model) {
  const options = model.layouts.filter(v => v.owner === model.selected)
  const key = options.find(o => o.active)?.id ?? ''
  const slug = key && key !== options[0]?.id ? model.selected+'/'+key : model.selected
  return { key, slug }
}
