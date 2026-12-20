# Example JOTL server: the Lumen storefront, live

A small Node server ([`server.mjs`](./server.mjs)) for the Flutter example app in [`flutter/jotl_flutter/example`](../../flutter/jotl_flutter/example) running in remote mode. Every screen is a `.jot` template in [`screens/`](./screens), rendered per request with data from an in-memory catalogue and cart ([`store.mjs`](./store.mjs)). Edit a screen and the running app shows the change on its next load, with no rebuild and no app release.

| Route | Screen | What it shows |
|---|---|---|
| `/` | [`index.jot`](./screens/index.jot) | Collections and products from data (`~ for`), badges (`~ if`), "Add to cart" (`@post`), the newsletter form |
| `/collections/:id` | [`collections/[id].jot`](./screens/collections/%5Bid%5D.jot) | A collection's products |
| `/products/:id` | [`products/[id].jot`](./screens/products/%5Bid%5D.jot) | Product detail; `@back` returns |
| `/cart` | [`cart.jot`](./screens/cart.jot) | Cart lines, "Remove", and a checkout form posting to `/checkout` |
| `/orders/:id` | [`orders/[id].jot`](./screens/orders/%5Bid%5D.jot) | The order confirmation that `/checkout` navigates to |

The `@post` actions are `/cart/add` (answers `422` for a sold-out product, so the app shows an error), `/cart/remove`, `/subscribe` and `/checkout` (answers `{"navigate": "/orders/1001"}`). The others answer `204`, and the app reloads the screen. Prices are formatted in the loader; JOTL has no arithmetic (D36).

## Run it

From the repository root:

```bash
npm ci && npm run build                     # builds the compiler and jotlang-server

cd flutter/jotl_flutter/example
flutter build web --dart-define=JOTL_SERVER=/jotl --no-web-resources-cdn
cd ../../..

node examples/server/server.mjs             # http://127.0.0.1:8787
```

The server answers JOTL requests under `/jotl` and serves the web build at `/`, so the app and its screens share an origin and need no CORS. It checks every screen at startup and prints the diagnostics of any that fail. Environment variables: `PORT` (8787), `HOST` (127.0.0.1), `SCREENS_DIR`, `WEB_DIR` and `NODE_ENV=production` (generic error answers, no diagnostics).

Try it: change the heading in `screens/index.jot` and save. The app updates by itself within a second. Then misspell a tag (`> heding.3:`): the app shows the file, line and message, and fixing it brings the screen back.

### On a phone

The quickest way needs nothing installed on the phone. Build the web app as above, then run the server on your computer with `HOST=0.0.0.0`:

```bash
HOST=0.0.0.0 node examples/server/server.mjs
```

It prints the computer's address on your network, such as `http://192.168.1.20:8787`. Open that address in the phone's browser while the phone is on the same Wi-Fi. If it does not load, allow Node through the computer's firewall for port 8787. Edit a screen in `examples/server/screens` and reload the page on the phone to see the change.

To run the app natively, point it at the same server:

```bash
cd flutter/jotl_flutter/example
flutter run --release --dart-define=JOTL_SERVER=http://192.168.1.20:8787/jotl # iPhone on USB: the address the server printed
flutter run --dart-define=JOTL_SERVER=http://127.0.0.1:8787/jotl              # iOS simulator
flutter create --platforms=android .                                          # once, for Android
flutter run --dart-define=JOTL_SERVER=http://10.0.2.2:8787/jotl               # Android emulator (10.0.2.2 is the host)
```

The iOS project is in the repository. Before the first install, turn on Developer Mode on the iPhone (Settings → Privacy & Security), and sign in to Xcode with an Apple ID (Xcode → Settings → Accounts; a free one works). `flutter run` picks the signing identity itself. On first launch, iOS asks whether Lumen may use the local network: allow it. The app's `Info.plist` sets `NSAllowsLocalNetworking`, which allows plain HTTP to local addresses only. Use `--release`: a debug build on an iPhone only opens while `flutter run` is attached. With a free Apple ID the installed app stops opening after 7 days; run it again to reinstall.

Plain HTTP is for development only. Android blocks cleartext traffic by default: allow it in a debug-only manifest (`android/app/src/debug/AndroidManifest.xml`, `android:usesCleartextTraffic="true"` on `<application>`), never in the release one. In production, serve over HTTPS.

Without `JOTL_SERVER` the app shows the bundled G1 storefront. With it, that bundled screen is the offline fallback for `/` on a first launch with no connection.

## End-to-end test

[`e2e.mjs`](./e2e.mjs) starts this server on a copy of `screens/` and drives the web build in Chromium through the app's accessibility tree. It checks:

1. the storefront renders data from the server
2. `@post` adds to the cart and the screen reloads with the new count
3. a form posts its fields (the newsletter sign-up)
4. `@navigate` opens a product page and `@back` returns
5. checkout posts the form and navigates to the order
6. editing a `.jot` on the server updates the running app by itself, with no rebuild and no refresh
7. a mistake in a `.jot` shows its file, line and message in the app, and fixing it brings the screen back
8. the phone layout comes from the same server
9. with the server stopped, screens come from the cache, and an unseen screen shows the error view

After the build steps above:

```bash
npm install --no-save playwright && npx playwright install chromium   # once
node examples/server/e2e.mjs        # SHOTS_DIR=dir keeps the screenshots; E2E_PORT (8790)
```

CI runs it in the `e2e` job.
