import type { Literal } from '../v05/ast'
import { type Diagnostic, type Span, DiagnosticBag, sortDiagnostics } from '../v05/diagnostics'
import { type Expr, parseExpr } from '../v05/expr'
import * as legacy from '../v05'
import { parseFile } from '../v05/parser'
import { type Edition, SourceText } from '../v05/source'
import { compileTemplate, compileToIR, type TemplateOptions } from '../v06'
import { isReserved, REMOTE_NAMES } from '../v06/vocab'
import { type SourceEdit, SourceBuffer, byPosition, commentEdits, controlEdits, range, walk } from './source'

export interface MigrationOptions extends TemplateOptions {
  /** An existing 0.6 manifest always wins over the requested migration. */
  edition?: Edition
  /** Confirm the names intercepted by the legacy remote action dispatcher. */
  remote?: boolean
}
export interface Migration {
  /** Preview with safe edits, even when other sites require manual review. */
  source: string
  edits: SourceEdit[]
  /** Original positions. Includes the old compiler's diagnostics. */
  diagnostics: Diagnostic[]
  /** Positions in the preview, never applied to the old editor buffer. */
  targetDiagnostics: Diagnostic[]
  ready: boolean
}

const legacyNames = new Map([...REMOTE_NAMES].map(([qualified, old]) => [old, qualified]))
const hasErrors = (items: Diagnostic[]) => items.some(d => d.severity === 'error')

/** This pass transforms parsed 0.5 tokens only. It cannot infer the behavior
 * of events in a custom host or infer a data schema from one rendered page. */
export function migrateJot(source: string, options: MigrationOptions = {}): Migration {
  const { edition = '0.5', remote = false, profile = 'document', ...settings } = options
  const unchanged = { source, edits: [], diagnostics: [], targetDiagnostics: [], ready: true }
  if (edition === '0.6') return unchanged
  const bag = new DiagnosticBag()
  const edits: SourceEdit[] = []
  const buffer = new SourceBuffer(source)
  const input = new SourceText(source, '0.5', commentEdits(buffer, edits, body => {
    bag.error('review-comment', 'This old comment contains the 0.6 closing marker. Split the literal }% before migrating.', body)
  }))
  const file = parseFile(input, bag, {
    onControl: controlEdits(buffer, edits),
    // In 0.5 the rest of a closer or an empty block header was always
    // a line comment. Do not silently comment out the next visible line.
    onLegacyLineComment: span => edits.push({ span, newText: '% {', title: 'Keep a 0.5 line comment on one line' }),
  })
  if (bag.hasErrors()) return { ...unchanged, ready: false, diagnostics: bag.items }
  if (profile === 'local') {
    bag.error('migration-local', 'Review the 0.5 host bindings before moving this screen to a trusted local program.', input.span(0))
    return { ...unchanged, ready: false, diagnostics: bag.items }
  }
  const old = profile === 'template' ? legacy.compileTemplate(source, settings) : legacy.compileToIR(source, settings)
  if (hasErrors(old.diagnostics)) return { ...unchanged, ready: false, diagnostics: old.diagnostics }
  function edit(span: Span, newText: string, title: string) { edits.push({ span, newText, title }) }
  const reported = new Set<string>()
  function review(code: string, message: string, span: Span) {
    const key = [code, span.line, span.column].join(' ')
    if (reported.has(key)) return
    reported.add(key)
    bag.error('review-' + code, message, span)
  }
  function action(name: string, args: Literal[], span: Span) {
    const target = legacyNames.get(name)
    if (target) {
      if (remote) edit(range(span.line, span.column, span.column + 1 + name.length), '@' + target, 'Use @' + target)
      else review('dispatch', 'Confirm whether @' + name + ' is a legacy remote operation or an application handler.', span)
    } else if (isReserved(name)) {
      review('namespace', 'The old handler @' + name + ' conflicts with a reserved 0.6 namespace.', span)
    }
    for (const arg of args) literal(arg, span)
  }
  function reference(path: string[], at: Span) {
    if (path.slice(1).includes('length')) {
      review('length', 'For strings, .length now counts graphemes. Use .utf16Length to retain the old string metric. List length is unchanged.', at)
    }
  }
  function expression(expr: Expr, span: Span, expectsBool = false) {
    const bool = expr.kind === 'lit' && typeof expr.value === 'boolean' || expr.kind === 'not' ||
      expr.kind === 'binary' && ['&&', '||', '==', '!=', '<', '<=', '>', '>='].includes(expr.op)
    if (expectsBool && !bool) {
      review('truthiness', 'Check this Boolean operand. Use an explicit comparison or ?? for a null-only default.', span)
    }
    switch (expr.kind) {
      case 'ref': reference(expr.path, span); break
      case 'not': expression(expr.operand, span, true); break
      case 'cond':
        expression(expr.test, span, true)
        expression(expr.then, span)
        expression(expr.else, span)
        break
      case 'binary': {
        const logical = expr.op === '||' || expr.op === '&&'
        expression(expr.left, span, logical)
        expression(expr.right, span, logical)
        break
      }
    }
  }
  function literal(value: Literal, span: Span) {
    if (value.type === 'ref') reference(value.path.split('.'), span)
    if (value.type === 'expr') {
      const parsed = parseExpr(value.source)
      if (parsed.ok) expression(parsed.expr, span)
    }
  }
  walk(file, (node, _depth, form) => {
    // A 0.5 paragraph can begin with the new closer. Keep it literal.
    if (node.kind === 'textline' && buffer.get(node.span).startsWith('<~')) {
      edit(range(node.span.line, node.span.column, node.span.column), '\\', 'Escape a literal 0.6 closer')
    }
    if (node.kind === 'for') {
      const roots = node.children.filter(x => x.kind !== 'blank')
      if (!roots.length || !roots.every(x => x.kind === 'element' && x.attrs.some(a => a.key === 'key'))) {
        review('key', 'Verify a stable id per row or supply an explicit key on each repeated root.', node.span)
      }
    }
    if (node.kind === 'if') {
      for (const { cond, span } of node.branches) if (cond) expression(cond, span, true)
    }
    if (profile === 'template') {
      if (node.kind === 'expr') literal({ type: 'expr', source: node.source }, node.span)
      if (node.kind === 'ref') reference(node.path.split('.'), node.span)
      if (node.kind === 'action') for (const arg of node.args) literal(arg, node.span)
    }
    // Bare actions in a text span are displayed literally by the old host.
    // Only an event attribute actually reaches its dispatcher.
    if (node.kind === 'action' && (legacyNames.has(node.name) || isReserved(node.name))) {
      review('inline-action', 'This inline reference may display its action name. Confirm the text or use an explicit button.link.', node.span)
    }
    if (node.kind !== 'element' || node.sugar) return
    const attrs = node.attrs
    const has = (key: string) => attrs.some(a => a.key === key)
    const dual = node.tag === 'button' && has('type') && has('on.press') &&
      attrs.some(a => a.key === 'type' && (a.value.type === 'ident' || a.value.type === 'string') && a.value.value === 'submit')
    for (const a of attrs) {
      const { key, value } = a
      if (value.type === 'action' && a.ns === 'on') {
        if (!(dual && key === 'on.press')) action(value.name, value.args, a.valueSpan)
      } else if (profile === 'template') literal(value, a.valueSpan)
      if (node.tag === 'image' && key === 'url') {
        if (has('src')) review('image-source', 'Choose a single image source before renaming url.', a.keySpan)
        else edit(a.keySpan, 'src', 'Use src for the image source')
      }
      if (node.tag === 'field' && form && key === 'name' && value.type === 'string' && value.value.endsWith('[]')) {
        review('collection', 'Confirm that this name should now submit a collection.', a.valueSpan)
      }
      if (node.tag !== 'button' || key !== 'type') continue
      const type = value.type === 'ident' || value.type === 'string' ? value.value : null
      if (type === 'button') edit(a.span, '', 'Use the ordinary button behavior')
      else if (type === 'reset') review('reset', 'The 0.5 button did not reset fields. Decide if a reset should be added.', a.span)
      else if (dual) review('submit-and-press', '0.5 may both submit and dispatch a press. Keep both effects in an explicit handler.', a.span)
      else if (type === 'submit' && form?.attrs.some(attr => attr.key === 'on.submit')) {
        edit(a.span, 'on.press=@form.submit', 'Submit the enclosing form')
      } else review('submit', 'Check the button role and the submission handler of its enclosing form.', a.span)
    }
  })
  const proposed = buffer.apply(edits)
  const target = profile === 'template' ? compileTemplate(proposed, { ...settings, profile }) : compileToIR(proposed, { ...settings, profile })
  return {
    source: proposed, edits: edits.sort(byPosition),
    diagnostics: sortDiagnostics([...old.diagnostics, ...bag.items]), targetDiagnostics: target.diagnostics,
    ready: !bag.hasErrors() && !hasErrors(target.diagnostics),
  }
}
