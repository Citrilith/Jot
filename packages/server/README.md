# jotlang-server

Serve [JOTL](../../README.md) screens to apps. Each request renders a `.jot` template with fresh data into JOTL IR, which a Flutter app shows with `package:jotl_flutter/remote.dart`. Change a screen on the server and every installed app shows it on its next load, without an app store release.

It implements the server side of the [JOTL wire protocol](../../spec/PROTOCOL.md): routes from files, per-route data loaders, `ETag`/`304`, IR version negotiation, and helpers for `@post` actions.

## Opting into Jot 0.6

Set `edition: '0.6'` on the server to compile the new template grammar. The server always uses the template profile. Client data and document headers cannot enable scripts. Existing servers default to 0.5. The new compiler can produce a compatible 0.5 response for clients that send `JOTL-Accept: 0.5`. Incompatible screens receive HTTP 406. Both `JOTL-Version` and the document's `jotl` field identify the negotiated wire version.

```ts
const app = createJotlServer({
  edition: '0.6',
  strict: true,
  screens: { '/': scoreboardSource },
  load: { '/': async () => ({ score: 0 }) },
  actions: {
    '/reset': async ({ screen }) => screen('/', { data: { score: 0 } }),
  },
})
```

The action's `screen` helper preserves the client request when choosing a representation. The server runs the loader at most once per render. For a shared declaration module, pass `interfaces: { '/': { modules: { './types.jots': declarations } } }`. A route can also supply `props` and `actions` signatures. Register actual HTTP handlers separately and validate their inputs independently.

See [the score example](../../conformance/v06/scoreboard.jot) and [edition notes](../../spec/EDITION-0.6.md).

## Use

```ts
import { createServer } from 'node:http'
import { createJotlServer, navigate, toNodeHandler } from 'jotlang-server'

const jotl = createJotlServer({
  screens: './screens', // index.jot → /, products/[id].jot → /products/:id
  load: {
    '/': async () => ({ products: await db.products() }),
    '/products/:id': async ({ params }) => ({ product: await db.product(params.id) }),
  },
  actions: {
    '/cart/add': async ({ args, request }) => {
      await cart.add(userFrom(request), String(args[0])) // nothing returned: the app reloads the screen
    },
    '/checkout': async ({ form }) => navigate(`/orders/${await orders.create(form)}`),
  },
  dev: process.env.NODE_ENV !== 'production',
})

createServer(toNodeHandler(jotl.handle)).listen(3000)
```

`screens/index.jot`:

```jot
>> document:
  > grid.flow [cols=3]:
    ~ for (&products as $p):
      > card [on.press=@navigate($p.path)]:
        > heading.3: $p.name <
        > button.primary [on.press=@post("/cart/add", $p.id)]: Add to cart <
      <
    ~<
  <
<< document
```

`handle` takes a Web `Request` and returns a `Response`, so it also runs directly in Bun (`Bun.serve({ fetch: jotl.handle })`), Deno (`Deno.serve(jotl.handle)`) and Hono (`app.all('*', (c) => jotl.handle(c.req.raw))`). With Express, mount it: `app.use('/app', toNodeHandler(jotl.handle))`.

## Options

| Option | |
|---|---|
| `screens` | A folder of `.jot` files, or `{ "/products/:id": source }` (for serverless runtimes without a file system). In a folder, `index.jot` is the folder's route, `[name]` is a parameter, and names starting with `_` or `.` are not routes. |
| `load` | Data loaders by route pattern: `({ params, request, url, route }) => data`. A loader may return a `Response` (a redirect, a 404) instead. A screen without a loader is rendered with `{}`. |
| `actions` | `@post` handlers by route pattern: `({ args, form, params, request }) => Response \| void`. Return `navigate(path)`, `reload()`, `jotl.screen(path)` or nothing (the app reloads). |
| `projectConfig` | `jotl.config.jot` contents for a record of screens. A folder uses the nearest `jotl.config.jot` at or above it. |
| `basePath` | A prefix of the app's base URL, such as `/app`. |
| `dev` | Development mode: errors are answered with their diagnostics and source lines, the folder is re-read when files change, and connected apps reload as soon as a file is saved (`spec/PROTOCOL.md` §7). Off by default, so production answers never reveal templates or data. |
| `live` | In `dev`, `false` turns live reload off; `{ timeout }` sets how long a poll waits (25 s). |
| `cors` | `true` or an origin, for web clients on another origin. |
| `onError` | Called with every failed render, loader or action (default `console.error`). In production this is where the diagnostics go. |

## Other API

- `jotl.screen(path, { data })`: a response with the IR of the screen at `path`, rendered with `data` or its loader. Use it to answer a `@post` with a new screen.
- `jotl.check()`: checks every template without data; run it in CI.
- `jotl.routes()`: the routes, in matching order.
- `jotl.notifyChange()`: in `dev`, reloads every connected app, e.g. after the data behind the screens changed.
- `jotl.close()`: stops watching the folder and answers waiting polls.
- `navigate(path)`, `reload()`, `readPost(request)`: protocol helpers for handlers you write yourself.

## Errors

A template error or data that does not fit the template is never sent to the app as a half-rendered screen. The server answers `500`; in development the body holds the diagnostics with file, line and column:

```json
{ "error": "render-failed", "route": "/", "file": "index.jot",
  "diagnostics": [{ "code": "unresolved-reference", "message": "`$p.path` is not in the data.",
                    "file": "index.jot", "line": 5, "column": 38, "sourceLine": "  > text: $p.path <" }] }
```

A Flutter app shows these on the device with the line underlined, and the screen comes back by itself when the file is fixed (D43). An error thrown by a loader or an action is answered with its `message` and `stack`. In production the body is generic and the app shows its cached or bundled copy of the screen (D41).
