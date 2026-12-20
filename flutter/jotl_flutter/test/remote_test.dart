import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:jotl_flutter/remote.dart';
import 'package:jotl_flutter/remote_io.dart';
import 'package:material_ui/material_ui.dart';

// ── IR helpers ────────────────────────────────────────────────────────────

Map<String, Object?> text(String s) => <String, Object?>{'tag': 'text', 'variant': 'body', 'content': <Object?>[s]};

Map<String, Object?> button(String label, String action, [List<Object?> args = const <Object?>[]]) => <String, Object?>{
      'tag': 'button',
      'variant': 'secondary',
      'content': <Object?>[label],
      'on': <String, Object?>{
        'press': <String, Object?>{'action': action, if (args.isNotEmpty) 'args': args},
      },
    };

String ir(List<Map<String, Object?>> children, {String? title, String version = '0.5'}) => jsonEncode(<String, Object?>{
      'jotl': version,
      'breakpoints': <String, Object?>{'tablet': 640},
      if (title != null) 'meta': <String, Object?>{'title': title},
      'children': children,
    });

/// A small JOTL server: a home screen with a cart count, product screens,
/// `@post` endpoints, ETags, and a switch to go offline.
class FakeServer {
  int cart = 0;
  bool offline = false;
  final List<http.Request> requests = <http.Request>[];
  final Map<String, String> extraScreens = <String, String>{};

  String screen(String path) {
    if (extraScreens.containsKey(path)) return extraScreens[path]!;
    return switch (path) {
      '/' => ir(<Map<String, Object?>>[
          text('Cart: $cart'),
          button('Open tote', 'navigate', <Object?>['/products/tote']),
          button('Add tote', 'post', <Object?>['/cart/add', 'tote']),
          button('Checkout', 'post', <Object?>['/checkout/start']),
          button('Thanks', 'post', <Object?>['/thanks']),
          button('Broken', 'post', <Object?>['/broken']),
          button('Help', 'open', <Object?>['https://example.com/help']),
          button('Share', 'share', <Object?>['tote']),
          <String, Object?>{
            'tag': 'link',
            'attrs': <String, Object?>{'url': '/products/apron'},
            'children': <Object?>[text('Apron link')],
          },
        ], title: 'Home'),
      '/products/tote' => ir(<Map<String, Object?>>[text('Canvas tote'), button('Go back', 'back')], title: 'Tote'),
      '/products/apron' => ir(<Map<String, Object?>>[text('Linen apron')], title: 'Apron'),
      _ => '',
    };
  }

  MockClient get client => MockClient((http.Request r) async {
        requests.add(r);
        if (offline) throw const SocketException('offline');
        final String path = r.url.path.replaceFirst('/app', '');
        if (r.method == 'POST') {
          final Map<String, Object?> body = jsonDecode(r.body) as Map<String, Object?>;
          return switch (path) {
            '/cart/add' => () {
                cart += 1;
                return http.Response('', 204);
              }(),
            '/checkout/start' => http.Response(jsonEncode(<String, Object?>{'navigate': '/products/apron'}), 200, headers: <String, String>{'content-type': 'application/json'}),
            '/thanks' => http.Response(ir(<Map<String, Object?>>[text('Thank you, ${(body['form']! as Map<String, Object?>)['email'] ?? 'friend'}')]), 200,
                headers: <String, String>{'content-type': 'application/json', 'jotl-version': '0.5'}),
            '/subscribe' => http.Response(ir(<Map<String, Object?>>[text('Subscribed ${jsonEncode(body['form'])}')]), 200),
            _ => http.Response('{"error":"server-error"}', 500),
          };
        }
        final String body = screen(path);
        if (body.isEmpty) return http.Response('{"error":"not-found"}', 404);
        final String etag = '"${body.hashCode}"';
        if (r.headers['If-None-Match'] == etag) return http.Response('', 304, headers: <String, String>{'etag': etag});
        return http.Response.bytes(utf8.encode(body), 200, headers: <String, String>{'content-type': 'application/json; charset=utf-8', 'jotl-version': '0.5', 'etag': etag});
      });

  int gets(String path) => requests.where((http.Request r) => r.method == 'GET' && r.url.path == '/app$path').length;
}

Widget remoteApp(
  http.Client client, {
  JotlScreenCache? cache,
  Map<String, JotlDocument> fallbacks = const <String, JotlDocument>{},
  JotlEventHandler? onEvent,
  JotlLinkHandler? onLink,
  String path = '/',
}) {
  return JotlRemote(
    baseUrl: Uri.parse('https://shop.test/app/'),
    httpClient: client,
    cache: cache,
    fallbacks: fallbacks,
    onEvent: onEvent,
    onLink: onLink,
    headers: () => <String, String>{'Authorization': 'Bearer t'},
    child: MaterialApp(home: JotlRemoteScreen(path: path)),
  );
}

void main() {
  group('JotlRemoteClient', () {
    test('fetches with the protocol headers and the host’s', () async {
      final FakeServer server = FakeServer();
      final JotlRemoteClient client = JotlRemoteClient(baseUrl: Uri.parse('https://shop.test/app'), httpClient: server.client, headers: () => <String, String>{'Authorization': 'Bearer t'});
      final JotlFetchResult first = await client.fetch('/products/tote');
      expect(first, isA<JotlFetched>());
      final http.Request r = server.requests.single;
      expect(r.url.toString(), 'https://shop.test/app/products/tote');
      expect(r.headers['JOTL-Accept'], '0.5');
      expect(r.headers['Authorization'], 'Bearer t');
      expect(await client.fetch('/products/tote', etag: (first as JotlFetched).etag), isA<JotlNotModified>());
    });

    test('rejects error statuses, other IR versions and non-IR bodies', () async {
      Future<Object?> fetchWith(http.Response response) async {
        final JotlRemoteClient client = JotlRemoteClient(baseUrl: Uri.parse('https://shop.test'), httpClient: MockClient((_) async => response));
        try {
          await client.fetch('/');
          return null;
        } catch (e) {
          return e;
        }
      }

      expect(await fetchWith(http.Response('{}', 500)), isA<JotlRemoteException>().having((JotlRemoteException e) => e.statusCode, 'status', 500));
      expect(await fetchWith(http.Response(ir(<Map<String, Object?>>[]), 200, headers: <String, String>{'jotl-version': '0.9'})), isA<JotlRemoteException>());
      expect(await fetchWith(http.Response(ir(<Map<String, Object?>>[], version: '0.9'), 200)), isA<JotlRemoteException>());
      expect(await fetchWith(http.Response('<html>', 200)), isA<JotlRemoteException>());
      expect(await fetchWith(http.Response('[1]', 200)), isA<JotlRemoteException>());
    });

    test('reads every kind of @post answer (D39)', () async {
      Future<JotlPostResult> postWith(http.Response response) =>
          JotlRemoteClient(baseUrl: Uri.parse('https://shop.test'), httpClient: MockClient((_) async => response)).post('/x', <Object?>[1], <String, Object?>{});
      expect(await postWith(http.Response('', 204)), isA<JotlPostReload>());
      expect(await postWith(http.Response('{"navigate":"/orders/1"}', 200)), isA<JotlPostNavigate>().having((JotlPostNavigate n) => n.path, 'path', '/orders/1'));
      expect(await postWith(http.Response(ir(<Map<String, Object?>>[text('ok')]), 200)), isA<JotlPostScreen>());
      await expectLater(postWith(http.Response('{"navigate":"https://evil.test"}', 200)), throwsA(isA<JotlRemoteException>()));
      await expectLater(postWith(http.Response('nope', 422)), throwsA(isA<JotlRemoteException>()));
    });

    test('sends args and form as JSON', () async {
      late http.Request sent;
      final JotlRemoteClient client = JotlRemoteClient(baseUrl: Uri.parse('https://shop.test'), httpClient: MockClient((http.Request r) async {
        sent = r;
        return http.Response('', 204);
      }));
      await client.post('/cart/add', <Object?>['tote', 2, null], <String, Object?>{'note': 'hi', 'gift': true});
      expect(sent.method, 'POST');
      expect(sent.headers['Content-Type'], startsWith('application/json'));
      expect(jsonDecode(sent.body), <String, Object?>{
        'args': <Object?>['tote', 2, null],
        'form': <String, Object?>{'note': 'hi', 'gift': true},
      });
    });

    test('only resolves paths on the server', () {
      final JotlRemoteClient client = JotlRemoteClient(baseUrl: Uri.parse('https://shop.test/app/'));
      expect(client.resolve('/a?b=1').toString(), 'https://shop.test/app/a?b=1');
      expect(() => client.resolve('https://evil.test'), throwsArgumentError);
      expect(() => client.resolve('//evil.test'), throwsArgumentError);
      expect(jotlIsOpenableUrl('mailto:a@b.test'), isTrue);
      expect(jotlIsOpenableUrl('javascript:alert(1)'), isFalse);
      expect(jotlIsOpenableUrl('/local'), isFalse);
    });
  });

  group('JotlRemoteScreen', () {
    testWidgets('loads and renders a screen', (WidgetTester tester) async {
      final FakeServer server = FakeServer();
      await tester.pumpWidget(remoteApp(server.client));
      expect(find.byType(CircularProgressIndicator), findsOneWidget);
      await tester.pumpAndSettle();
      expect(find.text('Cart: 0'), findsOneWidget);
      expect(server.requests.single.headers['Authorization'], 'Bearer t');
    });

    testWidgets('@post reloads the screen; navigate and back move between screens', (WidgetTester tester) async {
      final FakeServer server = FakeServer();
      await tester.pumpWidget(remoteApp(server.client));
      await tester.pumpAndSettle();

      await tester.tap(find.text('Add tote'));
      await tester.pumpAndSettle();
      expect(server.cart, 1);
      expect(find.text('Cart: 1'), findsOneWidget);

      await tester.tap(find.text('Open tote'));
      await tester.pumpAndSettle();
      expect(find.text('Canvas tote'), findsOneWidget);
      expect(find.widgetWithText(AppBar, 'Tote'), findsOneWidget);

      server.cart = 5; // changed elsewhere while the detail screen was open
      await tester.tap(find.text('Go back')); // @back
      await tester.pumpAndSettle();
      expect(find.text('Cart: 5'), findsOneWidget, reason: 'the screen below refreshes when the one above closes');

      await tester.tap(find.text('Apron link')); // a link to a path opens that screen
      await tester.pumpAndSettle();
      expect(find.text('Linen apron'), findsOneWidget);
      await tester.pageBack(); // the system back button
      await tester.pumpAndSettle();
      expect(find.text('Cart: 5'), findsOneWidget);
    });

    testWidgets('@post answered with navigate opens that screen; with IR replaces this one', (WidgetTester tester) async {
      final FakeServer server = FakeServer();
      await tester.pumpWidget(remoteApp(server.client));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Checkout'));
      await tester.pumpAndSettle();
      expect(find.text('Linen apron'), findsOneWidget);
      await tester.pageBack();
      await tester.pumpAndSettle();
      await tester.tap(find.text('Thanks'));
      await tester.pumpAndSettle();
      expect(find.text('Thank you, friend'), findsOneWidget);
    });

    testWidgets('a failed @post keeps the screen and shows a message', (WidgetTester tester) async {
      final FakeServer server = FakeServer();
      await tester.pumpWidget(remoteApp(server.client));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Broken'));
      await tester.pumpAndSettle();
      expect(find.text('Cart: 0'), findsOneWidget);
      expect(find.text('Something went wrong. Please try again.'), findsOneWidget);
    });

    testWidgets('a form posts its field values (D39)', (WidgetTester tester) async {
      final FakeServer server = FakeServer()
        ..extraScreens['/'] = ir(<Map<String, Object?>>[
          <String, Object?>{
            'tag': 'form',
            'on': <String, Object?>{
              'submit': <String, Object?>{
                'action': 'post',
                'args': <Object?>['/subscribe'],
              },
            },
            'children': <Object?>[
              <String, Object?>{
                'tag': 'field',
                'attrs': <String, Object?>{'type': 'email', 'name': 'email', 'label': 'Email', 'value': 'ada@example.com'},
              },
              <String, Object?>{
                'tag': 'field',
                'attrs': <String, Object?>{'type': 'checkbox', 'name': 'news', 'label': 'News'},
              },
              <String, Object?>{
                'tag': 'button',
                'variant': 'primary',
                'attrs': <String, Object?>{'type': 'submit'},
                'content': <Object?>['Subscribe'],
              },
            ],
          },
        ]);
      await tester.pumpWidget(remoteApp(server.client));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Subscribe'));
      await tester.pumpAndSettle();
      final http.Request post = server.requests.firstWhere((http.Request r) => r.method == 'POST');
      expect(jsonDecode(post.body), <String, Object?>{
        'args': <Object?>[],
        'form': <String, Object?>{'email': 'ada@example.com', 'news': false},
      });
      expect(find.textContaining('Subscribed'), findsOneWidget);
    });

    testWidgets('host actions go to onEvent and @open to onLink', (WidgetTester tester) async {
      final FakeServer server = FakeServer();
      final List<String> events = <String>[];
      final List<String> links = <String>[];
      await tester.pumpWidget(remoteApp(server.client, onEvent: (JotlEvent e) => events.add(e.action.source), onLink: (String url, JotlNode _) => links.add(url)));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Share'));
      await tester.tap(find.text('Help'));
      await tester.pump();
      expect(events, <String>['@share("tote")']);
      expect(links, <String>['https://example.com/help']);
    });

    testWidgets('revalidates with If-None-Match and keeps the copy on 304', (WidgetTester tester) async {
      final FakeServer server = FakeServer();
      await tester.pumpWidget(remoteApp(server.client));
      await tester.pumpAndSettle();
      final JotlRemoteScreenState state = tester.state(find.byType(JotlRemoteScreen));
      final JotlDocument first = state.document!;
      await state.refresh();
      await tester.pumpAndSettle();
      expect(server.requests.last.headers['If-None-Match'], isNotNull);
      expect(identical(state.document, first), isTrue);
      expect(state.source, JotlScreenSource.network);
    });

    testWidgets('shows the cached copy when offline', (WidgetTester tester) async {
      final FakeServer server = FakeServer();
      final JotlMemoryCache cache = JotlMemoryCache();
      await tester.pumpWidget(remoteApp(server.client, cache: cache));
      await tester.pumpAndSettle();

      server.offline = true;
      await tester.pumpWidget(const SizedBox()); // a new launch
      await tester.pumpWidget(remoteApp(server.client, cache: cache));
      await tester.pumpAndSettle();
      expect(find.text('Cart: 0'), findsOneWidget);
      expect(tester.state<JotlRemoteScreenState>(find.byType(JotlRemoteScreen)).source, JotlScreenSource.cache);
    });

    testWidgets('falls back to a bundled screen, then to the error view (D41)', (WidgetTester tester) async {
      final FakeServer server = FakeServer()..offline = true;
      final JotlDocument bundled = JotlDocument.parse(ir(<Map<String, Object?>>[text('Bundled home')]));
      await tester.pumpWidget(remoteApp(server.client, fallbacks: <String, JotlDocument>{'/': bundled}));
      await tester.pumpAndSettle();
      expect(find.text('Bundled home'), findsOneWidget);

      await tester.pumpWidget(const SizedBox());
      await tester.pumpWidget(remoteApp(server.client));
      await tester.pumpAndSettle();
      expect(find.text('This screen could not be loaded.'), findsOneWidget);
      server.offline = false;
      await tester.tap(find.text('Try again'));
      await tester.pumpAndSettle();
      expect(find.text('Cart: 0'), findsOneWidget);
    });

    testWidgets('falls back when the server sends an IR version the app cannot read', (WidgetTester tester) async {
      final MockClient client = MockClient((_) async => http.Response(ir(<Map<String, Object?>>[text('From the future')], version: '9.0'), 200));
      final JotlDocument bundled = JotlDocument.parse(ir(<Map<String, Object?>>[text('Bundled home')]));
      await tester.pumpWidget(remoteApp(client, fallbacks: <String, JotlDocument>{'/': bundled}));
      await tester.pumpAndSettle();
      expect(find.text('Bundled home'), findsOneWidget);
    });

    testWidgets('ignores built-in actions with invalid arguments', (WidgetTester tester) async {
      final FakeServer server = FakeServer()..extraScreens['/'] = ir(<Map<String, Object?>>[button('Away', 'navigate', <Object?>['https://evil.test'])]);
      await tester.pumpWidget(remoteApp(server.client));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Away'));
      await tester.pumpAndSettle();
      expect(find.text('Away'), findsOneWidget);
      expect(server.requests.where((http.Request r) => r.url.host != 'shop.test'), isEmpty);
    });
  });

  group('unknown tags (D41)', () {
    final JotlDocument doc = JotlDocument.parse(ir(<Map<String, Object?>>[
      <String, Object?>{
        'tag': 'hologram',
        'children': <Object?>[text('Inside the hologram')],
      },
      <String, Object?>{
        'tag': 'sparkle',
        'content': <Object?>['Sparkly text'],
      },
      <String, Object?>{'tag': 'beacon'},
    ]));

    testWidgets('render their children or text when markers are off', (WidgetTester tester) async {
      await tester.pumpWidget(MaterialApp(home: Scaffold(body: JotlView(document: doc, theme: const JotlTheme(markUnsupported: false)))));
      expect(find.text('Inside the hologram'), findsOneWidget);
      expect(find.text('Sparkly text', findRichText: true), findsOneWidget);
      expect(find.textContaining('is not rendered'), findsNothing);
    });

    testWidgets('show a marker in debug builds', (WidgetTester tester) async {
      await tester.pumpWidget(MaterialApp(home: Scaffold(body: JotlView(document: doc))));
      expect(find.textContaining('is not rendered'), findsNWidgets(3));
    });
  });

  group('JotlFileCache', () {
    test('keeps screens across instances', () async {
      final Directory dir = Directory.systemTemp.createTempSync('jotl-cache-');
      addTearDown(() => dir.deleteSync(recursive: true));
      final JotlCachedScreen screen = JotlCachedScreen(body: ir(<Map<String, Object?>>[text('Saved')]), etag: '"e1"', savedAt: DateTime.utc(2026, 1, 2));
      await JotlFileCache(dir).write('https://shop.test/app/', screen);
      final JotlCachedScreen? read = await JotlFileCache(dir).read('https://shop.test/app/');
      expect(read?.body, screen.body);
      expect(read?.etag, '"e1"');
      expect(read?.savedAt, DateTime.utc(2026, 1, 2));
      expect(await JotlFileCache(dir).read('https://shop.test/other'), isNull);
    });
  });
}
