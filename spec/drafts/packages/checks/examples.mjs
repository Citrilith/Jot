// Small, pure oracles for the published examples. No package discovery, I/O or code loading.
// Each oracle covers only the data shapes in its companion fixture.
export function plan(ports, scenario) {
  const chosen = [], fallbacks = [], tools = new Set()
  const fail = (error, at) => ({ error, at, tools: [] })
  for (const key of scenario.imports) {
    const port = ports[key]
    const providers = port.providers.slice()
    const duplicate = providers.find(p => p.id === scenario.duplicate)
    if (duplicate) providers.push({ ...duplicate, id: 'duplicate' })
    const exact = providers.filter(p => p.target === scenario.target)
    const candidates = exact.length ? exact : providers.filter(p => p.target === '*')
    if (candidates.length > 1) return fail('package-provider-conflict', key)
    let provider = candidates[0]
    if (!provider && port.fallback && scenario.omitFallback !== key) {
      provider = port.fallback
      fallbacks.push(key)
    }
    if (!provider) return fail('package-target-unsupported', key)
    if (provider.contract !== port.contract || scenario.incompatible === provider.id) {
      return fail('package-contract-mismatch', key)
    }
    if (scenario.deny === provider.id) return fail('package-tool-policy', key)
    chosen.push(provider.id)
    for (const tool of provider.tools) tools.add(tool)
  }
  return { selected: chosen, fallbacks, tools: [...tools].sort() }
}

// Inputs are complete versions. A prerelease is a candidate only for an exact pin.
export function accepts(requirement, version) {
  if (!['~', '^'].includes(requirement[0])) return requirement === version
  const floor = requirement.slice(1)
  if (floor.includes('-') || version.includes('-')) return false
  const low = floor.split('.').map(BigInt)
  const high = version.split('.').map(BigInt)
  const first = low.findIndex((x, i) => x !== high[i])
  if (first < 0) return true
  if (high[first] < low[first]) return false
  const fixed = requirement[0] === '~' ? 2 : low[0] ? 1 : low[1] ? 2 : 3
  return first >= fixed
}

// Enumerate the tiny, fixed calendar → dates graph. Only stable releases are ranged.
// The order of candidates cannot depend on insertion order in the catalog.
export function calendarPlan(fixture, scenario) {
  const { catalog, manifest, locked, yanked } = fixture
  const { operation, additionalRequirement } = scenario
  const latest = (name, constraints, keep) => {
    const versions = Object.keys(catalog[name]).filter(version =>
      constraints.every(req => accepts(req, version)) &&
      (!yanked.includes(name + '@' + version) || keep && locked[name] === version))
    versions.sort((a, b) => {
      const aa = a.split('.').map(BigInt), bb = b.split('.').map(BigInt)
      for (let i = 0; i < 3; i++) if (aa[i] !== bb[i]) return aa[i] < bb[i] ? 1 : -1
      return 0
    })
    if (keep && versions.includes(locked[name])) {
      return [locked[name], ...versions.filter(v => v !== locked[name])]
    }
    return versions
  }
  const all = operation === 'update --all'
  const exact = operation.split(' --to ')[1]
  const constraints = [manifest.calendar, ...(exact ? [exact] : [])]
  const icons = latest('icons', [manifest.icons], !all)[0]
  for (const calendar of latest('calendar', constraints, operation === 'install')) {
    const needs = [catalog.calendar[calendar].dates, additionalRequirement?.dates].filter(Boolean)
    const dates = latest('dates', needs, !all)[0]
    if (dates && icons) return { calendar, dates, icons }
  }
  return { error: 'package-version-conflict' }
}
