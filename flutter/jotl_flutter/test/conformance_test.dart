import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:flutter/widgets.dart';
import 'package:jotl_flutter/jotl_flutter.dart';

import 'helpers.dart';

/// Every IR snapshot in the conformance corpus renders without exceptions
/// (including layout overflows) at phone, tablet and desktop widths.
void main() {
  final List<File> files = irCases();

  test('the corpus has IR cases', () => expect(files, isNotEmpty));

  for (final File file in files) {
    final String name = caseName(file);
    final JotlDocument doc = JotlDocument.parse(file.readAsStringSync());
    for (final double width in testWidths) {
      testWidgets('$name at ${width.toInt()}px', (WidgetTester tester) async {
        await setWidth(tester, width);
        await tester.pumpWidget(app(JotlView(document: doc, imageBuilder: testImage)));
        await tester.pump(const Duration(milliseconds: 100));
        expect(tester.takeException(), isNull);
        expect(find.byType(JotlView), findsOneWidget);
        // Unmount so timers (carousel auto-advance) are cancelled.
        await tester.pumpWidget(const SizedBox());
      });
    }
  }
}
