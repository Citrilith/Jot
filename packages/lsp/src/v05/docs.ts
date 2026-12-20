/**
 * Markdown docs for tags and attributes, shared by completions and hover.
 */

import type { AttrSpec, TagSpec } from 'jotlang/v05';

const FORM_SYNTAX = { block: '> TAG:', void: '!> TAG', inline: '/> TAG: … </' } as const;

export function tagDoc(name: string, spec: TagSpec): string {
  const lines = [spec.doc, ''];
  lines.push(spec.forms.map((f) => `\`${FORM_SYNTAX[f].replace('TAG', name)}\``).join(' · '));
  if (spec.variants?.length) {
    lines.push('', `Variants: ${spec.variants.map((v) => (v === spec.defaultVariant ? `**${v}**` : v)).join(', ')}`);
  }
  const attrs = Object.keys(spec.attrs);
  const variantAttrs = Object.entries(spec.variantAttrs ?? {}).map(([v, a]) => `${Object.keys(a).join(', ')} (.${v})`);
  if (attrs.length || variantAttrs.length) lines.push('', `Attributes: ${[...attrs, ...variantAttrs].join(', ')}`);
  const childAttrs = Object.keys(spec.childAttrs ?? {});
  const variantChildAttrs = Object.entries(spec.variantChildAttrs ?? {}).map(([v, a]) => `${Object.keys(a).join(', ')} (.${v})`);
  if (childAttrs.length || variantChildAttrs.length) lines.push('', `Gives its children: ${[...childAttrs, ...variantChildAttrs].join(', ')}`);
  if (spec.events?.length) lines.push('', `Events: ${['press', ...spec.events].filter((e, i, a) => a.indexOf(e) === i).map((e) => `on.${e}`).join(', ')}`);
  if (spec.parents?.length) lines.push('', `Inside: ${spec.parents.join(', ')}`);
  if (spec.children?.length) lines.push('', `Children: ${spec.children.join(', ')}`);
  if (spec.required?.length) lines.push('', `Requires: ${spec.required.map((alts) => alts.join(' or ')).join('; ')}`);
  return lines.join('\n');
}

export function attrDoc(key: string, spec: AttrSpec): string {
  const lines = [`\`${key}\` — ${spec.doc}`];
  if (spec.values?.length) lines.push('', `Values: ${spec.values.join(', ')}`);
  else if (spec.kind === 'space') lines.push('', 'Values: none, xs, sm, md, lg, xl, xxl, or a length (`12px`)');
  else if (spec.kind === 'boolean') lines.push('', 'Write the name alone for true.');
  if (spec.responsive === false) lines.push('', 'Cannot change per breakpoint.');
  return lines.join('\n');
}
