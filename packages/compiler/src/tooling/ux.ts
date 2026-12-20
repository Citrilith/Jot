/** Opt-in author advice for a checked screen. Nothing here changes which
 * programs are accepted or adds a fallback to the running application. */
import type { BlockChild, BoundaryNode, ElementNode, InlineNode, Literal } from '../v05/ast'
import { DiagnosticBag, type Span, sortDiagnostics } from '../v05/diagnostics'
import { refsOf, type Expr } from '../v05/expr'
import { parseFile } from '../v05/parser'
import { SourceText } from '../v05/source'
import { skeletonHints } from '../jotscript/skeleton'
import { displayInputs, type ScriptDependencies } from './dependencies'

interface Scope {
  hidden?: Span
  boundary?: BoundaryNode
  catches: string[]
  loading?: { announced: boolean }
}
function value(node: ElementNode, key: string) {
  const v = node.attrs.find(a => a.key === key)?.value
  return v && 'value' in v ? v.value : undefined
}
const interactive = new Set(['button','link','field','select','radio','checkbox','switch','slider','tabs','pagination'])

export function uxAdvice(source: string, scripts?: ScriptDependencies) {
  const file = parseFile(new SourceText(source,'0.6'),new DiagnosticBag())
  const bag = new DiagnosticBag()
  const seen = new Set<string>()
  function reads(inputs: string[], at: Span, scope: Scope) {
    if (!scripts) return
    for (const error of scripts.readFailures(inputs)) {
      if (scope.catches.some(error.matches)) continue
      const key = [scope.boundary?.span.line,error.resource].join('/')
      if (seen.has(key)) continue
      seen.add(key)
      const hint = 'Handle ' + error.name + ' with ~> catch (issue: ' + error.name + '): and offer a recovery such as @resource.retry.'
      if (!scope.boundary) {
        bag.warning('ux-resource-boundary',error.resource + ' relies on the default loading and error messages.',at,
          'Wrap the section in ~> boundary:. ' + hint)
      } else {
        bag.warning('ux-resource-catch',error.resource + ' can fail without a matching recovery branch.',at,hint)
      }
    }
  }
  function literal(v: Literal, at: Span, scope: Scope) {
    if (!scripts) return
    // Event arguments are evaluated during rendering. Handlers only run after input.
    if (v.type === 'action') for (const arg of v.args) literal(arg,at,scope)
    else reads(displayInputs(v),at,scope)
  }
  function expr(e: Expr, at: Span, scope: Scope) {
    reads(refsOf(e).filter(r=>r.sigil==='&').map(r=>r.path.join('.')),at,scope)
  }
  function element(n: ElementNode, scope: Scope) {
    const hidden = scope.hidden ?? (value(n,'aria.hidden') === true ? n.span : undefined)
    const live = value(n,'aria.live')
    if (scope.loading && !hidden && (live === 'polite' || live === 'assertive' || value(n,'role') === 'status')) {
      scope.loading.announced = true
    }
    if (scope.hidden && value(n,'disabled') !== true &&
        (interactive.has(n.tag ?? '') || n.attrs.some(a=>a.ns === 'on'))) {
      bag.warning('ux-hidden-control','A container on line ' + scope.hidden.line + ' hides this control from assistive technology.',
        n.tagSpan,'Move the control outside the hidden container or put aria.hidden only on decorative shapes.')
    }
    for (const attr of n.attrs) {
      literal(attr.value,attr.valueSpan,scope)
      if (attr.key !== 'data.skeleton' || !scripts) continue
      const hint = value(n,attr.key)
      if (typeof hint !== 'string' || !skeletonHints.has(hint)) {
        bag.warning('ux-skeleton-hint','Automatic loading layouts ignore this shape hint.',attr.valueSpan,
          'Use a static value from ' + [...skeletonHints].join(', ') + '.')
      } else if (scope.loading && n.tag === 'flex' && !n.children.length && value(n,'aria.hidden') !== true) {
        bag.warning('ux-skeleton-hidden','This empty loading shape has no hidden marker.',attr.valueSpan,
          'Add aria.hidden=true on this flex and keep the loading message outside it.')
      }
    }
    visit(n.children,{...scope,hidden})
    visit(n.content,{...scope,hidden})
  }
  function visit(nodes: (BlockChild | InlineNode)[], scope: Scope) {
    for (const n of nodes) {
      switch (n.kind) {
        case 'element': element(n,scope); break
        case 'textline': case 'item': visit(n.content,scope); break
        case 'ref': if (n.sigil === '&') reads([n.path],n.span,scope); break
        case 'expr': literal({type:'expr', source:n.source},n.span,scope); break
        case 'action': for (const arg of n.args) literal(arg,n.span,scope); break
        case 'for': expr(n.list,n.span,scope); visit(n.children,scope); break
        case 'if':
          for (const b of n.branches) {
            if (b.cond) expr(b.cond,b.span,scope)
            visit(b.children,scope)
          }
          break
        case 'boundary': {
          // Recovery arms render against the outer boundary. A nested body
          // may intentionally delegate failures to a matching parent.
          const catches = n.branches.flatMap(b=>b.kind === 'catch' ? [b.type] : [])
          for (const b of n.branches) {
            if (b.kind === 'body') visit(b.children,{...scope,boundary:n,catches:[...scope.catches,...catches]})
            else if (b.kind === 'loading') {
              const loading = {announced:false}
              visit(b.children,{...scope,loading})
              if (!loading.announced && !scope.hidden) bag.warning('ux-loading-status',
                'The custom loading branch has no visible live status.',b.span,
                'Add a short message such as > text [aria.live=polite]: Loading… < outside the hidden shapes.')
            } else visit(b.children,scope)
          }
        }
      }
    }
  }
  visit(file.document?.children ?? [],{catches:[]})
  return sortDiagnostics(bag.items)
}
