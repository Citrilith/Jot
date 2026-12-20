// Strip compiler source locations before running an edited program.
// Inserting a theme line changes diagnostic positions but leaves actions,
// data and the identity of each control intact.
export function playable<T>(program: T): T {
  return program && JSON.parse(JSON.stringify(program, (key, value) =>
    key === 'at' && value && typeof value.line === 'number' && typeof value.endLine === 'number'
      ? undefined : value))
}
