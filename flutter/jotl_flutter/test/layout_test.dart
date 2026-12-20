import 'dart:io';

import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:jotl_flutter/jotl_flutter.dart';

import 'helpers.dart';

JotlDocument load(String name) => JotlDocument.parse(File('${casesDir.path}/$name.ir.json').readAsStringSync());

Rect rectOf(WidgetTester tester, String testId) => tester.getRect(find.byKey(ValueKey<String>(testId)));

Future<void> pumpCase(WidgetTester tester, String name, double width) async {
  await setWidth(tester, width);
  await tester.pumpWidget(app(JotlView(document: load(name), imageBuilder: testImage)));
  await tester.pump();
  expect(tester.takeException(), isNull);
}

void main() {
  group('grid.fixed named areas (002)', () {
    for (final double width in testWidths) {
      testWidgets('tracks and areas at ${width.toInt()}px', (WidgetTester tester) async {
        await pumpCase(tester, '002-grid-areas', width);
        final Rect grid = rectOf(tester, 'grid');
        final Rect nav = rectOf(tester, 'nav');
        final Rect header = rectOf(tester, 'header');
        final Rect main = rectOf(tester, 'main');
        final Rect footer = rectOf(tester, 'footer');
        const double gap = 8;

        expect(grid.height, 600); // fill=600px
        // `nav` spans all three rows of the fixed 250px column.
        expect(nav.left, grid.left);
        expect(nav.width, 250);
        expect(nav.height, 600);
        // The flex column takes the rest of the width.
        expect(header.left, grid.left + 250 + gap);
        expect(header.right, grid.right);
        // Rows: fixed 60, flex (the rest), fixed 80.
        expect(header.height, 60);
        expect(footer.height, 80);
        expect(main.height, 600 - 60 - 80 - 2 * gap);
        expect(main.top, header.bottom + gap);
        expect(footer.bottom, grid.bottom);
      });
    }
  });

  group('grid.flow responsive columns (003)', () {
    testWidgets('one column at 390px', (WidgetTester tester) async {
      await pumpCase(tester, '003-grid-flow-responsive', 390);
      final List<Rect> cards = <Rect>[for (int i = 1; i <= 4; i += 1) rectOf(tester, 'c$i')];
      for (final Rect r in cards) {
        expect(r.left, cards.first.left);
      }
      expect(cards[1].top, greaterThan(cards[0].bottom));
    });

    testWidgets('two columns from tablet (820px)', (WidgetTester tester) async {
      await pumpCase(tester, '003-grid-flow-responsive', 820);
      final List<Rect> c = <Rect>[for (int i = 1; i <= 4; i += 1) rectOf(tester, 'c$i')];
      expect(c[0].top, c[1].top);
      expect(c[1].left, greaterThan(c[0].right));
      expect(c[2].left, c[0].left);
      // Items in one row share the tallest height.
      expect(c[0].height, c[1].height);
      expect(c[0].width, closeTo(c[1].width, 0.01));
    });

    testWidgets('four columns from desktop (1280px)', (WidgetTester tester) async {
      await pumpCase(tester, '003-grid-flow-responsive', 1280);
      final List<Rect> c = <Rect>[for (int i = 1; i <= 4; i += 1) rectOf(tester, 'c$i')];
      for (int i = 1; i < 4; i += 1) {
        expect(c[i].top, c[0].top);
        expect(c[i].left, greaterThan(c[i - 1].right));
        expect(c[i].height, c[0].height);
      }
    });
  });

  testWidgets('grid.fixed placement and auto-placement (004)', (WidgetTester tester) async {
    await pumpCase(tester, '004-grid-placement', 820);
    final Rect grid = rectOf(tester, 'grid');
    final Rect pinned = rectOf(tester, 'pinned');
    final Rect wide = rectOf(tester, 'wide');
    final Rect auto1 = rectOf(tester, 'auto1');
    final Rect span2 = rectOf(tester, 'span2');
    final Rect full = rectOf(tester, 'full');
    const double gap = 8;
    final double col = (grid.width - 3 * gap) / 4;

    // Explicit placements first: `pinned` takes row 1, column 4.
    expect(pinned.left, closeTo(grid.left + 3 * (col + gap), 0.01));
    expect(pinned.top, grid.top);
    // `wide` (col=2->4) no longer fits in row 1, so it moves to row 2, columns 2–4 inclusive.
    expect(wide.left, closeTo(grid.left + col + gap, 0.01));
    expect(wide.width, closeTo(3 * col + 2 * gap, 0.01));
    expect(wide.top, greaterThan(pinned.bottom));
    // Automatic items fill row 1 from the left.
    expect(auto1.left, grid.left);
    expect(auto1.top, grid.top);
    expect(span2.left, closeTo(grid.left + col + gap, 0.01));
    expect(span2.width, closeTo(2 * col + gap, 0.01));
    // `span=full` takes a whole new row.
    expect(full.left, grid.left);
    expect(full.width, closeTo(grid.width, 0.01));
    expect(full.top, greaterThan(wide.bottom));
  });
}
