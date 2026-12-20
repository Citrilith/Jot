# Standalone image galleries

Serve `gallery.mjs`, `viewer.mjs` and `gallery.css` from the same host
directory. The first two can also be bundled as one ES module. No screen
model, Wasm, carousel, React or external service is needed.

Use an image link for a working fallback. A Jot link such as
`> link [url="/ridge.webp" data.gallery="walks" data.photo="ridge"]: Ridge <`
provides these attributes in a prerendered fragment. Host buttons can use
the same attributes, including buttons added after startup. Give buttons
`type="button"` and `aria-haspopup="dialog"`. Preserve normal link targets
for downloads and modified clicks.

```html
<link rel="stylesheet" href="/host/gallery.css">
<article id="book">
  <a href="/ridge.webp" data-gallery="walks" data-photo="ridge">Ridge</a>
</article>
<script type="module">
  import { attachGalleries } from '/host/gallery.mjs'
  const reader = document.getElementById('book')
  const photos = attachGalleries(reader, {
    walks: [
      {id:'ridge', src:'/ridge.webp', alt:'Lake below a ridge', title:'Ridge', caption:'The upper trail.'},
      {id:'coast', src:'/coast.webp', alt:'Sea stacks at sunset', title:'The coast'},
    ],
  })
</script>
```

## Selection and cleanup

Each gallery has its own unique, nonempty string IDs. Image source and
meaningful alt text are required. Title, plain caption and paired positive
dimensions are optional. Use a trusted catalog. The markup selects an entry,
never a source URL. Missing entries and unsupported modal dialogs leave the
link alone.

- `photos.open('walks','coast',pinButton)` opens the image from a custom
  control. The exact connected trigger gets focus on close. Avoid placing a
  second click handler on an already delegated trigger.
- `photos.value` is the current `{gallery,id}` or `undefined` when closed.
  `photos.select('ridge')` commits a selection in the open gallery.
- `photos.update(catalog)` validates a full replacement, retaining selection
  by ID through reorders. Removing that ID closes the dialog.
- Pass `{onChange(value), onClose(value)}` as options to observe selection
  and dismissal. In controlled mode add `onRequest(next,accept)`. Next,
  previous and swipe wait for `accept()`. A newer request, host selection,
  update or close invalidates older approvals. No change is sent back for
  setting the same ID.
- `photos.close()` restores focus. Call `photos.dispose()` before removing
  the owner. Use one attachment per root.

The default options are `{layout:'lightbox',loop:true}`. A full viewport
layout is available with `layout:'full'`. The lightbox button expands it to
the viewport. Device fullscreen depends on browser support. Keyboard users
can use arrows, Home, End, +, −, 0 and Escape. A single finger swipes. At
higher zoom the browser handles touch panning instead.

The dialog inherits theme settings from its host. A normal reader appends
it within the reader. A Jot screen uses the document body so the modal
does not change the hydrated subtree. Pass `host` to choose another
unmanaged element in the same document. Override `--jot-gallery-surface`,
`--jot-gallery-ink`, `--jot-gallery-muted`, `--jot-gallery-accent`,
`--jot-gallery-matte` and `--jot-gallery-radius` on that ancestor. For
tests, target `dialog[data-jot-gallery]` and its `data-piece` attributes
`image`, `caption`, `image-details`, `back`, `forward` and `close`.

Run `node --test jotkit/tests/gallery.mjs jotkit/tests/dom.mjs`. The
hydration suite checks attaching a screen with an already open gallery.
