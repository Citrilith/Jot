# Registered browser renderers

This optional host API is a working proposal. It introduces no new tags.
The application picks each implementation in code. Never evaluate handlers
or module names from markup. Use trusted renderer code and data.

A renderer owns a single new child of a section. Jot owns the section,
its keys and its ordinary children. A direct child named `poster` can stay
visible until the first successful paint. Give the section a stable size
using CSS, for example `aspect-ratio: 2 / 1`. Leave navigation, a textual
alternative and recovery controls accessible independently of its canvas.

## Enhance a static page

```html
<section id="map" style="aspect-ratio: 2 / 1">
  <p data-part="poster">A still view of the ridge trail.</p>
</section>
```

```js
import { mountRenderer } from './renderers.mjs'
import { canvasRenderer } from './canvas.mjs'

const scene = canvasRenderer({
  context:'2d', label:'Elevation profile', props:{ high:'boolean' },
  create({context}) {
    return {
      frame({pixelWidth:w,pixelHeight:h}) {
        context.clearRect(0,0,w,h)
        context.fillStyle = '#346657'
        context.fillRect(0,h/2,w,h/2)
      },
    }
  },
})
const view = mountRenderer(document.querySelector('#map'), scene, {
  props:{high:false},
  onError({error}) { console.warn('Keeping the still view.',error) },
})
// view.update({high:true})
// view.retry() after a failure
// view.dispose() before removing the section
```

Use `context:'webgl2'` to receive a WebGL2 context. Use `context:'external'`
for an existing library that must choose its own context flags. It receives
the same canvas on context restoration. Create its GPU objects inside
`create`. Return `dispose` to free buffers, textures, programs and listeners.
`signal` aborts on teardown and context loss. Fetch with that signal and
check it after any asynchronous dependency that cannot be aborted.

```js
const orbit = canvasRenderer({
  context:'external', label:'Rotating terrain',
  props:{angle:'number'}, events:{choose:'integer'},
  async create(owner) {
    const data = await loadTerrain(owner.signal)
    owner.signal.throwIfAborted()
    const gpu = drawTerrain(owner.canvas,data)
    if (!gpu) throw new Error('Graphics unavailable')
    return {
      frame() { gpu.render(owner.props.angle) },
      dispose() { gpu.dispose() },
    }
  },
})
```

`loadTerrain` and `drawTerrain` are application functions. The canvas
adapter handles visibility, backing size, loss and restoration. It only
updates the canvas dimensions immediately before drawing. The default
limits are a DPR of 2 and 4,194,304 pixels. Choose `maxDpr` and `maxPixels`
to set a tighter budget. Each frame includes CSS `width` and `height`,
device `dpr`, actual `pixelWidth` and `pixelHeight`, `time` and `delta`
in milliseconds and `reducedMotion`. Set the viewport after each resize.

## Enhance a compiled Jot screen

```jot
> section [part="orbit" data.angle=&angle]:
  > text [part="poster"]: A still view of the terrain. <
< section
```

```js
import { createRenderers } from './renderers.mjs'
import { hydrate } from './dom.mjs'

const renderers = createRenderers(new Map([['orbit',orbit]]), {
  onEvent({part,key,type,value}) {
    // A host callback can use its own typed model interface.
    if (part === 'orbit' && type === 'choose') chooseSite(key,value)
  },
  onError({element,error}) { showRetry(element,error) },
})
const app = hydrate(root,send,{ownModel:true,renderers})
// renderers.retry(element) after a reported error
// app.dispose() releases all live instances
```

The `mount` path accepts the same option. Existing explicit `parts` win.
A registration can claim a matching `section` or `flex` only. A scoped
registration receives a frozen copy of that node's typed `data` from
the model. Dynamic values are restricted to strings, booleans and numbers
on named layout nodes. They are not copied into raw HTML attributes.
Use a keyed list for reorderable instances. Multiple elements may use the
same part name. Their renderer roots and state are independent. The host
retires blocked, removed and remounted instances.

## Lifecycle

Use `defineRenderer({ props, events, fallback, mount })` for a widget,
custom element or JS library. The `mount` callback receives `root` to own,
`element` for measurement, `key`, `part`, current `props`, `visible`,
`signal`, `emit(name,payload)`, `invalidate()`, `ready(boolean)` and
`fail(error)`. Set `fallback` to a direct child's part name. Canvas defaults
to `poster`. Mark a generic renderer `eager:true` only when necessary.
Otherwise it starts on first visibility, or immediately on browsers without
IntersectionObserver.

- `props` and `events` use named rules. The built-ins are `string`, `integer`,
  `number` and `boolean`. A predicate can validate a custom plain data value.
  Missing and extra fields fail. Undeclared or malformed emissions throw.
  Only the application callback can turn a user event into a model command.
- Return hooks for `update(next,previous)`, `visible`, `hidden`,
  `resize(size)`, `frame(info)` and `dispose`. Only `mount` and canvas
  `create` can be asynchronous. The frame hook is required for canvas.
  Return `true` for another frame while visible and motion is permitted.
  Call `invalidate()` for a single draw. The first delta after idle is zero.
- Hidden tabs and offscreen elements suspend frame scheduling. Keep pointer
  motion, camera math and pin projection local. Emit semantic selections,
  never pointer samples. No HTML or Jot state needs updating per frame.
- Late completions cannot publish a frame or emit. Acquired resources still
  need a cleanup function and a signal-aware loader. A lost graphics context
  brings back the poster until resources are ready and a new frame succeeds.

Run `node --test jotkit/tests/renderers.mjs jotkit/tests/hydration.mjs`.
The optional `testRenderers(browser)` export in
[renderers-browser.mjs](../tests/renderers-browser.mjs) checks 2D, WebGL2
and context recovery with Playwright. It needs WebGL2 and the browser's
`WEBGL_lose_context` extension. No framework app, network service or site
assets are required for that browser check.

## Surface controls

Import `bindInteractions` from `interactions.mjs`. The helper is independent
of Jot and of the canvas adapter. Pass a labeled, focusable surface and the
current generation's signal. The following is a sketch inside a canvas
`create(owner)` factory after obtaining a GPU renderer. `orientation` and
`gpu` belong to the application.

```js
let longitude = 40, latitude = 7
const input = bindInteractions(owner.root, {
  label:'Turn globe', signal:owner.signal, axis:'both', fullscreen:true,
  dragFrom:control => control.matches('button[data-pin]'),
  onTransform({dx,dy,width}) {
    const step = 110 / Math.max(1,width)
    longitude -= dx * step
    latitude = Math.max(-85,Math.min(85,latitude + dy * step))
    owner.invalidate()
  },
  onReset() { longitude = 40; latitude = 7; owner.invalidate() },
  onRunning() { owner.invalidate() },
})
return {
  frame({delta}) {
    if (input.running) longitude += delta * .002
    gpu.render(orientation(latitude,longitude))
    return input.running
  },
  dispose() { gpu.dispose() },
}
```

Choose `axis:'horizontal'` for an orbit embedded in a scrolling article.
It preserves vertical scroll and browser pinch zoom. `axis:'vertical'`
preserves horizontal scrolling. Choose `axis:'both'` only for a dedicated
two-axis target. On that target the browser cannot scroll a page with one
finger. Enabling `transform:true` delegates two-finger gestures to the
application and removes browser pinch handling on the surface. With both
axes and transforms enabled the touch action is `none`. Always leave a way
to scroll elsewhere and retain keyboard controls.

- `onTransform` receives incremental CSS pixel displacements, a scale ratio,
  rotation in radians, a center relative to the element, width, height and
  a source. Single-contact drag starts after four pixels. A simple swipe
  can call `onSwipe(direction)`. A canceled or multi-contact gesture cannot
  issue a swipe. The optional wheel handler only consumes focus-scoped
  nonmodified vertical input. Ctrl and Meta zoom stay with the browser.
- Native controls keep their taps. `dragFrom` can opt a pin into dragging.
  Pointer capture transfers after the threshold. Use regular buttons with
  meaningful labels, keyboard access and a non-canvas list alternative.
- `playing` is requested playback. `running` suspends it on hover, drag and
  document hiding. `resumeDelay` is in milliseconds and defaults to 2500.
  Call `setPlaying` for intentional playback. Reduced motion disables
  automatic playback and continuous animation. Invalidate explicitly for
  user-driven changes.
- Arrows adjust the camera, Shift increases the step, Home calls `onReset`,
  and Space toggles playback when a playback hook is supplied. Zoom keys
  are enabled with `wheel:true` or `transform:true`. Use `fullscreen:true`
  or pass an ancestor. F requests fullscreen, Escape exits the owned region.
  `toggleFullscreen()` returns whether the operation succeeded. A denied
  request calls `onFullscreenError` and leaves the original layout usable.
  Keep an ordinary visible button for all important controls.
- On a static page call `dispose()` at teardown. An owner signal handles
  teardown automatically when used with a renderer. See
  [the Chromium touch harness](../tests/interactions-browser.mjs).
