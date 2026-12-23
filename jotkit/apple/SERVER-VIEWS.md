# Native server views for JotWire

This experimental host renders resolved Jot 0.6 elements as SwiftUI controls. The server can change the order, nesting, labels, styling, navigation, forms and displayed data while the user stays signed in. It cannot download new executable behavior. New device integrations, input capabilities and privileged actions require an app update. This preview has its own envelope and leaves the [0.5 protocol](../../spec/PROTOCOL.md) unchanged.

## Enable a workspace

Add a capability declaration inside the app's existing `# wire` block. [Fieldday](../../examples/fieldday/live/README.md#change-both-layouts-during-a-session) has a complete example.

~~~jd
# serverViews
  root: "/desk"
  updates: notify
  > actions | book | cancel
  > inputs | name | email
~~~

The root is a single local path segment. The compiler limits input and action names to simple identifiers. The local sign-in UI, configured origin, TLS policy, session, credential storage, sign-out confirmation and fallback controls remain under app control. Only enable views for a trusted first-party service. Labels and requests for information still depend on that service.

## Bundle event typography

The signed JotWire configuration for each event can include a `typefaces` dictionary. Add the corresponding TTF resources to the app target before signing. Each value is a resource name without the extension and may contain ASCII letters, digits, underscores and hyphens. For example, a configuration could contain the following entry.

```json
{
  "typefaces": {
    "body": "Reading", "heading": "Display", "control": "UI",
    "brand": "Identity", "part.wordmark": "Identity"
  }
}
```

The event picker and sign-in use `brand`. In a server view, a matching `part.<name>` takes precedence over the element role. A missing or unreadable face falls back to the role or system font. Text scales with Dynamic Type and variable fonts use their weight axis. Monospaced content and system navigation keep their native typography. The server can select a part, but only the installed application supplies the fonts. See the [CitrusCon example](../../examples/citruscon/README.md#use-citrilith-fonts-in-a-private-build).

## Drive native navigation from the document

The local and server-driven paths share a SwiftUI navigation stack. The app's `navigation.menu` declares titles, symbols and shortcuts. A server view exposes a command by rendering exactly one validated link with the corresponding `part`. For example, Fieldday's `organize` link gives organizers a calendar shortcut. After Hours also supplies an `add` link, which makes the plus button appear. The server must still check access on every request.

- List a header or navigation part in `navigation.replace` to let the host replace it with the toolbar when its destinations are represented there. Unknown actions and ambiguous matches stay inline. A nested `back` link can give way to the system Back button.
- A named navigation group in `replace` with distinct links, an accessible label and exactly one `aria.current=page` can become a native picker. Short lists use a segmented control. Longer labels and accessibility sizes use a menu. Changing the selection replaces that level instead of pushing another screen.
- The host restores the requested path with the current release and a fresh authorized request after Back or a completed edge swipe. Unsaved edits require confirmation before leaving. An unconfirmed write must be resolved before going back.

See [Fieldday's navigation settings](../../examples/fieldday/live/jotkit.jd) and [both server editions](../../examples/fieldday/live/views/).

## Let people choose when to update

Use `updates: notify` to keep the signed-in workspace on its current release. **Update available** offers **Update** and a close button. Closing the toast or waiting ten seconds leaves **Update** in the **Navigation menu** menu. The timer is off with VoiceOver. The host holds the toast during edits, private search results and unconfirmed submissions. Updating from the menu with a dirty form requires confirming that the draft can be discarded. The next sign-in opens the latest release. Omit the setting or use `updates: automatic` to keep the existing immediate behavior.

The server owns the release identifier. Give a release a new revision even when only the content or configuration changed if people should be notified. Keep ordinary records, bookings and availability out of this identifier. This option controls server views only. It cannot postpone changes to live server code or install a new app binary.

1. Open the latest version on the initial GET. For subsequent GETs and POSTs the host sends `JotWire-Layout` with the displayed revision. Resolve that exact version against current authorized data. Always enforce current permissions and validation.
2. Keep `revision` equal to the version actually rendered. When a different release is available, add `availableRevision` with its 64-character lowercase hex identifier. Omit this field when the release is withdrawn. Never include a different user's pre-rendered page in a version cache.
3. Choosing **Update** requests the same path without the pin. The host checks the result before switching. If a third version has superseded the offer, the host offers that version separately.
4. If the requested version is unavailable, return HTTP 409 with `{"code":"layout-expired"}` **before dispatching a form**. The client preserves the last screen and offers an update. For a lost response, continue to honor the original request ID on retry.

Upgrade the server first. A server that ignores the header can leave the workspace waiting for a manual update before data or navigation can refresh.

### Recovering an unanswered submission

A layout can expire after the server commits a change and before the phone gets the reply. A 409 only rules out a write on that particular attempt. To support confirmation after a retry or a process restart, the sign-in response can advertise `"viewReceipts": {"version":1, "actions":["book","cancel"]}`. List only operations that record successful writes. The host intersects this list with its bundled actions.

Before sending a covered form, the host saves only the random 48-character request ID in a file scoped to the service, account and event. An ordinary response clears the ID. A retry in the same session reuses the original request and layout. If that retry hits an expired layout, or if a verified session reopens with a pending ID, the host sends an authenticated, read-only `POST /view/receipt` with `event` and `request`. Return HTTP 200 with both matching IDs and a Boolean `applied`. The server must scope the lookup to the authenticated account, current event and view request namespace. This check is independent of layout versions and does not extend the idle session.

The app reports a confirmed write without applying a new layout automatically. A missing receipt can mean the request is still in flight. The person can check again or dismiss the warning after checking the event. Dismissing clears the saved ID. The app never replays a form on launch, stores submitted fields in this file or treats a missing receipt as permission to send a new write. Search and other unadvertised operations retain their existing in-memory behavior.

## Server contract

1. A successful JotWire login can advertise `"serverViews": 1`. Both sides must opt in. Omit this field to keep the bundled app. Pending offline work takes priority.
2. The native host sends authorized `GET /view` with `JOTL-Accept: 0.6`. A link to `/desk?page=tickets` becomes `GET /view?page=tickets`. Only the root and simple query pairs are accepted. Avoid secrets and personal details in link URLs.
3. Return a JSON response with status 200, `JOTL-Version: 0.6` and `Cache-Control: no-store`. Supply the canonical path, a 64-character lowercase hexadecimal release revision, an object of styles and a resolved document. The revision stays unchanged as event data changes.
4. A form with `on.submit=@post("/desk/book", 1, 0)` sends a bearer-authenticated `POST /view` with the logical path, integer `id`, integer `version`, 48-hex `request` and a `fields` object of named string values. Only an explicit submit button can send it. The host intercepts `/desk/logout`. The server must verify identity, role, operation, fields and current record version for every submission. Persist the request ID and payload with the mutation so retrying a lost response is safe.
5. Return the next screen in the same envelope. For validation errors or conflicts, include the submitted values and `"keepInput": true`. For a private search result use `"transient": true` to prevent automatic GETs from replacing it. Authentication expiry returns HTTP 401, which retires the session.

A minimal response looks like this.

~~~json
{
  "version": 1,
  "path": "/desk",
  "revision": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  "styles": {
    "page": {"background": "#F7F6EE", "foreground": "#211D31"},
    "poster": {"padding": 18, "radius": 12, "background": "#C4B7FC"}
  },
  "document": {
    "jotl": "0.6",
    "children": [
      {"tag": "heading", "variant": "1", "attrs": {"part": "poster"}, "content": ["Common Ground"]}
    ]
  }
}
~~~

## Rendering and recovery

[JotRemotePage](JotRemotePage.swift) checks the envelope, routes, form actions, fields, tree depth, item counts and style values. The native response cap is 512 KiB. Keep expanded pages below 2,048 nodes including text, with fewer than 32 nested levels. Prefer paging for large collections. [JotRemoteView](JotRemoteView.swift) supports semantic containers, headings, text, links, forms, submit buttons and text, email, textarea and select fields. Tags such as grid use native stacks. This profile does not implement CSS, arbitrary scripts, web views or downloaded JotScript.

The optional `native.json` file maps part names to style objects. The `page` entry sets the canvas. Colors use `#RRGGBB` for `background` and `foreground`. Integer `padding`, `gap` and `radius` range from 0 to 40. Type supports `size` from 10 to 54, `design` of default, serif, rounded or monospaced, and `weight` of regular, medium, bold or heavy. Set `axis` to column or row. Rows wrap to fit.

### Optional native presentations

Hosts send `JotKit-Presentations: 1` alongside `JotKit-Visuals: 1`. Only send `presentation` styles to clients advertising both. The [CitrusCon presentation layer](../../examples/citruscon/views/presentations.json) demonstrates the experimental mapping. The names apply to the native server view envelope only.

| Presentation | Purpose |
| --- | --- |
| `search` | Combine a text field and a submit button into one native search control. |
| `segments`, `chips`, `zones` | Show short native pickers or scrolling link choices. The selected zone can also highlight a room. |
| `pair`, `icon`, `row`, `wide` | Use two columns, a labelled icon action, a disclosure link or a full-width button. |
| `billboard`, `stub` | Highlight a header or a ticket code. |
| `directory`, `place` | Filter a list of authorized links on the device or show a text-only summary in a map sheet. |
| `building` | Offer a rotating five-floor cutaway for a five-link navigation group authorized as a picker. |

The cutaway currently has a fixed shell and room layout. Its optional `exhibits` object uses keys `"3"` and `"4"` for arrays of up to 256 integer rectangles per level. Each `[x,y,width,height]` is in a 1200 × 1440 drawing with a top-left origin. The host rejects invalid, out-of-bounds and overlapping rectangles within a floor. A floor change follows the existing validated link. Rotation stays local. Use the underlying links and the individual maps for accessible navigation.

For a form that should post to its current logical route, send `"submitHere": true`. The host reuses the current validated query on the existing view endpoint, including retries. This is useful for keeping a bookmark on its filtered list. The action and input allowlists still apply. Leave this flag off for the default root submission. Server handlers must validate the query and authorize the action on every request.

### Optional native visuals

When the client sends `JotKit-Visuals: 1` on a view request, the server may extend the normal style map. Keep base styles and ordinary links available for earlier hosts. Recheck the header for POST responses as well. The [CitrusCon server](../../examples/citruscon/src/main.rs) merges [visual styles](../../examples/citruscon/views/effects.json) into the base set on each request.

- Set `material` to `thin`, `regular` or `thick`. Use `background`, `edge` and `glow` colors to tint the surface, rim and highlight. Give each surface a legible solid background for Reduce Transparency.
- Set `motion` to `fade`, `rise` or `spring` for entry and press feedback. Reduce Motion skips the animated transitions. Use `alignment` of `leading`, `center` or `trailing`, and `decoration` of `none` or `underline` on links.
- A container style may reference one [model scene](SCENES.md) using `scene` or mount an interactive diagram with `atlas: true`. Use a section, article, aside, flex, bare or header outside forms and inline content. A page can mount up to three scenes and one diagram. The host draws them locally.

For a diagram include an `atlas` object in the response alongside `styles` and `document`. A minimal example using a bundled image follows.

```json
{
  "styles": { "hall": { "atlas": true } },
  "atlas": {
    "label": "Artist Alley",
    "asset": "floor",
    "width": 1200,
    "height": 1440,
    "points": [
      { "id": "A01", "label": "A01 · Vellum & Vale", "url": "/desk?page=expo&booth=A01",
        "x": 360, "y": 311, "w": 41, "h": 35, "selected": false }
    ]
  }
}
```

Place the image at `JotAssets/floor.png` in the signed bundle. To deliver new artwork from the server, set `asset` to the lowercase SHA-256 hex digest of the PNG. The host fetches `/artwork/{digest}` from its configured origin with the current bearer token and checks the MIME type, digest, dimensions and aspect ratio. Use a single-frame PNG of at most 4 MiB and eight million pixels, with each side at most 4096 pixels. Include a regular Jot directory to keep all destinations accessible if the image is unavailable.

Use integer coordinates from the upper-left of the drawing. The 1–256 rectangles must be in bounds, nonoverlapping, have unique IDs and reference valid logical routes. At most one can be selected. The same positions drive inline and expanded views.

### Native bottom tabs

The signed `serverViews` object in the guest configuration can map a Jot navigation group to a native iOS tab bar. For example, [CitrusCon](../../examples/citruscon/ios/attach.py) adds these fields when packaging the extra event.

```json
{
  "tabBar": {
    "part": "tabs",
    "icons": {
      "/desk": "calendar",
      "/desk?page=plan": "bookmark.fill",
      "/desk?page=tickets": "ticket.fill",
      "/desk?page=map": "map.fill",
      "/desk?page=expo": "storefront.fill"
    },
    "shortcuts": { "/desk?page=guide": "book.closed" }
  },
  "selectionParts": ["zones", "schedule"]
}
```

The server controls availability, labels, order and current page using the live Jot links. The signed host supplies symbols by logical path. Use one named, labeled `nav` with distinct enabled links, exactly one `aria.current=page`, two to five tabs and up to two toolbar shortcuts. When a link cannot be represented, the host keeps the regular navigation available. A successful tab change clears the previous destination stack. Ordinary detail links still push a level and support system Back. The tab switch shares the same unsaved-edit and unconfirmed-write handling as other navigation.

A signed `tabBar.sectionParts` can identify a secondary selector that opens a tab at an alternate starting point, such as Artist Alley under Expo. The selector must include the tab root and identify the destination as current.

Use `selectionParts` for named navigation groups such as room and floor choices. Their links update the current level. Atlas points automatically behave as selections. If the revision and artwork are unchanged and the page contains no editable fields, the host keeps the map mounted, including the current zoom and expanded view.

### Password AutoFill

The HTTPS sign-in screen displays both native credential fields. The username is prefilled with the chosen account ID. AutoFill may fill both fields. A mismatch blocks submission until the user selects the correct profile or fixes the username. The password is cleared when submitting or changing profiles. The loopback guest demo has no credential fields.

Set [`ios.associatedDomains`](../cli/README.md#password-autofill-and-associated-domains) in the project manifest to generate the iOS entitlement and the matching website association file. The app signs this setting at build time. Server views cannot change it. The local IP preview has no website association. The [Apple AutoFill workflow](https://developer.apple.com/documentation/security/about-the-password-autofill-workflow) describes how the OS and enabled credential provider choose suggestions.

### Multiple signed events

To add an event choice at sign-in, bundle `JotEvents.json` as an array of objects with a complete `config` and optional `navigation`. Entries share the primary transport, screen, resource and layout. Each has its own storage name and server view policy. The picker is hidden for a single service. With multiple events, sign-in cards show the current choice. The app remembers the chosen storage name on the device. Missing or obsolete preferences fall back to the primary service. Switching events starts a fresh sign-in with empty credentials. Recreate this file each time the base configuration changes. See [CitrusCon’s packaging example](../../examples/citruscon/ios/attach.py).


The active app polls about every three seconds. Service implementations should treat `JotWire-Poll: 1` as passive traffic so it cannot extend idle sessions. A failed or unsupported response keeps the previous valid screen in memory. Navigation and edits supersede outstanding polls. Retry repeats an uncertain submission with the same request ID while the session remains alive. Live forms require connectivity and do not have a durable outbox. In [Fieldday](../../examples/fieldday/live/server/src/pages/native.rs), the same permissions and version checks apply to the HTML forms and the phone.

While signed in to a service with server views, the native host keeps the server document mounted as the main screen. **Work offline** opens the organizer's bundled editor in a sheet. Pending drafts also open this sheet during recovery. Polling for releases pauses until the organizer reconnects, clears any pending changes and chooses **Done**. A service without server views still uses the bundled workspace directly.
