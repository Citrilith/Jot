import type { DiagnosticBag, Span } from '../v05/diagnostics'
import type { DocumentBody, IRAction, IRNode } from '../v05/ir'
import { ARIA_ATTRS as LEGACY_ARIA, BUILTIN_ACTIONS as LEGACY_ACTIONS, TAGS as LEGACY_TAGS } from '../v05/vocab'
import { PRESENTATION } from './presentation'
import type { Origins } from './identity'
import { isReserved, REMOTE_NAMES } from './vocab'

export const IR_VERSION = '0.6'
export type IRVersion = typeof IR_VERSION | '0.5'
export interface IRDocument extends DocumentBody {
  jotl: IRVersion
}

/** Called on freshly built nodes. No AST or compiled template is ever rewritten. */
export function target(
  body: DocumentBody, version: IRVersion, origins: Origins, fallback: Span, diags: DiagnosticBag,
): IRDocument | null {
  function incompatible(reason: string, span: Span) {
    diags.error('incompatible-target', reason, span, 'Use a compatible IR target or provide a fallback screen.')
  }
  if (version !== IR_VERSION && version !== '0.5') {
    incompatible(`Unsupported IR version \`${version}\`.`, fallback)
    return null
  }

  if (version === '0.5' && body.meta?.theme !== undefined) {
    incompatible('IR 0.5 does not guarantee a screen theme.', fallback)
  }

  function action(a: IRAction, span: Span) {
    if (version === '0.5') {
      const legacy = REMOTE_NAMES.get(a.action)
      if (legacy) a.action = legacy
      else if (Object.hasOwn(LEGACY_ACTIONS, a.action) || isReserved(a.action)) {
        incompatible(`IR 0.5 cannot preserve the dispatch of \`@${a.action}\`.`, span)
      }
    }
    if (a.args) Object.freeze(a.args)
  }

  function node(n: IRNode) {
    const origin = origins.get(n)
    const span = origin?.tagSpan ?? fallback
    const attrs = n.attrs ?? {}
    if (version === '0.5') {
      for (const name of Object.keys(n.aria ?? {})) {
        if (!Object.hasOwn(LEGACY_ARIA, name)) incompatible(`IR 0.5 cannot preserve aria.${name}.`, span)
      }
      if (n.tag === 'image' && ['loading','decoding','fetchPriority'].some(key => attrs[key] !== undefined)) {
        incompatible('IR 0.5 cannot preserve image loading hints.', span)
      }
      if (n.tag === 'carousel' && (attrs.fullscreen !== undefined || attrs.viewer !== undefined || attrs.disabled !== undefined)) {
        incompatible('IR 0.5 cannot represent carousel viewers or disabled carousels.', span)
      }
      if (n.tag === 'carousel' && (n.variant === 'gallery' || n.variant === 'spotlight')) {
        incompatible('IR 0.5 lacks the gallery and spotlight carousel layouts.', span)
      }
      if (typeof attrs.key === 'number') incompatible('IR 0.5 cannot preserve an Int key.', span)
      if (n.tag === 'progress') incompatible('IR 0.5 lacks named progress indicators.', span)
      if (n.tag === 'button' && n.variant === 'link') incompatible('IR 0.5 lacks link-styled buttons.', span)
      if (n.tag === 'field' || n.tag === 'form') incompatible('IR 0.5 does not implement the new form contract.', span)
      if (n.tag === 'image' && attrs.decorative) incompatible('IR 0.5 cannot guarantee decorative image semantics.', span)
      if (n.on?.press && n.tag !== 'button') incompatible('IR 0.5 cannot guarantee pressable container semantics.', span)
      for (const name of Object.keys(PRESENTATION)) {
        if ((attrs[name] !== undefined || n.responsive?.[name]) && !LEGACY_TAGS[n.tag]?.attrs[name]) {
          incompatible(`IR 0.5 cannot preserve \`${name}\` on \`${n.tag}\`.`, span)
        }
      }
      if (attrs.part !== undefined) incompatible('IR 0.5 lacks public style parts.', span)
    }
    for (const [event, a] of Object.entries(n.on ?? {})) {
      action(a, origin?.attrs.find(x => x.key === 'on.' + event)?.valueSpan ?? span)
    }
    n.children?.forEach(node)
    for (const s of n.content ?? []) {
      if (typeof s !== 'object') continue
      if ('tag' in s) node(s)
      if ('action' in s) action(s, span)
    }
  }
  body.children.forEach(node)
  return diags.hasErrors() ? null : { jotl: version, ...body }
}
