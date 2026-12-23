/** A repeated identity invalidates the entire group, including a unique
 * counterpart on the other side. Never break ties by order or binding. */
export function pairByIdentity<T>(before: T[], after: T[], identity: (item: T) => string | undefined) {
  const groups = new Map<string, { before: T[]; after: T[] }>()
  const unmatched: { side: 'before' | 'after'; item: T; reason: 'unidentified' | 'ambiguous' }[] = []
  const pairs: { before?: T; after?: T }[] = []
  for (const side of ['before', 'after'] as const) {
    for (const item of side === 'before' ? before : after) {
      const key = identity(item)
      if (key === undefined) {
        unmatched.push({side, item, reason: 'unidentified'})
        continue
      }
      let group = groups.get(key)
      if (!group) groups.set(key, group = {before: [], after: []})
      group[side].push(item)
    }
  }
  for (const group of groups.values()) {
    if (group.before.length > 1 || group.after.length > 1) {
      for (const side of ['before', 'after'] as const) {
        for (const item of group[side]) unmatched.push({side, item, reason: 'ambiguous'})
      }
    } else pairs.push({ before: group.before[0], after: group.after[0] })
  }
  return { pairs, unmatched }
}
