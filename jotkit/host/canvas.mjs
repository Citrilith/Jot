// A canvas and its poster share one owner. Rebuild GPU resources after a
// context loss without remounting the surrounding Jot screen.
export function canvasRenderer(options) {
  const {
    create, context = '2d', attributes, maxDpr = 2, maxPixels = 4194304,
    label, props, events, fallback = 'poster',
  } = options
  if (!['2d','webgl2','external'].includes(context) || typeof create !== 'function') {
    throw new TypeError('Expected a 2D, WebGL2 or external canvas factory.')
  }
  if (!(Number.isFinite(maxDpr) && maxDpr > 0 && Number.isSafeInteger(maxPixels) && maxPixels > 0)) {
    throw new TypeError('Expected a positive DPR and pixel budget.')
  }

  function mount(host) {
    const {root,signal} = host
    const doc = root.ownerDocument, win = doc.defaultView
    const canvas = doc.createElement('canvas')
    if (label) {
      canvas.setAttribute('role','img')
      canvas.setAttribute('aria-label',label)
    } else canvas.setAttribute('aria-hidden','true')
    canvas.style.cssText = 'display:block;width:100%;height:100%'
    root.style.cssText = 'width:100%;height:100%;min-width:0;min-height:0'
    root.append(canvas)
    host.ready(false)
    let generation, lost = false, stopped = false

    function retire() {
      const old = generation
      generation = undefined
      if (old) {
        old.controller.abort()
        old.hooks?.dispose?.()
      }
    }
    function contextLost(event) {
      event.preventDefault()
      if (lost || stopped) return
      lost = true
      host.ready(false)
      try { retire() } catch (error) { host.fail(error) }
    }
    function contextRestored() {
      if (!lost || stopped) return
      lost = false
      host.invalidate()
    }
    for (const prefix of ['webgl','']) {
      canvas.addEventListener(prefix+'contextlost',contextLost,{signal})
      canvas.addEventListener(prefix+'contextrestored',contextRestored,{signal})
    }

    async function initialize() {
      const controller = new win.AbortController()
      const instance = generation = {controller,props:host.props}
      try {
        // Existing renderers may need to choose their own context attributes.
        const device = context === 'external' ? null : canvas.getContext(context,attributes)
        if (context !== 'external' && !device) throw new Error('Canvas context unavailable.')
        const hooks = await create({
          canvas, context:device, signal:controller.signal, root, element:host.element,
          key:host.key, part:host.part,
          get props() { return host.props },
          get visible() { return generation === instance && host.visible },
          invalidate() { if (generation === instance) host.invalidate() },
          emit(type,payload) { return generation === instance && host.emit(type,payload) },
        })
        if (generation !== instance) { hooks?.dispose?.(); return }
        if (typeof hooks?.frame !== 'function') {
          hooks?.dispose?.()
          throw new Error('A canvas renderer needs a frame function.')
        }
        instance.hooks = hooks
        if (host.visible) hooks.visible?.()
        host.invalidate()
      } catch (error) {
        if (generation === instance) host.fail(error)
      }
    }

    function frame(info) {
      if (lost || stopped) return
      const {width,height,dpr} = info
      if (!width || !height) return
      if (!generation) { void initialize(); return }
      const instance = generation, hooks = instance.hooks
      if (!hooks) return
      if (instance.props !== host.props) {
        const before = instance.props
        instance.props = host.props
        hooks.update?.(instance.props,before)
      }
      if (generation !== instance) return
      const ratio = Math.min(maxDpr,dpr,Math.sqrt(maxPixels/(width*height)))
      const pixelWidth = Math.max(1,Math.min(maxPixels,Math.floor(width*ratio)))
      const pixelHeight = Math.max(1,Math.min(Math.floor(maxPixels/pixelWidth),Math.floor(height*ratio)))
      const size = {width,height,pixelWidth,pixelHeight,dpr,reducedMotion:info.reducedMotion}
      const old = instance.size
      if (!old || Object.keys(size).some(k=>old[k]!==size[k])) {
        // Resizing clears a canvas. Only do it immediately before repainting.
        if (canvas.width !== pixelWidth) canvas.width = pixelWidth
        if (canvas.height !== pixelHeight) canvas.height = pixelHeight
        root.style.aspectRatio = width + ' / ' + height
        instance.size = size
        hooks.resize?.(size)
      }
      if (generation !== instance) return
      const repeat = hooks.frame({...info,pixelWidth,pixelHeight})
      if (generation === instance && !instance.ready) {
        instance.ready = true
        host.ready(true)
      }
      return repeat
    }

    return {
      frame,
      visible() { generation?.hooks?.visible?.() },
      hidden() { generation?.hooks?.hidden?.() },
      dispose() {
        stopped = true
        try { retire() } finally {
          canvas.width = canvas.height = 1
          canvas.remove()
        }
      },
    }
  }
  return {props,events,fallback,mount}
}
