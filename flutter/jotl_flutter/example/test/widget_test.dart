import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:jotl_flutter_example/main.dart';

void main() {
  testWidgets('the storefront renders and reports actions', (WidgetTester tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1280, 1000);
    addTearDown(tester.view.reset);

    await tester.pumpWidget(const StorefrontApp());
    expect(tester.takeException(), isNull);
    expect(find.text('Lumen'), findsOneWidget);

    await tester.tap(find.byKey(const ValueKey<String>('cart')));
    await tester.pump();
    expect(find.text('on.press: @openCart'), findsOneWidget);
  });

  testWidgets('remote mode falls back to the bundled storefront without a server', (WidgetTester tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1280, 1000);
    addTearDown(tester.view.reset);

    // Requests fail in widget tests (the test binding answers every HTTP request with 400).
    await tester.pumpWidget(RemoteStorefrontApp(baseUrl: Uri.parse('http://shop.test/jotl')));
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
    expect(find.text('Lumen'), findsOneWidget);
    expect(find.text('The autumn edit'), findsOneWidget);
  });
}
