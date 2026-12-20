# jotl_flutter

Renders [JOTL](../../README.md) v0.5 documents as native Flutter widgets.

The JOTL compiler turns a `.jot` file into a versioned JSON IR (`"jotl": "0.5"`). This package reads that IR at runtime and builds widgets from it, so a server can send new screens to a released app. The host app's theme owns the look; the document carries structure and semantic variants (`button.primary`, `card.bordered`, `grid.flow`).

Requires Flutter 3.47 or later. The package depends on `material_ui` (see D30 in [`spec/DECISIONS.md`](../../spec/DECISIONS.md)).

## Usage

The compiler offers two forms. Both render through `JotlView`.

```bash
# IR, loaded or received at run time
npx jotlang compile screen.jot --target ir -o screen.ir.json
# A Dart file with the IR embedded and a ScreenView widget wrapping JotlView
npx jotlang compile screen.jot --target flutter-dart -o lib/screen.jot.dart
```

With the IR:

```dart
import 'package:jotl_flutter/jotl_flutter.dart';

final JotlDocument doc = JotlDocument.parse(irJsonString);

JotlView(
  document: doc,
  onEvent: (JotlEvent e) {
    // e.event is 'press', 'submit', 'change', …; e.action is the @action from the document.
    print('${e.event} → ${e.action.name} ${e.action.args}');
  },
  onLink: (String url, JotlNode node) => openUrl(url), // your navigation code
  imageBuilder: (context, src, node) => Image.asset(src),
);
```

| Option | Purpose |
|---|---|
| `theme` | `JotlTheme`: spacing scale, flow-grid and carousel defaults, maximum content width |
| `onEvent` | Called for `on.press`, `on.submit`, `on.change`, `on.input`, `on.focus`, `on.blur` |
| `onLink` | Called for `link` elements and `#'text'[url=…]` |
| `imageBuilder`, `iconResolver` | Map `src` and icon names to your assets |
| `scrollable`, `padding`, `width` | Layout of the view itself; `width` overrides the viewport width used for responsive overrides |

The generated `ScreenView` (named after the file) takes the same options except `document`.

`jotlPlaceholderImage` is an `imageBuilder` for prototypes and tests: a gradient derived from `src` with an icon guessed from the file name, with no network access.

`data.testid` on an element becomes a `ValueKey<String>` on its widget, so widget tests can find it with `find.byKey(const ValueKey('cart'))`. `aria.*` attributes become `Semantics`; on a button, `aria.label` becomes the button's name.

## Local JotKit preview

A local screen runs a trusted compiled model on the device. The optional [local adapter](lib/local.dart) feeds its checked frames into the existing Flutter widgets. The [native transport](lib/native.dart) loads a dynamic library or uses a statically linked model. The network reader still accepts IR 0.5 only. Keep `native.dart` out of a web entry point.

From the repository root, with Rust installed, build the five example libraries and run the native integration tests.

```sh
npm run build --workspace jotlang
for screen in pairs profile registration guests preferences basket studio; do
  node packages/compiler/dist/jotl.mjs build "jotkit/examples/$screen.jot" --target library -o "jotkit/build/$screen"
done
dart jotkit/tests/native.dart
cd flutter/jotl_flutter
flutter pub get
flutter test --dart-define=JOTKIT_INTEGRATION=true
```

A desktop screen can own the compiled model for its lifetime. Pass the absolute library path for the host operating system. For an app that exports the model's symbols use `JotNative.linked()` instead.

```dart
import 'package:flutter/widgets.dart';
import 'package:jotl_flutter/local.dart';
import 'package:jotl_flutter/native.dart';

class Board extends StatefulWidget {
  const Board({required this.libraryPath, super.key});
  final String libraryPath;

  @override
  State<Board> createState() => _BoardState();
}

class _BoardState extends State<Board> {
  late final JotKitController screen;

  @override
  void initState() {
    super.initState();
    final model = JotNative.open(widget.libraryPath);
    screen = JotKitController(model.send, onClose: model.close);
  }

  @override
  Widget build(BuildContext context) => JotKitView(controller: screen);

  @override
  void dispose() {
    screen.dispose();
    super.dispose();
  }
}
```

The application controls storage through `screen.save()` and `screen.restore(snapshot)`. The controller exposes `error` after a failed action. Supply `errorBuilder` for an application-specific message and `onEffect` on the controller to handle navigation and platform commands. Keep the controller alive to share a screen between widgets. Updating its view does not require a server call.

On [local screens](../../jotkit/README.md), the model owns drafts, typed submissions and validation. A form can keep its drafts across steps with `persist`. Pressing Enter in an ordinary single-line field submits its form. On a validation failure, editable fields show inline messages and the first invalid visible control receives focus. The error summary includes failures in hidden steps. Supply `describeError` to translate a structured field error into a local message.

The integration tests exercise these behaviors against compiled Rust on a desktop host. Mobile packaging, plugin integration and device performance need separate verification.

## Screens from a server

`package:jotl_flutter/remote.dart` loads screens from a JOTL server such as [`jotlang-server`](../../packages/server), so layout, copy, data and flows change on the server without an app release. The protocol is in [`spec/PROTOCOL.md`](../../spec/PROTOCOL.md).

```dart
import 'package:jotl_flutter/remote.dart';
import 'package:jotl_flutter/remote_io.dart'; // JotlFileCache (not on the web)

JotlRemote(
  baseUrl: Uri.parse('https://shop.example/app'),
  headers: () async => {'Authorization': 'Bearer ${await auth.token()}'},
  cache: JotlFileCache(cacheDir),                  // screens survive restarts; in memory by default
  fallbacks: {'/': StorefrontView.document},       // bundled screens for a first launch offline
  onEvent: (JotlEvent e) => handleHostAction(e),   // actions that are not built in
  onLink: (String url, JotlNode node) => launchUrl(Uri.parse(url)),
  child: MaterialApp(home: const JotlRemoteScreen(path: '/')),
)
```

- **Built-in actions** (D38) need no app code: `@navigate("/path")` pushes a screen (the system back button works), `@back` pops, `@reload` refetches, `@open(url)` goes to `onLink`, and `@post("/path", …)` sends `{"args": [...], "form": {...}}` and follows the server's answer: new IR, `{"navigate": "/path"}` or `204` to reload (D39). A `link` whose `url` is a path opens that screen. Every other action goes to `onEvent`.
- **Caching.** A screen shows its saved copy at once, then checks the server with `If-None-Match`. It checks again on pull-to-refresh, when the app resumes, and when a screen it opened closes.
- **Live reload** (D42). Against a development server (`createJotlServer({ dev: true })`), every open screen reloads as soon as a `.jot` or data file is saved, with the navigation stack kept. It works in release builds too, since only development servers ask for it; `live: false` turns it off.
- **Errors on the device** (D43). A screen that does not compile shows its problems in place of the screen: `file:line:column`, the message, the hint and the source line. Save the fix and the screen comes back. Production servers send no details, so users never see this view.
- **Offline and failures** (D41). Without the server, a screen shows its cached copy, then the bundled fallback for its path, then `errorBuilder` with a retry button. A failed `@post` keeps the screen and shows a snack bar, or calls `onError`.
- **Newer servers.** In release builds a tag this version does not know renders its children or text, so a screen from a newer server degrades instead of showing an error (`JotlTheme.markUnsupported`, on in debug builds).
- `screenBuilder`, `loadingBuilder`, `errorBuilder` and `routeBuilder` replace the default `Scaffold`, spinner, error view and `MaterialPageRoute`.

## Tests

```bash
flutter pub get
flutter analyze
flutter test
```

`test/remote_test.dart` runs remote mode against a fake server (`MockClient`): loading, `304`, offline cache, fallbacks, version mismatch, navigation, every `@post` answer and form values. The tests render every case in [`conformance/cases`](../../conformance/cases) at 390, 820 and 1280 px and check grid layouts against the rules in the spec. `test/storefront_test.dart` renders [`examples/storefront`](../../examples/storefront) with the SDK's Roboto and Material Icons fonts and compares it with the goldens in `test/goldens` (0.2 % pixel tolerance; Linux only, as in CI); update them with `flutter test --update-goldens test/storefront_test.dart`.

## Example

[`example/`](./example) is a Flutter app that shows the storefront, with actions and links reported in a snack bar. `flutter run -d chrome` in that directory starts it. With `--dart-define=JOTL_SERVER=<url>` it loads its screens from [`examples/server`](../../examples/server) in remote mode instead.
