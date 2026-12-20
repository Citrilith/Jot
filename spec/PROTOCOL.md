# JOTL wire protocol

**Status: draft, with JOTL v0.5 (D37–D43).** How an app fetches screens from a server and sends actions back. `jotlang-server` (`packages/server`) implements the server side and `package:jotl_flutter/remote.dart` the client side, but any HTTP server that follows this document works with the app.

The server renders `.jot` templates with data (RULEBOOK §17–§18) and sends plain IR (`spec/IR.md`). The app never runs code from the server: it renders IR and performs a small, fixed set of built-in actions. Layout, copy, data and flows made of screens, links and forms change on the server without an app release; new tags, device features and host actions need one.

## 1. Base URL and routes

The app is configured with a **base URL**, for example `https://shop.example/app`. A **path** is a string that starts with `/` and does not start with `//`. The URL of a path is the base URL followed by the path: `/products/tote` → `https://shop.example/app/products/tote`. The app requests nothing outside its base URL; `@navigate` and `@post` take paths, and other URLs go through `@open` to the host (D38).

## 2. Fetching a screen

```http
GET /app/products/tote HTTP/1.1
JOTL-Accept: 0.5
If-None-Match: "j1x2y3z-4k"
Authorization: Bearer …            (whatever the host adds)
```

| Request header | Meaning |
|---|---|
| `JOTL-Accept` | Comma-separated IR versions the app can render. Optional; without it the server answers with its current version. |
| `If-None-Match` | The `ETag` of the copy the app has cached. |

| Response | Meaning |
|---|---|
| `200` with an IR document | `Content-Type: application/json`, `JOTL-Version: 0.5`, `ETag`, `Cache-Control: no-cache`; from a development server also `JOTL-Live` (§7) |
| `304 Not Modified` | The cached copy is current. Same `ETag` and `JOTL-Version`. |
| `406 Not Acceptable` | The server cannot produce any version in `JOTL-Accept`. Body: `{"error": "unsupported-version", "supported": ["0.5"]}`. |
| `404` | No screen at this path. |
| `4xx`/`5xx` other | An error. In development the body has the template's diagnostics or the error's message (§7.2); in production it is generic, e.g. `{"error": "server-error"}`. |

`HEAD` answers like `GET` without a body. A server may answer a screen request with a redirect or any other status its own logic needs; the app treats a non-IR answer as an error (§5).

The `ETag` changes whenever the rendered IR changes, data included. `Cache-Control: no-cache` lets the app keep a copy but makes it ask before trusting it.

## 3. Actions

Actions arrive in the IR as `{"action": name, "args": [...]}` (`spec/IR.md`). The app performs the built-in ones itself (D38); every other name is a **host action** and goes to the app's event handler. A `link` whose `url` is a path behaves like `navigate`; any other link goes to the host's link handler. A built-in action whose arguments are not valid (for example `navigate` to another host) is ignored and reported to the host.

| Action | The app |
|---|---|
| `navigate(path)` | fetches the screen at `path` and pushes it on the navigation stack |
| `back` | pops the current screen; on the first screen it does nothing |
| `reload` | fetches the current screen again |
| `open(url)` | passes the URL to the host's link handler, which may open a browser, mail or phone app |
| `post(path, …args)` | sends the request in §4 |

## 4. `@post`

```http
POST /app/cart/add HTTP/1.1
Content-Type: application/json
JOTL-Accept: 0.5

{"args": ["tote"], "form": {}}
```

`args` holds the action's arguments after the path. When the action is a form's `on.submit`, `form` holds the form's field values by `name` (text as strings, checkboxes as booleans); otherwise it is `{}`.

| Response | The app |
|---|---|
| `200` with an IR document | replaces the current screen with it |
| `200` with `{"navigate": "/path"}` | pushes the screen at that path |
| `204 No Content` | reloads the current screen |
| an error | keeps the current screen and reports the error to the host |

The app does not retry a failed post on its own, and it never sends one while offline: posts change state on the server, so they are not cached or queued.

## 5. Failures on the app (D41)

A screen from the server must never crash an installed app.

- **Unknown tags and attributes.** A newer server may send a tag the app's renderer does not know. In release builds the app renders its children, or nothing; in debug builds it shows a marker. Unknown attributes are ignored.
- **Unusable answers.** A network error, an error status, a body that is not IR, or a `JOTL-Version` the app cannot render falls back, in order, to the cached copy of that screen, then a screen bundled with the app for that path, then the host's error view.
- **0.6 preview.** A server explicitly configured for the [new source edition](EDITION-0.6.md) prefers IR 0.6, then IR 0.5, within the acceptable versions. An absent header accepts the current version. A loss of required behavior disqualifies a representation. With no faithful representation the server returns 406. Response validators cover the exact serialized IR. Responses vary by `JOTL-Accept`. A conditional GET can reuse a matching representation. A write returning a screen always sends the body on success.
- **Versions.** The IR version only changes when its shape does (D37). Servers that must support old app builds read `JOTL-Accept` and render an older version, or answer `406` so the app falls back.

## 6. Security

- Use HTTPS in production. Plain HTTP is for development only (for example the Android emulator reaching `10.0.2.2`).
- Authentication is the host's: it adds headers (cookies, tokens) to every request. The server checks them like any other API.
- Values from data are inserted as text and never parsed as markup (D33), so user content cannot add elements or actions.
- Navigation and posts stay on the base URL; other destinations need `@open`, which the host decides about.
- The IR contains no code. Do not use server-driven screens to change what the app is for; app store rules apply to the app as a whole.

## 7. Development

A server in development mode (`createJotlServer({ dev: true })`) helps the person editing the screens. Production servers do none of this, so an app built for release behaves the same against both, apart from what this section adds.

Paths under `<base>/_jotl/` are reserved for these endpoints; a screen cannot use them.

### 7.1 Live reload (D42)

Every screen response, `304`s and errors included, carries:

```http
JOTL-Live: /app/_jotl/changes?since=k3f9.12
```

The value is a path (§1) that the app polls for changes:

```http
GET /app/_jotl/changes?since=k3f9.12 HTTP/1.1
```

| Response | Meaning |
|---|---|
| `200 {"version": "k3f9.13", "next": "/app/_jotl/changes?since=k3f9.13"}` | Something changed: a screen, a data file, the config, or the server called `notifyChange()`. |
| `200 {"version": "k3f9.12", "next": "…?since=k3f9.12"}` after about 25 s | Nothing changed; ask again. |

The server answers at once when `since` is not its current version, so a change made between two polls is not missed, and a server that restarted (its version starts with a new random part) is noticed. When something changes, the app fetches every screen it has open again, with `If-None-Match`, so unchanged screens cost a `304`. Navigation stacks and the scroll position of unchanged screens are kept.

The app holds at most one poll at a time, stops while it is in the background, and waits 1, 2, 4, 8, 16 and then 30 seconds between attempts while the server cannot be reached. `JotlRemote(live: false)` turns this off.

`GET <base>/_jotl/routes` lists the screens: `{"routes": [{"pattern": "/products/[id]", "file": "products/[id].jot"}]}`. Tools such as a preview use it.

### 7.2 Error details (D43)

A screen that does not compile or render answers `500` with:

```json
{
  "error": "render-failed",
  "route": "/",
  "file": "index.jot",
  "diagnostics": [
    {
      "code": "unknown-tag", "severity": "error",
      "message": "Unknown tag `heding`.", "hint": "Did you mean `heading`?",
      "file": "index.jot", "line": 39, "column": 7, "endLine": 39, "endColumn": 13,
      "sourceLine": "    > heding.3: Browse the collections <"
    }
  ]
}
```

Lines and columns are 1-based; `endColumn` is exclusive. `file` is relative to the screens folder; a diagnostic in `jotl.config.jot` names that file instead. An error thrown by a data loader or an action answers `{"error": "server-error", "message": "…", "stack": "…"}`.

The app shows these details in place of the screen, also when it had a good copy before, so the problem is seen on the device where it happens. When the server sent `JOTL-Live`, the screen comes back by itself once the file is fixed. Connection errors keep the cached copy, as in §5.
