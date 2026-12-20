// A positive window includes the current page. The first and last
// pages stay visible. A zero in this bounded list denotes a gap.
function pageRange(value,pages,size) {
  if (size == null) {
    return pages <= 7 ? Array.from({length:pages},(_,i)=>i+1)
      : value <= 4 ? [1,2,3,4,5,0,pages]
      : value >= pages-3 ? [1,0,pages-4,pages-3,pages-2,pages-1,pages]
      : [1,0,value-1,value,value+1,0,pages]
  }
  const width = Math.min(pages,Number.isInteger(size) ? Math.min(7,Math.max(1,size)) : 3)
  const first = Math.max(1,Math.min(value-Math.floor((width-1)/2),pages-(width-1)))
  const last = first+(width-1)
  const result = []
  if (first > 1) result.push(1)
  if (first > 2) result.push(0)
  for (let offset=0; offset<width; offset++) result.push(first+offset)
  if (last < pages-1) result.push(0)
  if (last < pages) result.push(pages)
  return result
}


// Logical history and page number live in Jot. Only transient tab selection and
// keyboard focus live here. Reordering a keyed panel preserves both identities.
export function createNavigation({ root, metadata, attr, reconcile, apply, revision, surfaces, instance, changed }) {
  const doc = root.ownerDocument, scope = root.getRootNode()
  const { piece } = surfaces
  let serial = 0
  function button(name, label) {
    const el = piece('button',name)
    el.dataset.size = 'sm'
    el.textContent = label
    return el
  }
  const identity = (node,index) => node.attrs?.key === undefined ? 'i'+index : 'k'+JSON.stringify(node.attrs.key)
  const language = el => doc.defaultView.getComputedStyle(el).direction === 'rtl' ? -1 : 1

  function crumbs(el, node, attrs, blocked) {
    const list = metadata.get(el).trail ??= piece('ol','trail')
    if (!list.parentElement) el.append(list)
    attr(el,'aria-label',node.aria?.label || 'Breadcrumb')
    const separator = node.children?.find(n => n.tag === 'slot')
    const items = node.children?.filter(n => n.tag !== 'slot') ?? []
    const active = scope.activeElement
    const hadFocus = active && list.contains(active)
    while (list.childNodes.length > items.length) list.lastChild.remove()
    items.forEach((n,i) => {
      let row = list.childNodes[i]
      if (!row) {
        row = piece('li','crumb')
        const mark = piece('span','separator')
        mark.setAttribute('aria-hidden','true')
        row.append(mark,piece('div','label'))
        list.append(row)
      }
      const [mark,content] = row.children
      mark.hidden = i === 0
      if (separator) reconcile(mark,[separator],blocked)
      else mark.textContent = attrs.separator ?? '›'
      const current = i === items.length-1
      attr(row,'aria-current',current ? 'page' : null)
      attr(row,'tabindex',current ? -1 : null)
      reconcile(content,[n],blocked)
    })
    // A parent button becomes plain text after navigating up. Keep the
    // keyboard at the new location without making static labels tab stops.
    if (hadFocus && !list.contains(active)) list.lastChild?.focus({preventScroll:true})
  }

  function tabset(el) {
    const bar = piece('div','tablist'), body = piece('div','panels')
    bar.setAttribute('role','tablist')
    el.append(bar,body)
    const state = { bar, body, rows:new Map(), active:null }
    const select = (id,focus=false) => {
      state.active = id
      for (const [key,{tab,panel}] of state.rows) {
        const active = id === key
        tab.tabIndex = active ? 0 : -1
        attr(tab,'aria-selected',active)
        panel.hidden = !active
      }
      const active = state.rows.get(id)
      if (active && focus) active.tab.focus()
      if (focus) changed()
    }
    bar.onkeydown = event => {
      const choices = [...state.rows].filter(([, r]) => !r.tab.disabled)
      const i = choices.findIndex(([,row])=>row.tab===event.target)
      if (i < 0) return
      const dir = language(bar)
      const targets = {ArrowRight:i+dir,ArrowLeft:i-dir,Home:0,End:choices.length-1}
      if (!Object.hasOwn(targets,event.key)) return
      event.preventDefault()
      const at = (targets[event.key] + choices.length) % choices.length
      select(choices[at][0],true)
    }
    state.update = (node,disabled) => {
      attr(bar,'aria-label',node.aria?.label || 'Sections')
      el.removeAttribute('aria-label')
      const rows = new Map()
      let chosen, first
      for (const [i,n] of (node.children || []).entries()) {
        const key = identity(n,i)
        let row = state.rows.get(key)
        if (!row) {
          const tab = button('tab',n.attrs.label), panel = piece('div','panel-body')
          row = { tab, panel }
          tab.id = 'jot-tab-'+instance+'-'+ ++serial
          panel.id = tab.id+'-panel'
          tab.setAttribute('role','tab')
          panel.setAttribute('role','tabpanel')
          panel.tabIndex = 0
          attr(tab,'aria-controls',panel.id)
          attr(panel,'aria-labelledby',tab.id)
          tab.onclick = event => {
            event.stopPropagation()
            if (!tab.disabled) select(key,true)
          }
        }
        const { tab,panel } = row
        tab.disabled = disabled || !!n.attrs.disabled
        tab.textContent = n.attrs.label
        attr(tab,'aria-label',n.aria?.label)
        attr(tab,'data-tab-part',n.attrs.part)
        attr(panel,'data-part',n.attrs.part)
        if (!n.attrs.disabled) {
          first ??= key
          if (n.attrs.selected) chosen = key
        }
        if (bar.childNodes[i] !== tab) bar.insertBefore(tab,bar.childNodes[i] || null)
        if (body.childNodes[i] !== panel) body.insertBefore(panel,body.childNodes[i] || null)
        reconcile(panel,n.children ?? [],tab.disabled)
        rows.set(key,row)
      }
      for (const [key,row] of state.rows) if (!rows.has(key)) { row.tab.remove(); row.panel.remove() }
      state.rows = rows
      const current = rows.get(state.active)
      select(current && (!current.tab.disabled || disabled) ? state.active : chosen ?? first)
    }
    return state
  }

  function pager(el) {
    const previous = button('previous',''), numbers = piece('div','numbers')
    const next = button('next',''), summary = piece('span','page-count')
    summary.setAttribute('aria-live','polite')
    el.append(previous,numbers,summary,next)
    const state = {previous,numbers,next,summary}
    function go(page) {
      const info = metadata.get(el)
      if (info.disabled || !root.contains(el) || page === info.attrs.value || page < 1 || page > info.attrs.pages) return
      const out = apply({op:'page', pager:info.node.pager, revision:revision(), page})
      if (out.ok && el.isConnected && (scope.activeElement === doc.body || !scope.activeElement)) {
        const current = numbers.querySelector('[aria-current]')
        if (current?.getClientRects().length) current.focus()
        else (next.disabled ? previous : next).focus()
      }
    }
    previous.onclick = event => { event.stopPropagation(); go(metadata.get(el).attrs.value-1) }
    next.onclick = event => { event.stopPropagation(); go(metadata.get(el).attrs.value+1) }
    state.update = (node,attrs,disabled) => {
      const { value, pages } = attrs
      attr(el,'aria-label',node.aria?.label || 'Pages')
      el.toggleAttribute('data-short', pages <= 3)
      el.toggleAttribute('data-window', attrs.window != null)
      previous.textContent = attrs.previous ?? 'Previous'
      next.textContent = attrs.next ?? 'Next'
      previous.disabled = disabled || value <= 1
      next.disabled = disabled || value >= pages
      summary.textContent = value+' / '+pages
      const indices = node.variant === 'compact' ? [] : pageRange(value,pages,attrs.window)
      const old = new Map([...numbers.children].map(entry=>[entry.dataset.page,entry]))
      for (const [i,page] of indices.entries()) {
        const key = page ? String(page) : 'gap-'+i
        let item = old.get(key)
        if (!item) {
          item = page ? button('number',key) : piece('span','ellipsis')
          item.dataset.page = key
          if (page) {
            item.onclick = event => { event.stopPropagation(); go(page) }
            item.setAttribute('aria-label','Page '+key)
          } else {
            item.setAttribute('aria-hidden','true')
            item.textContent = '…'
          }
        }
        if (page) {
          item.disabled = disabled
          attr(item,'aria-current',value===page ? 'page' : null)
        }
        if (numbers.childNodes[i] !== item) numbers.insertBefore(item,numbers.childNodes[i] || null)
        old.delete(key)
      }
      for (const item of old.values()) item.remove()
    }
    return state
  }

  return {
    render(el,node,attrs,disabled) {
      const info = metadata.get(el)
      switch (node.tag) {
        case 'tabs': (info.tabs ??= tabset(el)).update(node,disabled); break
        case 'breadcrumbs': crumbs(el,node,attrs,disabled); break
        case 'pagination': (info.pager ??= pager(el)).update(node,attrs,disabled); break
        default: return false
      }
      return true
    },
  }
}
