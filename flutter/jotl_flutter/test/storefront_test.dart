// The G1 storefront (examples/storefront/storefront.jot) at phone, tablet and
// desktop widths: layout checks plus goldens rendered with the SDK's fonts.
//   Update the goldens: flutter test test/storefront_test.dart --update-goldens
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:jotl_flutter/jotl_flutter.dart';
import 'package:material_ui/material_ui.dart';

import 'fonts.dart';
import 'helpers.dart';

final File storefrontIr = File('../../examples/storefront/storefront.ir.json');

/// Columns the products grid shows at each test width (`cols=1 cols^tablet=2 cols^desktop=4`).
final Map<double, int> productColumns = <double, int>{390: 1, 820: 2, 1280: 4};

void main() {
  setUpAll(loadSdkFonts);
  final JotlDocument document = JotlDocument.parse(storefrontIr.readAsStringSync());

  Future<GlobalKey> render(WidgetTester tester, double width) async {
    final GlobalKey key = GlobalKey();
    await setWidth(tester, width, height: 4000);
    await tester.pumpWidget(app(
      Align(
        alignment: Alignment.topCenter,
        child: RepaintBoundary(
          key: key,
          child: Builder(
            builder: (BuildContext context) => ColoredBox(
              color: Theme.of(context).colorScheme.surface,
              child: JotlView(
                document: document,
                imageBuilder: jotlPlaceholderImage,
                scrollable: false,
                theme: const JotlTheme(maxContentWidth: 1280),
              ),
            ),
          ),
        ),
      ),
      theme: ThemeData(colorSchemeSeed: const Color(0xFF8A5A2B)),
    ));
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
    return key;
  }

  Finder testId(String id) => find.byKey(ValueKey<String>(id));

  for (final double width in testWidths) {
    final String w = width.toInt().toString();

    testWidgets('products grid shows ${productColumns[width]} columns at $w px', (WidgetTester tester) async {
      await render(tester, width);
      final List<Rect> cards = <String>['p1', 'p2', 'p3', 'p4'].map((String id) => tester.getRect(testId(id))).toList();
      final int columns = cards.map((Rect r) => r.left.round()).toSet().length;
      expect(columns, productColumns[width]);
      // Cards in a row share a height (the tallest), and rows stack in source order.
      final Map<int, List<Rect>> rows = <int, List<Rect>>{};
      for (final Rect r in cards) {
        rows.putIfAbsent(r.top.round(), () => <Rect>[]).add(r);
      }
      expect(rows.length, 4 ~/ productColumns[width]!);
      for (final List<Rect> row in rows.values) {
        expect(row.map((Rect r) => r.height.round()).toSet(), hasLength(1));
      }
      final Rect grid = tester.getRect(testId('products'));
      expect(cards.last.right, lessThanOrEqualTo(grid.right + 0.5));
    });

    testWidgets('hero copy is pinned to the lower left of the image at $w px', (WidgetTester tester) async {
      await render(tester, width);
      final Rect hero = tester.getRect(testId('hero'));
      final Rect copy = tester.getRect(find.ancestor(of: find.text('The autumn edit'), matching: find.byType(Card)).first);
      expect(copy.left, greaterThan(hero.left));
      expect(copy.bottom, lessThan(hero.bottom));
      expect(hero.bottom - copy.bottom, lessThan(40));
      expect(copy.left - hero.left, lessThan(40));
    });

    testWidgets('storefront golden at $w px', (WidgetTester tester) async {
      // flutter_test draws shadows as solid outlines unless this is off; it must be reset before the test ends.
      debugDisableShadows = false;
      try {
        final GlobalKey key = await render(tester, width);
        await expectLater(find.byKey(key), matchesGoldenFile('goldens/storefront-$w.png'));
      } finally {
        debugDisableShadows = true;
      }
    }, skip: !Platform.isLinux); // the goldens come from Linux (as in CI); other platforms rasterize text differently
  }
}
