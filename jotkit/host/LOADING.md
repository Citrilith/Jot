# Loading layouts

A resource boundary already supports a custom loading view, refresh and typed errors. Local builds can opt into a skeleton for the first wait. This is a compiler and browser theme preview, with no new syntax or changes to default bubbling.

```sh
jot build main.jot --target wasm --shared-host --skeletons -o build/feed
```

Compile an existing local screen with a [resource store](../../spec/JOTSCRIPT.md) and [service contract](../tests/resources/api.json). Mount the resulting model with a trusted [loader](../README.md#run-service-reads). A standalone build cannot guess the application's service endpoint. The native CLI supports the flag on web, Wasm, Rust and native builds and on `jot dev --target web`. Initial HTML and interpreter previews are excluded. The equivalent TypeScript compiler option is `compileLocal(source, { ...settings, skeletons: true })`.

## Let the layout guide the first frame

This fragment uses the [example account store](../tests/resources/feed.jots). Import `account` and `ApiError` as in [the feed screen](../tests/resources/feed.jot).

```jot
~> boundary:
  > card [gap=sm]:
    > heading.2: &account.user.name <
    ~> for (&account.notifications as $notice):
      > text: $notice.title <
    <~
  < card
~> refreshing:
  > text [aria.live=polite]: Checking for new notices… <
~> catch (issue: ApiError):
  > text [aria.live=polite]: Couldn’t load notifications. <
  > button [on.press=@resource.retry]: Retry <
<~
```

The loading layout keeps the card, gap, heading and three estimated text rows. The compiler copies static layout properties and their responsive overrides. It drops text, values, events, URLs, IDs and parts. It never evaluates another binding or starts an additional request to create shapes. A conditional or opaque component gets one line. Nested repeats use one inner row. Each generated layout is limited to eight levels and a budget of 48 projected nodes.

A static `data.skeleton="square"` on a custom surface lets the compiler reserve a square instead of expanding its fallback list. Other browser hints are `title`, `line`, `caption`, `control`, `field`, `avatar` and `media`. An image can supply its own fixed ratio. Hints use existing data attributes. Check for collisions with application metadata before opting in.

## Provide your own loading design

Insert this branch before `~> refreshing:` to replace the automatic layout.

```jot
~> loading:
  > text [aria.live=polite]: Opening notifications… <
  > flex [aria.hidden=true data.skeleton="title"]:
  < flex
  > flex [aria.hidden=true data.skeleton="line"]:
  < flex
```

An explicit loading arm also keeps control of unhandled waits in its descendants. Use a custom branch for localized text or a layout the compiler cannot infer. Place the status outside the hidden shapes. The browser styles an empty, hidden flex with a recognized hint. A real button, a named host part or a loaded surface with visible children keeps its own behavior.

The generated status is a single polite English message per waiting boundary. The shapes are hidden from assistive technologies. In the supplied browser theme they reserve space immediately and fade in once after 120 ms. Reduced motion uses a static layout. The native model produces the same inert nodes. Other renderers must supply matching shape styles to show more than the loading text.

## What to test before shipping

- A fast success, a slow success, a failed first read and a successful retry.
- A same-key refresh preserves confirmed content and drafts. A failed refresh leaves the previous content available with a recovery path.
- A different identity never borrows the previous user's content. Leave a waiting screen, return and deliver the old reply.
- Check keyboard navigation and the actual accessibility tree on the target. Compare the loading and loaded sizes at real viewport widths. Dynamic text, list length and platform fonts can change the layout.

## Check the experience before running it

```sh
jot check --ux
jot check main.jot --ux --deny-warnings --json
```

The standalone checker runs these optional checks after a successful source check. Each warning includes a source range and a suggested fix. Ordinary checks keep the same acceptance rules. `--deny-warnings` makes all warnings fail the check, including warnings from the standard compiler.

| Warning | What to check |
| --- | --- |
| `ux-resource-boundary` | A resource read relies on the generic root fallback. A boundary can restrict the wait to one section. |
| `ux-resource-catch` | No enclosing catch matches the declared service error. Import its type and provide a recovery. A parent can handle failed child reads. |
| `ux-loading-status` | A custom loading branch needs a short, visible live announcement alongside the hidden shapes. |
| `ux-skeleton-hint` | The hint is dynamic or unrecognized. Use a static shape from the list above. |
| `ux-skeleton-hidden` | An empty custom shape lacks `aria.hidden=true`. |
| `ux-hidden-control` | An ancestor hides an interactive child from assistive technology. Hide decorative content only. |

The checks inspect the entry markup, including reads behind derived values. They consider possible paths, including branches that may never run. A fallback uses its parent’s error handling. Service writes, actual screen reader announcements, visibility controlled by styles, host behavior and imported child layouts need independent testing. No loader or action runs during a check.
