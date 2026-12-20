import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:jotl_flutter/remote.dart';
import 'package:material_ui/material_ui.dart';

// Live reload and the development error screen (D42, D43).

Map<String, Object?> text(String s) => <String, Object?>{
  'tag': 'text',
  'variant': 'body',
  'content': <Object?>[s],
};

Map<String, Object?> button(String label, String action, [List<Object?> args = const <Object?>[]]) => <String, Object?>{
  'tag': 'button',
  'variant': 'secondary',
  'content': <Object?>[label],
  'on': <String, Object?>{
    'press': <String, Object?>{'action': action, if (args.isNotEmpty) 'args': args},
  },
};

String ir(List<Map<String, Object?>> children) => jsonEncode(<String, Object?>{'jotl': '0.5', 'children': children});

/// The body a development server sends for a screen with a compile error.
String renderFailed({String file = 'index.jot', int line = 3, String message = 'Unknown variable "\$nope".'}) => jsonEncode(<String, Object?>{
  'error': 'render-failed',
  'route': '/',
  'file': file,
  'diagnostics': <Object?>[
    <String, Object?>{
      'code': 'JOTL1203',
      'severity': 'error',
      'message': message,
      'hint': 'Did you mean "\$note"?',
      'file': file,
      'line': line,
      'column': 11,
      'endLine': line,
      'endColumn': 16,
      'sourceLine': '  > text: \$nope <',
    },
  ],
});

/// A development server: screens by path, a version that [change] bumps, and
/// `/_jotl/changes`, which waits until the next change.
class LiveServer {
  LiveServer({this.sendLive = true});

  final bool sendLive;
  final Map<String, String> screens = <String, String>{};

  /// Screens that answer with an error: path → (status, body).
  final Map<String, (int, String)> errors = <String, (int, String)>{};
  final List<http.Request> requests = <http.Request>[];
  int version = 1;
  bool changesDown = false;
  final List<Completer<void>> _waiting = <Completer<void>>[];

  String get live => '/app/_jotl/changes?since=$version';

  /// Something changed: answers every waiting poll.
  void change() {
    version++;
    for (final Completer<void> c in _waiting) {
      c.complete();
    }
    _waiting.clear();
  }

  int get polls => requests.where((http.Request r) => r.url.path == '/app/_jotl/changes').length;
  int gets(String path) => requests.where((http.Request r) => r.method == 'GET' && r.url.path == '/app$path').length;

  MockClient get client => MockClient((http.Request r) async {
    requests.add(r);
    final Map<String, String> liveHeader = <String, String>{if (sendLive) 'jotl-live': live};
    final String path = r.url.path.replaceFirst('/app', '');
    if (path == '/_jotl/changes') {
      if (changesDown) throw const SocketException('connection refused');
      if (r.url.queryParameters['since'] == '$version') {
        final Completer<void> wait = Completer<void>();
        _waiting.add(wait);
        await wait.future;
      }
      return http.Response(jsonEncode(<String, Object?>{'version': '$version', 'next': live}), 200, headers: <String, String>{'content-type': 'application/json'});
    }
    final (int, String)? error = errors[path];
    if (error != null) return http.Response(error.$2, error.$1, headers: <String, String>{'content-type': 'application/json', ...liveHeader});
    final String? body = screens[path];
    if (body == null) return http.Response('{"error":"not-found"}', 404, headers: liveHeader);
    final String etag = '"${body.hashCode}"';
    if (r.headers['If-None-Match'] == etag) return http.Response('', 304, headers: <String, String>{'etag': etag, ...liveHeader});
    return http.Response.bytes(utf8.encode(body), 200, headers: <String, String>{'content-type': 'application/json; charset=utf-8', 'etag': etag, ...liveHeader});
  });
}

Widget liveApp(http.Client client, {bool live = true, GlobalKey<JotlRemoteController>? key}) => JotlRemote(
  key: key,
  baseUrl: Uri.parse('https://shop.test/app'),
  httpClient: client,
  live: live,
  child: const MaterialApp(home: JotlRemoteScreen(path: '/')),
);

void main() {
  group('JotlRemoteClient', () {
    test('reads JOTL-Live and waits for changes', () async {
      final LiveServer server = LiveServer()..screens['/'] = ir(<Map<String, Object?>>[text('Hi')]);
      final JotlRemoteClient client = JotlRemoteClient(baseUrl: Uri.parse('https://shop.test/app'), httpClient: server.client);
      final JotlFetched fetched = await client.fetch('/') as JotlFetched;
      expect(fetched.live, '/app/_jotl/changes?since=1');
      final Future<String> next = client.waitForChange(fetched.live!);
      await Future<void>.delayed(Duration.zero);
      server.change();
      expect(await next, '/app/_jotl/changes?since=2');
      expect(server.requests.last.url.toString(), 'https://shop.test/app/_jotl/changes?since=1');
    });

    test('ignores a JOTL-Live header that is not a path on the server', () async {
      final JotlRemoteClient client = JotlRemoteClient(
        baseUrl: Uri.parse('https://shop.test'),
        httpClient: MockClient((_) async => http.Response(ir(<Map<String, Object?>>[]), 200, headers: <String, String>{'jotl-live': 'https://evil.test/x'})),
      );
      expect((await client.fetch('/') as JotlFetched).live, isNull);
    });

    test('reads the diagnostics of a development error body', () async {
      final JotlRemoteClient client = JotlRemoteClient(
        baseUrl: Uri.parse('https://shop.test'),
        httpClient: MockClient((_) async => http.Response(renderFailed(), 500, headers: <String, String>{'jotl-live': '/_jotl/changes?since=4'})),
      );
      try {
        await client.fetch('/');
        fail('expected an error');
      } on JotlRemoteException catch (e) {
        expect(e.message, 'The screen has a problem (index.jot:3:11).');
        expect(e.live, '/_jotl/changes?since=4');
        final JotlServerError error = e.serverError!;
        expect(error.isDevelopment, isTrue);
        expect(error.file, 'index.jot');
        final JotlDiagnostic d = error.diagnostics.single;
        expect(d.location, 'index.jot:3:11');
        expect(d.sourceLine, r'  > text: $nope <');
        expect(e.toString(), contains('index.jot:3:11 error JOTL1203'));
      }
    });

    test('a production error body is not a development error', () {
      expect(JotlServerError.fromJson(<String, Object?>{'error': 'server-error'})!.isDevelopment, isFalse);
      expect(JotlServerError.fromJson(<String, Object?>{'error': 'server-error', 'message': 'database down'})!.isDevelopment, isTrue);
      expect(JotlServerError.fromJson('nope'), isNull);
    });
  });

  group('live reload (D42)', () {
    testWidgets('a change reloads the screen without a tap', (WidgetTester tester) async {
      final LiveServer server = LiveServer()..screens['/'] = ir(<Map<String, Object?>>[text('Version one')]);
      await tester.pumpWidget(liveApp(server.client));
      await tester.pumpAndSettle();
      expect(find.text('Version one'), findsOneWidget);
      expect(server.polls, 1);

      server.screens['/'] = ir(<Map<String, Object?>>[text('Version two')]);
      server.change();
      await tester.pumpAndSettle();
      expect(find.text('Version two'), findsOneWidget);
      expect(server.gets('/'), 2);
      expect(server.polls, 2, reason: 'it waits for the next change');
    });

    testWidgets('reloads every open screen and keeps the navigation stack', (WidgetTester tester) async {
      final LiveServer server = LiveServer()
        ..screens['/'] = ir(<Map<String, Object?>>[
          text('Home'),
          button('Open tote', 'navigate', <Object?>['/tote']),
        ])
        ..screens['/tote'] = ir(<Map<String, Object?>>[text('Canvas tote')]);
      await tester.pumpWidget(liveApp(server.client));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Open tote'));
      await tester.pumpAndSettle();
      expect(find.text('Canvas tote'), findsOneWidget);

      server.screens['/tote'] = ir(<Map<String, Object?>>[text('Waxed canvas tote')]);
      server.screens['/'] = ir(<Map<String, Object?>>[text('Home, edited')]);
      server.change();
      await tester.pumpAndSettle();
      expect(find.text('Waxed canvas tote'), findsOneWidget);
      expect(server.polls, 2, reason: 'one poll for all screens');

      await tester.pageBack();
      await tester.pumpAndSettle();
      expect(find.text('Home, edited'), findsOneWidget);
    });

    testWidgets('unchanged screens are checked with If-None-Match', (WidgetTester tester) async {
      final LiveServer server = LiveServer()..screens['/'] = ir(<Map<String, Object?>>[text('Same')]);
      await tester.pumpWidget(liveApp(server.client));
      await tester.pumpAndSettle();
      server.change();
      await tester.pumpAndSettle();
      expect(server.requests.where((http.Request r) => r.url.path == '/app/').last.headers['If-None-Match'], isNotNull);
      expect(find.text('Same'), findsOneWidget);
    });

    testWidgets('does not poll without JOTL-Live', (WidgetTester tester) async {
      final LiveServer server = LiveServer(sendLive: false)..screens['/'] = ir(<Map<String, Object?>>[text('Prod')]);
      final GlobalKey<JotlRemoteController> key = GlobalKey<JotlRemoteController>();
      await tester.pumpWidget(liveApp(server.client, key: key));
      await tester.pumpAndSettle();
      expect(find.text('Prod'), findsOneWidget);
      expect(server.polls, 0);
      expect(key.currentState!.isLive, isFalse);
    });

    testWidgets('live: false turns it off', (WidgetTester tester) async {
      final LiveServer server = LiveServer()..screens['/'] = ir(<Map<String, Object?>>[text('Dev')]);
      final GlobalKey<JotlRemoteController> key = GlobalKey<JotlRemoteController>();
      await tester.pumpWidget(liveApp(server.client, live: false, key: key));
      await tester.pumpAndSettle();
      expect(server.polls, 0);
      expect(key.currentState!.isLive, isFalse);
    });

    testWidgets('backs off while the server is away, then picks up again', (WidgetTester tester) async {
      final LiveServer server = LiveServer()..screens['/'] = ir(<Map<String, Object?>>[text('Before')]);
      await tester.pumpWidget(liveApp(server.client));
      await tester.pumpAndSettle();
      expect(server.polls, 1);
      // The server goes away: the poll after this change fails at once.
      server.changesDown = true;
      server.change();
      for (int i = 0; i < 5; i++) {
        await tester.pump();
      }
      expect(server.polls, 2);
      await tester.pump(const Duration(milliseconds: 900));
      expect(server.polls, 2);
      await tester.pump(const Duration(milliseconds: 100)); // 1 s
      expect(server.polls, 3);
      await tester.pump(const Duration(seconds: 2)); // 2 s
      expect(server.polls, 4);
      await tester.pump(const Duration(seconds: 3));
      expect(server.polls, 4, reason: 'the next wait is 4 s');
      await tester.pump(const Duration(seconds: 1));
      expect(server.polls, 5);

      server.changesDown = false;
      server.screens['/'] = ir(<Map<String, Object?>>[text('After')]);
      server.version++; // changed while it was away
      await tester.pump(const Duration(seconds: 8));
      await tester.pumpAndSettle();
      expect(find.text('After'), findsOneWidget);
    });

    testWidgets('stops polling in the background and resumes', (WidgetTester tester) async {
      final LiveServer server = LiveServer()..screens['/'] = ir(<Map<String, Object?>>[text('Shown')]);
      final GlobalKey<JotlRemoteController> key = GlobalKey<JotlRemoteController>();
      await tester.pumpWidget(liveApp(server.client, key: key));
      await tester.pumpAndSettle();
      expect(server.polls, 1);
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
      await tester.pumpAndSettle();
      server.screens['/'] = ir(<Map<String, Object?>>[text('Changed while away')]);
      server.change();
      await tester.pumpAndSettle();
      expect(find.text('Shown', skipOffstage: false), findsOneWidget, reason: 'no reload while hidden');
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      await tester.pumpAndSettle();
      expect(find.text('Changed while away'), findsOneWidget);
      expect(key.currentState!.isLive, isTrue);
    });
  });

  group('development errors (D43)', () {
    testWidgets('a broken screen shows the file, line, message and source', (WidgetTester tester) async {
      final LiveServer server = LiveServer()..errors['/'] = (500, renderFailed());
      await tester.pumpWidget(liveApp(server.client));
      await tester.pumpAndSettle();
      expect(find.text('This screen has a problem'), findsOneWidget);
      expect(find.text('/  ·  index.jot'), findsOneWidget);
      expect(find.text('index.jot:3:11  error JOTL1203'), findsOneWidget);
      expect(find.text(r'Unknown variable "$nope".'), findsOneWidget);
      expect(find.text(r'Did you mean "$note"?'), findsOneWidget);
      final RichText source = tester.widget<RichText>(find.byWidgetPredicate((Widget w) => w is RichText && w.text.toPlainText() == r'3 |   > text: $nope <'));
      final List<String> spans = <String>[];
      source.text.visitChildren((InlineSpan span) {
        if (span is TextSpan && span.text != null) spans.add(span.text!);
        return true;
      });
      expect(spans, <String>['3 | ', '  > text: ', r'$nope', ' <'], reason: 'columns 11–15 are marked');
      expect(find.text('Fix the file and save: this screen reloads by itself.'), findsOneWidget);
    });

    testWidgets('fixing the file brings the screen back by itself', (WidgetTester tester) async {
      final LiveServer server = LiveServer()..errors['/'] = (500, renderFailed());
      await tester.pumpWidget(liveApp(server.client));
      await tester.pumpAndSettle();
      expect(find.text('This screen has a problem'), findsOneWidget);
      expect(server.polls, 1, reason: 'the error carried JOTL-Live');

      server.errors.remove('/');
      server.screens['/'] = ir(<Map<String, Object?>>[text('Fixed')]);
      server.change();
      await tester.pumpAndSettle();
      expect(find.text('Fixed'), findsOneWidget);
      expect(find.text('This screen has a problem'), findsNothing);
    });

    testWidgets('breaking a screen on display replaces it with the errors', (WidgetTester tester) async {
      final LiveServer server = LiveServer()..screens['/'] = ir(<Map<String, Object?>>[text('Working')]);
      await tester.pumpWidget(liveApp(server.client));
      await tester.pumpAndSettle();
      server.errors['/'] = (500, renderFailed(line: 7, message: 'Expected "<" to close "card".'));
      server.change();
      await tester.pumpAndSettle();
      expect(find.text('Working'), findsNothing);
      expect(find.text('index.jot:7:11  error JOTL1203'), findsOneWidget);
      expect(find.text('Expected "<" to close "card".'), findsOneWidget);

      server.errors.remove('/');
      server.change();
      await tester.pumpAndSettle();
      expect(find.text('Working'), findsOneWidget);
    });

    testWidgets('an error in a loader shows its message', (WidgetTester tester) async {
      final LiveServer server = LiveServer()
        ..errors['/'] = (500, jsonEncode(<String, Object?>{'error': 'server-error', 'message': 'database down', 'stack': 'Error: database down\n    at load (store.mjs:12:5)'}));
      await tester.pumpWidget(liveApp(server.client));
      await tester.pumpAndSettle();
      expect(find.text('The server could not build this screen'), findsOneWidget);
      expect(find.text('database down'), findsOneWidget);
      expect(find.text('at load (store.mjs:12:5)'), findsOneWidget);
    });

    testWidgets('a production error keeps the plain error view', (WidgetTester tester) async {
      final LiveServer server = LiveServer(sendLive: false)..errors['/'] = (500, '{"error":"server-error"}');
      await tester.pumpWidget(liveApp(server.client));
      await tester.pumpAndSettle();
      expect(find.text('This screen could not be loaded.'), findsOneWidget);
      expect(find.text('Try again'), findsOneWidget);
    });

    testWidgets('a failed @post shows the server’s message in development', (WidgetTester tester) async {
      final LiveServer server = LiveServer()
        ..screens['/'] = ir(<Map<String, Object?>>[
          button('Add', 'post', <Object?>['/cart/add']),
        ])
        ..errors['/cart/add'] = (500, jsonEncode(<String, Object?>{'error': 'server-error', 'message': 'Out of stock'}));
      await tester.pumpWidget(liveApp(server.client));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Add'));
      await tester.pumpAndSettle();
      expect(find.text('Out of stock'), findsOneWidget);
    });
  });
}
