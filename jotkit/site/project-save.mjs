// These are fingerprints of released launch.jot files. Only opt in to a
// predecessor after checking its shape. Rust still decodes the entire model.
export const boardSchema = 'jot_launch-cb3ae70f247dbd5ea842906b'
const beforeParts = 'jot_launch-039c22023449b3c301df9426'
const beforeDocComments = 'jot_launch-b463ee4f11d5879b42b07848'
const withDialog = 'jot_launch-89add4a6bd10e65e7de7b078'
const beforeValidator = 'jot_launch-bdb669f4973e8174871704a6'

// Transform an in-memory copy. The host retains the exact old bytes until
// the next user change, both for recovery and to detect another tab's edit.
export function readBoard(raw) {
  if (raw === null) return raw
  const saved = JSON.parse(raw)
  switch (saved?.schema) {
    case withDialog:
      if (typeof saved.model?.confirm !== 'boolean') return raw
      delete saved.model.confirm
      break
    case beforeValidator:
    case beforeDocComments:
    case beforeParts:
      // Validation, comments and control names changed. Saved fields stayed the same.
      break
    default: return raw
  }
  saved.schema = boardSchema
  return JSON.stringify(saved)
}
