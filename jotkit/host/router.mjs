// Optional history adapter for a single already-hydrated, prop-driven shell.
// No request, history entry or rerender is needed to adopt the initial page.
const owners = new WeakSet()
const stateKey = '__jotRoute'
const namePattern = /^[A-Za-z][A-Za-z0-9_-]*$/

function decode(segment) {
  try {
    const value = decodeURIComponent(segment)
    if (value && value !== '.' && value !== '..' && !/[/\\\x00-\x1f\x7f]/.test(value)) return value
  } catch { /* an invalid path cannot be a parameter */ }
}

/** Compile a small route table, preferring literal siblings over parameters. */
export function routeTable(definitions) {
  const names = new Set(), shapes = new Set(), routes = []
  function visit(defs, parent, top) {
    if (!Array.isArray(defs) || !defs.length) throw new Error('Expected a nonempty list of routes.')
    for (const {path,name,children} of defs) {
      if (typeof path !== 'string' || !path || path.startsWith('/') !== top || /[?#]/.test(path)) {
        throw new Error('Use absolute top-level routes and relative child paths.')
      }
      const parts = [...parent]
      const segments = top ? path.slice(1) : path
      if (segments) for (const segment of segments.split('/')) {
        if (segment.startsWith(':')) {
          const key = segment.slice(1)
          if (!namePattern.test(key) || parts.some(p=>p.key===key)) throw new Error('Invalid or repeated route parameter.')
          parts.push({key})
        } else {
          const literal = decode(segment)
          if (!literal) throw new Error('Invalid literal route segment.')
          parts.push({literal})
        }
      }
      if (name !== undefined) {
        const shape = JSON.stringify(parts.map(p=>p.literal))
        if (typeof name !== 'string' || !namePattern.test(name) || names.has(name) || shapes.has(shape)) {
          throw new Error('Use unique route names and unambiguous paths.')
        }
        names.add(name)
        shapes.add(shape)
        routes.push({name,parts})
      } else if (!children) throw new Error('Name each leaf route.')
      if (children) visit(children,parts,false)
    }
  }
  visit(definitions,[],true)
  routes.sort((a,b)=>{
    if (a.parts.length!==b.parts.length) return a.parts.length-b.parts.length
    for (const [i,p] of a.parts.entries()) {
      const order = Number(!!p.key)-Number(!!b.parts[i].key)
      if (order) return order
    }
    return 0
  })
  return pathname=>{
    if (!pathname.startsWith('/') || pathname.includes('//')) return
    const values = pathname==='/' ? [] : pathname.slice(1).replace(/\/$/,'').split('/').map(decode)
    if (values.includes(undefined)) return
    const row = routes.find(r=>r.parts.length===values.length && r.parts.every((p,i)=>p.key || p.literal===values[i]))
    if (!row) return
    const params = Object.fromEntries(row.parts.flatMap((p,i)=>p.key ? [[p.key,values[i]]] : []))
    return {name:row.name,params}
  }
}

// Validate the whole record before touching the current page. Each navigation
// replaces these fields; metadata for a different article must not survive.
function pageHead(doc, fields, defaultLang) {
  const keys = ['title','description','canonical','image','imageAlt','lang']
  if (!fields || !fields.title || Object.keys(fields).some(k=>!keys.includes(k))) throw new Error('Expected page metadata with a title.')
  for (const key of keys) {
    const value = fields[key]
    if (value!=null && (typeof value!=='string' || !value.trim() || /[\x00-\x1f\x7f-\x9f]/.test(value))) {
      throw new Error('Invalid page '+key+'.')
    }
  }
  const {title,description,canonical,image,imageAlt,lang} = fields
  if (lang && (lang.length>64 || !/^[A-Za-z][A-Za-z0-9]*(-[A-Za-z0-9]+)*$/.test(lang))) throw new Error('Invalid language tag.')
  if (imageAlt && !image) throw new Error('Page imageAlt requires image.')
  for (const value of [canonical,image]) if (value) {
    if (!/^https?:\/\/[^/@\s?#]+(?:[/?]|$)/i.test(value) || /[^\x21-\x7e]|[\\#"<>`]/.test(value)) throw new Error('Invalid page URL.')
    const url = new URL(value)
    if (url.username || url.password || !url.hostname) throw new Error('Invalid page URL.')
  }
  const items = [
    ['meta','name','description',description],
    ['link','rel','canonical',canonical],
    ['meta','property','og:title',title],
    ['meta','property','og:description',description],
    ['meta','property','og:url',canonical],
    ['meta','property','og:image',image],
    ['meta','property','og:image:alt',imageAlt],
    ['meta','name','twitter:card',image && 'summary_large_image'],
  ]
  return ()=>{
    doc.title = title
    const language = lang ?? defaultLang
    if (language) doc.documentElement.lang=language
    else doc.documentElement.removeAttribute('lang')
    for (const [tag,attr,key,value] of items) {
      const [first,...others] = doc.head.querySelectorAll(tag+'['+attr+'="'+key+'"]')
      for (const extra of others) extra.remove()
      if (!value) { first?.remove(); continue }
      const element = first || doc.createElement(tag)
      element.setAttribute(attr,key)
      element.setAttribute(tag==='meta'?'content':'href',value)
      if (!first) doc.head.append(element)
    }
  }
}

function focus(el) {
  if (!el?.focus) return
  const temporary = el.tabIndex<0 && !el.hasAttribute('tabindex')
  if (temporary) el.setAttribute('tabindex','-1')
  el.focus({preventScroll:true})
  if (temporary) {
    const cleanup = ()=>{ if (el.getAttribute('tabindex')==='-1') el.removeAttribute('tabindex') }
    if (el.ownerDocument.activeElement===el) el.addEventListener('blur',cleanup,{once:true})
    else cleanup()
  }
}

// Keep positions in memory only. Don't retain old pages, draft text or form values.
function bookmark(root, el) {
  if (!root.contains(el)) return
  if (el.id) return {id:el.id}
  if (el.matches('a[href]')) {
    const links = [...root.querySelectorAll('a[href]')].filter(a=>a.href===el.href)
    return {href:el.href,index:links.indexOf(el)}
  }
  if (el.dataset?.part) return {part:el.dataset.part}
}

function resume(root, saved) {
  if (saved?.id) {
    const el = root.ownerDocument.getElementById(saved.id)
    if (root.contains(el)) return el
  }
  if (saved?.href) return [...root.querySelectorAll('a[href]')].filter(a=>a.href===saved.href)[saved.index]
  if (saved?.part) {
    const matches = [...root.querySelectorAll('[data-part]')].filter(el=>el.dataset.part===saved.part)
    if (matches.length===1) return matches[0]
  }
}

export function attachRouter(root, {routes,app,load,onError}) {
  const doc = root.ownerDocument, win = doc.defaultView
  const {history,location} = win
  const defaultLang = doc.documentElement.getAttribute('lang')
  const match = routeTable(routes)
  if (owners.has(win)) throw new Error('Dispose the existing page router first.')
  if (typeof app?.replaceProps!=='function' || typeof load!=='function') throw new Error('Supply a mounted screen and a page loader.')
  const restoration = history.scrollRestoration
  const memory = new Map()
  let disposed = false, pending
  function resolve(href) {
    let url
    try { url = new URL(href,location.href) } catch { return }
    if (url.origin!==location.origin || !['https:','http:'].includes(url.protocol) || url.username || url.password) return
    const route = match(url.pathname)
    if (route) return {...route,url}
  }
  function keyForEntry() {
    const state = history.state
    if (state!=null && Object.prototype.toString.call(state)!=='[object Object]') throw new Error('Expected object history state.')
    if (typeof state?.[stateKey]==='string') return state[stateKey]
    const key = newKey()
    history.replaceState({...state,[stateKey]:key},'')
    return key
  }
  function newKey() {
    return Array.from(win.crypto.getRandomValues(new Uint32Array(3)),n=>n.toString(36)).join('-')
  }
  let shown = resolve(location.href)
  if (!shown) throw new Error('The current page does not match the route table.')
  let key = keyForEntry()
  function save() {
    memory.set(key,{x:win.scrollX,y:win.scrollY,focus:bookmark(root,doc.activeElement)})
    if (memory.size>100) memory.delete(memory.keys().next().value)
  }
  function position(saved, hash) {
    let target
    try { if (hash) target = doc.getElementById(decodeURIComponent(hash.slice(1))) } catch { /* invalid fragment */ }
    focus(resume(root,saved?.focus) || target || root.querySelector('main') || root)
    if (!saved && target) target.scrollIntoView({behavior:'instant'})
    else win.scrollTo({left:saved?.x || 0,top:saved?.y || 0,behavior:'instant'})
  }

  async function change(route, kind) {
    pending?.abort()
    const request = pending = new win.AbortController()
    const {url} = route
    const changedPage = url.pathname!==shown.url.pathname || url.search!==shown.url.search
    try {
      let page, setHead
      if (changedPage) {
        page = await load({...route,url:new URL(url.href),signal:request.signal})
        if (request.signal.aborted) return false
        setHead = pageHead(doc,page?.meta,defaultLang)
      }
      save()
      if (changedPage) {
        if (!app.replaceProps(page.props,undefined,url.href)?.ok) throw new Error('The screen rejected the route props.')
        setHead()
      }
      if (kind==='pop') key = keyForEntry()
      else if (kind==='replace') {
        memory.delete(key)
        history.replaceState({...history.state,[stateKey]:key},'',url)
      } else {
        key = newKey()
        history.pushState({[stateKey]:key},'',url)
      }
      shown = route
      position(kind==='pop' && memory.get(key),url.hash)
      return true
    } catch (error) {
      if (request.signal.aborted) return false
      // A pop already changed the address bar. Never strand a different
      // document at that URL if its model cannot be loaded.
      if (kind==='pop') location.reload()
      if (onError) onError(error,{...route,kind})
      else if (kind!=='pop') location.assign(url.href)
      return false
    } finally {
      if (pending===request) pending = undefined
    }
  }
  function click(event) {
    if (event.defaultPrevented || event.button!==0 || event.altKey || event.ctrlKey || event.shiftKey || event.metaKey) return
    const link = event.target.closest?.('a[href]')
    if (!link || !root.contains(link) || link.isContentEditable || link.matches('[download],[data-native],[data-gallery],[rel~="external" i]')) return
    const target = link.getAttribute('target') ?? doc.querySelector('base[target]')?.target
    if (target && target.toLowerCase()!=='_self') return
    const route = resolve(link.href)
    if (!route || route.url.hash.includes(':~:text=')) return
    event.preventDefault()
    void change(route,route.url.href===location.href?'replace':'push')
  }
  function pop() {
    const route = resolve(location.href)
    if (route) void change(route,'pop')
    else location.reload()
  }
  owners.add(win)
  history.scrollRestoration='manual'
  root.addEventListener('click',click)
  win.addEventListener('popstate',pop)
  return {
    navigate(href,{replace=false}={}) {
      const route = !disposed && resolve(href)
      return route ? change(route,replace?'replace':'push') : Promise.resolve(false)
    },
    dispose() {
      if (disposed) return
      disposed = true
      pending?.abort()
      root.removeEventListener('click',click)
      win.removeEventListener('popstate',pop)
      history.scrollRestoration=restoration
      memory.clear()
      owners.delete(win)
    },
  }
}
