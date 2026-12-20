// Renders conformance cases to PNG for a visual check. Not part of CI:
//   flutter test test/preview_test.dart --dart-define=PREVIEW_OUT=/some/dir --dart-define=PREVIEW_CASES=005,006
import 'dart:io';
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:jotl_flutter/jotl_flutter.dart';
import 'package:material_ui/material_ui.dart';

import 'fonts.dart';
import 'helpers.dart';

const String out = String.fromEnvironment('PREVIEW_OUT');
const String only = String.fromEnvironment('PREVIEW_CASES');
const String widths = String.fromEnvironment('PREVIEW_WIDTHS', defaultValue: '390,1280');

void main() {
  if (out.isEmpty) return;
  setUpAll(loadSdkFonts);
  final List<String> wanted = only.isEmpty ? <String>[] : only.split(',');
  for (final File f in irCases()) {
    final String name = caseName(f);
    if (wanted.isNotEmpty && !wanted.any(name.startsWith)) continue;
    for (final double width in widths.split(',').map(double.parse)) {
      testWidgets('$name at ${width.toInt()}', (WidgetTester tester) async {
        final GlobalKey key = GlobalKey();
        await setWidth(tester, width, height: 2400);
        // flutter_test draws shadows as solid outlines unless this is off; reset before the test ends.
        debugDisableShadows = false;
        await tester.pumpWidget(app(RepaintBoundary(
          key: key,
          child: JotlView(document: JotlDocument.parse(f.readAsStringSync()), imageBuilder: testImage, scrollable: false),
        )));
        await tester.pumpAndSettle();
        final RenderRepaintBoundary boundary = key.currentContext!.findRenderObject()! as RenderRepaintBoundary;
        await tester.runAsync(() async {
          final ui.Image image = await boundary.toImage(pixelRatio: 2);
          final ByteData? png = await image.toByteData(format: ui.ImageByteFormat.png);
          File('$out/$name-${width.toInt()}.png').writeAsBytesSync(png!.buffer.asUint8List());
        });
        debugDisableShadows = true;
      });
    }
  }
}
