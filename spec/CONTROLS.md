# Jot controls · 0.6 preview

Open **Components** on the Jot website. Choose an example, use **Try edit**, and compare the source with the live preview. Choose **Try edit** again to switch back. A failed edit leaves the last working preview in place. Fix the highlighted line or use **Reset**. The editor keeps a separate draft for each example and layout in this tab. Save your changes before you reload.

**Save web app** includes the current source, preview runtime, theme and example artwork in one offline HTML file. It starts with fresh application state. **Download Jot file** saves the source alone. The gallery uses an illustrated theme for its three trail cards. The ordinary CLI preview uses the default Citrilith theme.

## Choose a layout

Use the row above the preview to switch layouts. Each choice edits the Jot you can download. The gallery remembers the draft for each layout until you reload. The same **Style** palette can be used across layouts. If you edited the appearance by hand, the gallery keeps your rule. The examples below link to the corresponding views in the offline gallery.

| Control | Pick a layout | Try this |
| --- | --- | --- |
| Carousel | [Classic](index.html#carousel) · [Cards](index.html#carousel/cards) · [Gallery](index.html#carousel/gallery) · [Spotlight](index.html#carousel/spotlight) | Tap a photo in each layout. Cards opens a lightbox and Spotlight adds trail details. |
| Drawer | [Right](index.html#drawer) · [Left](index.html#drawer/left) · [Sheet](index.html#drawer/sheet) · [Float](index.html#drawer/floating) · [Full](index.html#drawer/full) | In Full, choose a distance twice. **Done** dismisses the panel. |
| Tabs | [Segmented](index.html#tabs) · [Line](index.html#tabs/underline) · [Pills](index.html#tabs/pills) · [Tiles](index.html#tabs/tiles) | Check an item in Packing, then switch to Line. Use the arrow keys to change panels. |
| Accordion | [Grouped](index.html#accordion) · [Cards](index.html#accordion/cards) · [Plain](index.html#accordion/plain) | In Cards, try the edit that lets two questions stay open. |
| Pagination | [1 2 3 … 24](index.html#pagination) · [1 … 24](index.html#pagination/ends) · [1 / 24](index.html#pagination/count) | Jump to page 24, switch to the count and go back one page. |

In the gallery ZIP, open a file in `layouts/` directly or start with its matching `.jot` file. **Try edit** is reversible. Switching between compatible layouts changes the presentation in place. Changes to content, actions or bindings can start a fresh instance.

### Pick a starting point in Jot

- `carousel.slideshow` presents one slide. `carousel.snap` shows a hint of the next card. `carousel.gallery` uses thumbnail buttons from an image or the example’s artwork, with numbers as a fallback. `carousel.spotlight` uses a position count. Gallery and Spotlight default to showing both controls and position. Use `controls=false` or `indicators=false` to hide either. These two layouts take the full slide width.
- Add `fullscreen` to use the viewer paired with your carousel. The gallery enables it on all four layouts. Use the corner button or tap a picture. Swipe or press the arrow keys to browse. Tap once to hide the controls, zoom with the magnifier and pan, or use the device full-screen button where available. Close with ×, Escape or a downward swipe. You return to the image you were viewing. Remove `fullscreen` to opt out. Style the opener with `part.expand`.
- `drawer` accepts `edge=start`, `edge=end` or `edge=bottom`. Start and end follow the reading direction. Set `presentation=floating width=334px` for an inset panel. `presentation=full` fills the available view and takes no width. Add `keepOpen cancel="Done"` for several changes in a row. Each successful action still applies immediately. Done closes the panel without committing a second time.
- Use `tabs` or `tabs.segmented` for the default. `tabs.underline`, `tabs.pills` and `tabs.tiles` keep the same `tab` children, keys and keyboard navigation.
- Use `accordion` or `accordion.grouped`, `accordion.cards` or `accordion.plain`. `multiple` controls how many answers can be open.
- Set `window=1` through `window=7` for a moving page range with both endpoints. A compact count uses `pagination.compact` without `window`. Previous and Next remain available, with optional `previous` and `next` labels.

### Use your own images

Each carousel has a matching viewer. You can also choose one independently with `viewer`. For example, `carousel.gallery [viewer=lightbox]` keeps the thumbnails on the page and opens a lightbox. Either `fullscreen` or `viewer` enables image viewing. An explicit `fullscreen=false` disables it.

| On the page | Matching viewer | Try it |
| --- | --- | --- |
| Classic, paged or default | `viewer=full` | Use the large navigation arrows. |
| Cards (`carousel.snap`) | `viewer=lightbox` | Open a picture above the page, expand it or tap outside to return. |
| Gallery | `viewer=filmstrip` | Jump straight to a picture using the thumbnail strip. |
| Spotlight | `viewer=details` | See the slide heading and short text over the picture. Tap to hide them. |

The details overlay uses the first line before a heading as a short label and the other lines as facts. Buttons and fields stay on the original card. Supply meaningful image alternatives even when the card has a heading.

In a local web project, put the files next to the built page. Use `image` as a slide or put it inside a card. The editor's offline sandbox uses bundled illustrations and blocks file and network loads. Slides without pictures have no expand button. Only pictures appear in the viewer.

```jot
>> document:
  > carousel.gallery [fullscreen loop aria.label="Trip photos"]:
    !> image [src="coast.jpg" alt="A white sailboat below the cliffs"]
    !> image [src="ridge.jpg" alt="Snow above Juniper Ridge"]
  < carousel
<< document
```

## Start a project

The native Mac kit includes all twelve starters. From inside the extracted `Jot` folder, run the following commands. The local preview uses only the included executable.

```sh
./jot init trips --example drawer
./jot dev trips/main.jot
```

Replace `drawer` with any starter name below. To change a drawer into a bottom sheet, change `edge=end` to `edge=bottom`. Open it, choose a distance, and check that the trigger still reflects the choice.

| Starter | What it handles | How to customize it |
| --- | --- | --- |
| `accordion` | One open question at a time | Add `multiple` and open two answers. |
| `disclosure` | One expandable section | Add `open` to start expanded. |
| `breadcrumbs` | Navigation landmarks and the current page | Use `separator` or provide `slot.separator`. End with text. |
| `tabs` | Arrow keys, Home, End and panel visibility | Give one `tab` the `selected` attribute. Use keys for reorderable tabs. |
| `pagination` | Page changes, range checks and compact controls | Bind an Int with `bind=&page`. Derive the visible slice with `skip` and `take`. |
| `carousel` | Scrolling, previous and next, position dots and looping | Add `slot.previous` or `slot.next`. Opt into `auto` only when appropriate. |
| `popover` | Anchored content, outside press and Escape | Put ordinary Jot buttons inside. Supply `slot.trigger` to show the current value. |
| `drawer` | A modal edge panel | Choose `start`, `end` or `bottom`. Set `title` and `cancel`. |
| `dialog` | A modal choice with a safe initial focus | Keep the destructive action on a separate button. Give `cancel` a meaningful label. |
| `toast` | A temporary status or error with optional actions | Include an Undo button. Handle `on.dismiss` to clear your notice state. |
| `tooltip` | Contextual help on a button | Use `tooltip.help` for a separate help control. Give the hint a title, a preferred side and a hover delay. |
| `drag` | Moving a typed value between destinations | Add a destination and the move menu grows with it. Add extra commands in `slot.actions`. |

## Replace the content of a control

```jot
>> document:
  > carousel.slideshow [controls indicators loop aria.label="Walks"]:
    > card:
      > heading.2: Opal Cove <
    < card
    > card:
      > heading.2: Juniper Ridge <
    < card
    > slot.next:
      > text: Explore → <
    < slot
  < carousel
<< document
```

A slot provides Jot content at a named position. The carousel still owns the button, its accessible name and how it advances. Put a slot directly inside its owner and supply each slot at most once. A trigger, separator or arrow accepts noninteractive content. A nested button would create two competing controls. The move menu's `actions` slot can contain additional buttons.

## Let the application own the result

```jot
>> script:
  state saved = false
  state notice = false
  action save() {
    saved = true
    notice = true
  }
  action dismiss() { notice = false }
  action undo() {
    saved = false
    notice = false
  }
<< script

>> document:
  > button.primary [on.press=@save]: {if &saved { "Saved" } else { "Save trail" }} <
  ~ if (&notice):
    > toast.success [on.dismiss=@dismiss]:
      > text: Walk saved <
      > button.link [on.press=@undo]: Undo <
    < toast
  ~<
<< document
```

Closing the notification leaves the walk saved. Undo reverses the app change. A simple message defaults to five seconds. A notification with a button stays open until dismissed unless you set a duration such as `8s`. Use `0ms` for manual dismissal. Supply a new `key` when the same text represents a new event.

## Show where you are

Use `link` for a URL or `button.link` for a change inside the app. End the path with ordinary text. Try **Coast**, then **Open Opal Cove**.

```jot
>> script:
  state place = "Opal Cove"
  action visit(name: String) { place = name }
<< script

>> document:
  > breadcrumbs:
    ~ if (&place != "Coast"):
      > button.link [on.press=@visit("Coast")]: Coast <
    ~<
    > text: &place <
  < breadcrumbs
  ~ if (&place == "Coast"):
    > button [on.press=@visit("Opal Cove")]: Open Opal Cove <
  ~ else:
    > text: A short loop past the lighthouse. <
  ~<
<< document
```

The path sits directly on the page. Parent labels use muted text and the current page has a stronger weight. On the web, press Tab to focus **Coast** and Enter to go there. Focus moves to the current location and the next Tab reaches **Open Opal Cove**. The separator is decorative. You can change it with `separator="/"` or supply a `slot.separator`.

## Choose how many page numbers to show

```jot
>> script:
  state page = 1
<< script

>> document:
  !> pagination [pages=24 window=3 bind=&page aria.label="Walks"]
<< document
```

| Setting | Page 1 | Page 12 | Page 24 |
| --- | --- | --- | --- |
| `window=3` | 1 2 3 … 24 | 1 … 11 12 13 … 24 | 1 … 22 23 24 |
| `window=1` | 1 … 24 | 1 … 12 … 24 | 1 … 24 |

`window` takes a fixed integer from 1 to 7. It counts consecutive pages including the current one. For an even window the extra page goes on the next side when possible. The first and last pages are always reachable. An ellipsis marks a gap and is never a button. On narrow screens the numbers can take their own row above Previous and Next. Omit `window` to let the host switch to a compact page count.

The number of records per page is independent. For a list of walks, `walks.skip((page - 1) * size).take(size)` selects the current slice. Changing `window` leaves that slice alone.

## Give a button a hint

```jot
>> script:
  state following = false
  action toggle() { following = !following }
<< script

>> document:
  > button.primary [on.press=@toggle aria.pressed=&following tooltip="Follow to hear about new walks." tooltip.title="Trail updates" tooltip.help tooltip.delay=300ms tooltip.placement=top]: {if &following { "Following" } else { "Follow" }} <
<< document
```

A plain `tooltip="…"` still works. Add `tooltip.help` to offer a separate question mark. Tapping it leaves the primary action alone. The hint and optional title can both come from JotScript expressions. Keep any essential instruction visible on the page.

| Setting | Meaning |
| --- | --- |
| `tooltip.title` | A short, optional heading. Both title and body are plain text. |
| `tooltip.help` | A second button that opens the hint. Its accessible name follows the action label. |
| `tooltip.placement` | Prefer `auto`, `top`, `bottom`, `start` or `end`. The host can flip the hint to keep it on screen. |
| `tooltip.delay` | Wait this long before revealing a pointer hint on the web. The default is 350 ms. Focus and a tap on help are immediate. The Mac uses system timing for native pointer help. |

Use Escape or tap outside to close a hint. The web hint stays open while the pointer moves over it. A hint cannot contain interactive children. Use a popover for choices, links or buttons. The web and Apple hosts support `part.help` and `part.tooltip`. Native popovers keep system geometry, including their corners and arrow.

## Move an item

```jot
>> script:
  state stage = "Today"
  let task = "Pack the picnic"
  let lists = ["Today", "Later", "Done"]

  action move(to: String, item: String) {
    if item == task { stage = to }
  }
<< script

>> document:
  ~ for (&lists as $list):
    > card [key=$list aria.label=$list on.drop=@move($list)]:
      > heading.3: $list <
      ~ if ($list == &stage):
        > flex [dir=row align=center drag=&task aria.label=&task]:
          > text [grow=1]: &task <
        < flex
      ~<
    < card
  ~<
<< document
```

The destination supplies `to`. Jot appends the source's value as the last argument. A record works too. The two ends must agree on its type. The source and each destination need an accessible label. Drag the whole item or the grip. On a touchscreen, hold the card before moving it to preserve ordinary scrolling. The web host also accepts a straight horizontal drag between columns. Activate the grip by keyboard or touch to choose a destination. All paths send the same request. Transfers stay inside one mounted screen. Files, external data and reordering within a list need separate handling.

## Customize the look

In **Drag and drop**, move **Pack the picnic** to **Done**. The counter advances to two. Open **Style**, choose **Juniper**, then choose **Edit style**. The whole screen changes palette and both completed cards stay in place. The line `>> meta [theme=juniper]` sets the palette. This rule at the end of the file changes the grip.

```jot
>> style:
  .accent [bg=brand color=onBrand borderColor=accent radius=sm]
<< style
```

The draggable element uses `part.handle="accent"`. The host supplies the grip and its menu. The class only changes the grip. In the carousel, `part.previous="accent"` and `part.next="accent"` share one rule. Try changing `radius` to `xl`. Use **Try edit** to put your own Jot inside the next button, keeping its keyboard behavior.

- **Citrilith** restores the original palette. Try **Ocean**, **Juniper**, **Sunset**, **Iris** or **Graphite**. Each palette includes light and dark versions. Use the moon or sun to compare them. After you customize that rule yourself, the picker leaves the hand-written values alone.
- Style-only edits preserve application state and the mounted view. For example, switch to slide two or check a packing item before editing a color. **Run** and **Reset** explicitly start over. Changing a handler or content also starts a new instance.
- **Download Jot file** keeps your edits in a portable source file. **Save web app** includes the illustrated browser theme and starts a new session when opened.
- Set `part="cove"` to expose an authored element to a theme. The gallery uses these names for the trail artwork. Use `part.trigger`, `part.panel` or another public piece to style a control in Jot. Use a slot for custom content. Projects can also import components with typed props and events.

## What runs where

These programs use Jot 0.6 in the local profile. The preview runs checked code in a Rust interpreter compiled to WebAssembly. The full compiler builds Rust models for native programs and WebAssembly. Both carry the same interaction data. Web rendering supplies focus, popup placement, scroll position, timers and pointer tracking. The Apple adapter uses SwiftUI controls, including sheets, disclosure groups and native drag transfers. Platform presentation and the illustrated browser theme differ.

Local control state such as the open disclosure, active tab, focused element and current slide belongs to the mounted host. Application state such as the selected page, saved walks and task list belongs to JotScript. A host snapshot contains the latter. A host must check the current revision when sending an event. Jot rejects an expired request, disabled control, mismatched transfer or page outside `1...pages`. A failed action or invalid next screen leaves the prior model intact.
