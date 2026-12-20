# Routes for a prop-driven screen

This is an optional browser adapter. The existing Jot link, metadata and
typed props blocks are enough to generate a real page for each URL. Route
definitions and loading policy live in the trusted host for now.

## Build the direct URL first

The example below builds from the repository root with `jot` on PATH. The
route fixture deliberately includes script-like text to check escaping.

```sh
jot build jotkit/tests/hydration/route.jot --target wasm --prerender \
  --props jotkit/tests/hydration/route-props.json \
  --page-meta jotkit/tests/hydration/route-meta.json \
  --shared-host --report --release -o build/clouds
```

Serve the page at `/guides/clouds`. Put `head.html` inside the head, set
`html[lang]`, link a nonempty `initial.css` after your base styles and put
`initial.html` in an empty `#app`. Both companion files may be empty.
For each other direct URL build the same shell with its own public values
and page fields. Host those URLs on your static server or application
router. The development server still serves a single project. Keep regular
`link` destinations for every route so reloads, crawlers and readers with
scripts off reach the right document. Keep one canonical tag and title.

- `--target web --prerender` makes a standalone page, escaping and
  embedding the entire props object for automatic hydration. Include public
  values only. Never put credentials, private drafts or secrets in these
  files. A custom Wasm host supplies the same record explicitly. If someone
  types before startup, JotKit adopts their draft in the first complete
  prop frame. Later route updates cannot replay that initial adoption.
- `--target html` can also use `--props` for a fully static local view.
  A document/template uses `--data` for template data. `--page-meta` works
  for both local and document HTML. Metadata from `>> meta` is static.
  Override individual fields in the JSON object or use `null` to remove
  one. Supported keys are `title`, `description`, `canonical`, `image`,
  `imageAlt` and `lang`. Use absolute encoded HTTP(S) URLs without
  credentials or fragments. Image alt text needs an image. Standalone pages
  set the language, include Open Graph tags and request a large social
  preview when an image is present. Fragments leave the outer language
  attribute to their host.

## Enhance an existing page

Copy `host/router.mjs` separately when opting into history navigation. It
has no imports and isn't loaded by `--shared-host`. The example assumes
the app provides `initialProps` and `readPublicPage`. Each successful
lookup returns the full `{props,meta}` for that location. Include a title
and send all desired fields again, since a previous article's canonical
URL, social image and description must be cleared.

```js
import { hydrateWhen, wasmScreen } from '/host/lazy.mjs'
import { attachRouter } from '/host/router.mjs'

const root = document.querySelector('#app')
const host = hydrateWhen(root, wasmScreen('/screen.wasm'), {
  when:'now', options:{props:initialProps},
})
const app = await host.start()
const router = attachRouter(root, {
  app,
  routes:[
    {path:'/guides', name:'guides', children:[{path:':slug', name:'guide'}]},
    {path:'/authors', name:'authors'},
  ],
  load({name, params, url, signal}) {
    return readPublicPage(name, params, url.searchParams, signal)
  },
})
// On teardown, call router.dispose() before host.dispose().
```

`routeTable(routes)` also works without a browser. Pass a pathname.
A group can omit its name. Children have relative paths. Literal segments
win over parameters. Names must be unique and each parameter name occurs
once per path. A trailing slash is optional. A parameter is decoded once
and cannot contain a path separator. There are no catch-all patterns.

`attachRouter` adopts a matching direct URL without a second load.
`router.navigate(href,{replace:true})` replaces the current history entry.
The default pushes a new entry. It returns a promise of a boolean. An
unmatched destination, rejected input or superseded request returns false.
Pass the abort signal to asynchronous work. The latest request wins even
if earlier work ignores cancellation. Do not publish side effects in a
loader. Scope page-specific state under a keyed component. A stable header
can keep its own local state across navigations.

Only unmodified, self-targeted, matching HTTP(S) links under the root are
intercepted. External, download, `data-native`, `data-gallery`, text
fragment and already handled clicks retain their usual behavior. A hash
change within the current page moves focus and scroll without a new page
load. The router owns window history and scroll restoration while mounted,
reserves `history.state.__jotRoute` and keeps up to 100 positions in
memory. Back and Forward can restore a link, an ID or a unique part in the
same window. Nested scrollers and cross-reload restoration are host concerns.

By default a failed lookup falls back to the browser. Supply `onError` to
show a retry affordance for push or replace failures. A failed history
traversal reloads the direct URL because its address already changed.
Dispose the one router before another takes over. This adapter doesn't
replace server routing, authenticate access or protect unsaved drafts.

Run `node --test jotkit/tests/router.mjs` with a built CLI. The companion
`testRouter(browser)` in `tests/router-browser.mjs` takes a Playwright browser.
It checks an actual Wasm screen with direct fragment navigation, a shared
menu, history, keyboard focus, scroll and metadata at 390 and 1280 pixels.
