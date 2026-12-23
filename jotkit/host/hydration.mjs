import { matchField } from './fields.mjs'
import { HydrationMismatch } from './mismatch.mjs'

// The HTML parser joins adjacent strings and elides zero-length text nodes.
// Keep these same indices for later updates of the hydrated screen.
export function htmlChildren(nodes) {
  const result = []
  for (const n of nodes) {
    if (n === '') continue
    if (typeof n === 'string' && typeof result.at(-1) === 'string') result[result.length - 1] += n
    else result.push(n)
  }
  return result
}

// Live notices and validation messages can appear above a focused editor.
// Preserve named fields across those insertions in both hydration and updates.
// Repeated unkeyed names are ambiguous and retain positional matching.
export function fieldNames(nodes) {
  let names
  for (const node of nodes) {
    const name = node.tag === 'field' && node.attrs?.name
    if (typeof name !== 'string' || !name || node.attrs.key !== undefined) continue
    names ??= new Map()
    names.set(name, !names.has(name))
  }
  return names
}

export function nodeKey(node, i, names) {
  if (node.attrs?.key !== undefined) return 'k' + JSON.stringify(node.attrs.key)
  if (node.tag === 'field' && names?.get(node.attrs?.name)) return 'f' + node.attrs.name
  return 'i' + i
}

// The model has one row list. The browser groups headers and entries in
// different elements, so both claiming and updating must split it identically.
export function tableGroups(children) {
  return children[0]?.tag === 'headers'
    ? [[children[0]], children.slice(1)]
    : [[], children]
}

// Only globally unique IDs can be addressed by URL. An ARIA reference
// can also name a target in its own keyed row or an enclosing row. Build
// the whole index first so a section can refer to a heading below it.
export function fragmentIds(nodes, fieldScope, prior) {
  const targets = new Map(), owners = new WeakMap(), sources = []
  const document = { names:new Map(), path:[] }
  const path = []
  function register(map,id,node) {
    map.set(id,map.has(id) ? null : node)
  }
  function visit(children,parent) {
    for (const [i,node] of children.entries()) {
      if (typeof node === 'string') continue
      path.push(nodeKey(node,i))
      const scope = node.attrs?.key === undefined ? parent : {parent,names:new Map(),path:path.slice()}
      const id = node.attrs?.id
      if (typeof id === 'string' && id && !/[\t\n\f\r ]/.test(id)) {
        register(targets,id,node)
        register(scope.names,id,node)
        owners.set(node,scope)
      }
      if (node.aria) {
        owners.set(node,scope)
        sources.push(node)
      }
      visit(node.children ?? node.content ?? [],scope)
      path.pop()
    }
  }
  visit(nodes,document)
  function resolve(node,name) {
    const owner = owners.get(node)
    for (let scope=owner; scope; scope=scope.parent) {
      if (scope.names.has(name)) return scope.names.get(name)
    }
    // Never borrow a sibling's label when a row hides its own.
    return owner === document ? targets.get(name) : null
  }

  // Match prerender/ids.rs on the initial frame. Thereafter retain only
  // the current frame's keyed paths so reordering keeps IDs stable.
  const generated = new WeakMap(), names = new Map()
  let serial = prior?.serial ?? 0
  const prefix = 'jot-ref-' + (fieldScope ? fieldScope + '-' : '')
  const tokens = value => typeof value === 'string' ? value.split(/[\t\n\f\r ]+/) : []
  for (const source of sources) {
    for (const attr of ['controls','labelledby','describedby']) {
      for (const name of tokens(source.aria[attr])) {
        if (targets.get(name) !== null) continue
        const target = resolve(source,name)
        if (!target || generated.has(target)) continue
        const key = JSON.stringify([owners.get(target).path,name])
        let id = prior?.names.get(key)
        while (!id || targets.has(id)) id = prefix + ++serial
        generated.set(target,id)
        names.set(key,id)
      }
    }
  }
  function id(node) {
    const name = node?.attrs?.id
    return name && targets.get(name) === node ? name : generated.get(node)
  }
  return {
    serial, names, id,
    has: name => Boolean(targets.get(name)),
    references(node,value,prefix='') {
      return tokens(value).map(name=>id(resolve(node,name))).filter(Boolean).map(name=>prefix+name).join(' ') || null
    }
  }
}

export function dialogLink(nodes) {
  for (const n of nodes) {
    if (n.attrs?.disabled || n.tag === 'dialog') continue
    if (n.tag === 'link' && n.data?.fallback === true) return n.attrs.url
    const nested = dialogLink(n.children ?? n.content ?? [])
    if (nested) return nested
  }
}

// No handlers, writes, listener registration or DOM edits until the complete
// first view matches. Neither event handles nor action names come from HTML.
export function matchInitial(root, initial, tagFor, parts, images) {
  const claimed = new Set(), drafts = [], waiting = []
  const metadata = new WeakMap()
  const view = initial?.view
  if (!initial?.ok || view?.jotl !== '0.6' || !Array.isArray(view.children)) {
    throw new Error('The model did not return an initial Jot 0.6 view.')
  }
  function check(matches, where) {
    if (!matches) throw new HydrationMismatch(where)
  }
  function attribute(el, name, expected, path) {
    check(el.getAttribute(name) === (expected == null ? null : String(expected)), path + ' ' + name)
  }
  function walk(parent, children, blocked, path, tail = null, offset = 0) {
    const nodes = htmlChildren(children)
    check(parent.childNodes.length === nodes.length + Number(tail !== null), path + ' children')
    if (tail === 'form') {
      const hint = parent.lastChild
      check(hint.localName === 'small' && hint.hasAttribute('data-jot-waiting') &&
        hint.getAttribute('role') === 'status' && !hint.children.length, path + ' waiting')
      waiting.push(hint)
      metadata.set(hint, {auxiliary:true})
    }
    const keys = new Set()
    const names = fieldNames(nodes)
    nodes.forEach((node, i) => {
      const el = parent.childNodes[i]
      const here = path + '/' + (i + offset)
      if (typeof node === 'string') {
        check(el.nodeType === 3 && el.data === node, here + ' text')
        metadata.set(el, { key:nodeKey(node,i) })
        return
      }
      const a = node.attrs ?? {}
      const disabled = blocked || Boolean(a.disabled)
      const key = nodeKey(node,i,names)
      check(!keys.has(key), here + ' duplicate key')
      keys.add(key)
      check(el.namespaceURI === 'http://www.w3.org/1999/xhtml' && el.localName === tagFor(node, parent), here)
      if (el.localName === 'th') attribute(el, 'scope', 'col', here)
      attribute(el, 'data-jot', node.tag, here)
      attribute(el, 'data-variant', node.variant, here)
      attribute(el, 'data-id', a.id, here)
      attribute(el, 'data-part', a.part, here)
      attribute(el, 'data-jot-key', JSON.stringify(a.key), here)
      attribute(el, 'id', ids.id(node), here)
      if (node.tag === 'link') {
        attribute(el, 'href', disabled ? null : a.url, here)
        for (const key of ['gallery','photo']) {
          const value = node.data?.[key]
          attribute(el,'data-' + key,typeof value === 'string' ? value : null,here)
        }
      }
      if (node.tag === 'image') {
        attribute(el, 'src', a.src, here)
        if (images) {
          const candidates = images.get(a.src)
          attribute(el,'sizes',candidates?.sizes,here)
          attribute(el,'srcset',candidates?.srcset,here)
        }
      }
      if (node.tag === 'button') {
        check(el.disabled && el.type === (node.on?.press?.action === 'form.submit' ? 'submit' : 'button') &&
          !el.hasAttribute('form'), here + ' button')
      }
      const info = { key, node }
      metadata.set(el, info)
      const content = node.children ?? node.content ?? []
      if (node.tag === 'field') {
        info.editor = matchField(el, node, disabled, drafts, here, fieldScope, ids)
        return
      }
      if (node.tag === 'form') {
        check(el.getAttribute('method') === 'dialog' && !el.hasAttribute('action') && el.noValidate, here + ' form')
        return walk(el, content, disabled, here, 'form')
      }
      if (node.tag === 'table') {
        const [headers, rows] = tableGroups(content)
        const body = el.lastChild
        check(body?.localName === 'tbody', here + ' tbody')
        metadata.set(body, {auxiliary:true})
        walk(el, headers, disabled, here, 'tbody')
        // Keep diagnostic paths relative to the original model, without wrappers.
        return walk(body, rows, disabled, here, null, headers.length)
      }
      if (node.tag === 'headers') {
        check(el.childNodes.length === 1 && el.firstChild.localName === 'tr', here + ' header row')
        return walk(el.firstChild, content, disabled, here)
      }
      // A host can claim one exact element in an otherwise empty named part.
      // Never infer ownership from a data attribute supplied by the document.
      const part = (node.tag === 'flex' || node.tag === 'section') &&
        !content.length && a.part && parts?.get(a.part)
      if (part) {
        check(part.nodeType === 1 && part.ownerDocument === root.ownerDocument &&
          !part.contains(root) && !claimed.has(part), here + ' host part')
        check(!part.parentNode && !el.childNodes.length ||
          part.parentNode === el && el.childNodes.length === 1, here + ' host part ownership')
        claimed.add(part)
        return
      }
      if (node.tag !== 'dialog' && node.tag !== 'disclosure') return walk(el, content, disabled, here)

      const trigger = el.firstChild
      const slot = content.find(n => n.tag === 'slot' && n.variant === 'trigger')
      if (node.tag === 'disclosure') {
        const body = el.lastChild
        check(el.childNodes.length === 2 && trigger.localName === 'summary' &&
          trigger.dataset.piece === 'trigger' && body.localName === 'div' &&
          body.dataset.piece === 'content', here + ' disclosure')
        walk(trigger, slot ? [slot] : [a.label], disabled, here + '/summary')
        walk(body, content.filter(n => n !== slot), disabled, here + '/content')
        // The browser owns .open, including any toggle before startup.
        return
      }
      const href = disabled ? null : dialogLink(content)
      check(el.childNodes.length === 1 && trigger.localName === (href ? 'a' : 'button') &&
        trigger.dataset.piece === 'trigger', here + ' trigger')
      attribute(trigger, 'href', href, here)
      if (!href) check(trigger.disabled && trigger.type === 'button', here + ' trigger')
      walk(trigger, slot ? [slot] : [a.label], disabled, here + '/trigger')
      info.trigger = trigger
    })
  }
  const [screen,error] = root.children
  const fieldScope = screen?.getAttribute('data-jot-field-scope')
  check(!screen?.hasAttribute('data-jot-images') || images, 'screen image manifest')
  check(fieldScope == null || /^[A-Za-z0-9_-]{1,64}$/.test(fieldScope), 'field scope')
  check(root.children.length === 2 && [...root.childNodes].every(n =>
    n.nodeType === 1 || n.nodeType === 3 && !n.data.trim()), 'root')
  check(screen.localName === 'div' && screen.classList.contains('jot-screen') &&
    screen.dataset.jotHydrate === '1', 'screen')
  check(error.localName === 'div' && error.classList.contains('jot-error') &&
    error.getAttribute('role') === 'alert' && !error.childNodes.length, 'error')
  const ids = fragmentIds(view.children,fieldScope)
  walk(screen, view.children, false, 'screen')
  return { initial, metadata, screen, error, drafts, waiting, images }
}
