import 'package:jotl_flutter/remote.dart';
import 'package:material_ui/material_ui.dart';

// Generated from examples/storefront/storefront.jot:
//   npx jotlang compile examples/storefront/storefront.jot --target flutter-dart \
//     -o flutter/jotl_flutter/example/lib/storefront.jot.dart
import 'storefront.jot.dart';

/// The JOTL server to load screens from, e.g. `--dart-define=JOTL_SERVER=/jotl`
/// on the web (same origin) or `http://10.0.2.2:8787/jotl` in the Android
/// emulator. Without it, the app shows the bundled storefront (G1).
const String jotlServer = String.fromEnvironment('JOTL_SERVER');

void main() => runApp(const StorefrontApp());

final ThemeData _theme = ThemeData(colorSchemeSeed: const Color(0xFF8A5A2B));

class StorefrontApp extends StatelessWidget {
  const StorefrontApp({super.key});

  @override
  Widget build(BuildContext context) {
    if (jotlServer.isNotEmpty) return RemoteStorefrontApp(baseUrl: Uri.base.resolve(jotlServer));
    return MaterialApp(
      title: 'Lumen — JOTL storefront',
      debugShowCheckedModeBanner: false,
      theme: _theme,
      home: const StorefrontPage(),
    );
  }
}

/// Server-driven mode: every screen comes from the JOTL server, so layout,
/// copy, data and flows change there without an app release. The bundled
/// storefront is the fallback for a first launch offline.
class RemoteStorefrontApp extends StatefulWidget {
  const RemoteStorefrontApp({super.key, required this.baseUrl});

  final Uri baseUrl;

  @override
  State<RemoteStorefrontApp> createState() => _RemoteStorefrontAppState();
}

class _RemoteStorefrontAppState extends State<RemoteStorefrontApp> {
  final GlobalKey<ScaffoldMessengerState> _messenger = GlobalKey<ScaffoldMessengerState>();

  void _show(String message) {
    _messenger.currentState
      ?..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(message), behavior: SnackBarBehavior.floating));
  }

  @override
  Widget build(BuildContext context) {
    return JotlRemote(
      baseUrl: widget.baseUrl,
      fallbacks: <String, JotlDocument>{'/': StorefrontView.document},
      theme: const JotlTheme(maxContentWidth: 1280),
      imageBuilder: jotlPlaceholderImage,
      // Host actions: the ones the app implements itself (search, share, …).
      onEvent: (JotlEvent e) => _show('on.${e.event}: ${e.action.source}'),
      onLink: (String url, JotlNode node) => _show('link: $url'),
      child: MaterialApp(
        title: 'Lumen — JOTL storefront',
        debugShowCheckedModeBanner: false,
        theme: _theme,
        scaffoldMessengerKey: _messenger,
        home: const JotlRemoteScreen(path: '/'),
      ),
    );
  }
}

/// The storefront screen. The layout comes from the JOTL document; the app
/// supplies the theme, images and what actions and links do.
class StorefrontPage extends StatelessWidget {
  const StorefrontPage({super.key});

  void _show(BuildContext context, String message) {
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(message), behavior: SnackBarBehavior.floating));
  }

  // A real app would dispatch on e.action.name; the demo shows what arrived.
  void _onEvent(BuildContext context, JotlEvent e) =>
      _show(context, 'on.${e.event}: ${e.action.source}${e.value == null ? '' : ' with ${e.value}'}');

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: SafeArea(
        child: Builder(
          builder: (BuildContext context) => StorefrontView(
            theme: const JotlTheme(maxContentWidth: 1280),
            imageBuilder: jotlPlaceholderImage,
            onEvent: (JotlEvent e) => _onEvent(context, e),
            onLink: (String url, JotlNode node) => _show(context, 'link: $url'),
          ),
        ),
      ),
    );
  }
}
