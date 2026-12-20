import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:jotl_flutter/jotl_flutter.dart';
import 'package:material_ui/material_ui.dart';

/// Phone, tablet and desktop widths used across the suite (G1).
const List<double> testWidths = <double>[390, 820, 1280];

/// The shared conformance corpus (`conformance/cases`), relative to this package.
final Directory casesDir = Directory('../../conformance/cases');

List<File> irCases() => casesDir.listSync().whereType<File>().where((File f) => f.path.endsWith('.ir.json')).toList()
  ..sort((File a, File b) => a.path.compareTo(b.path));

String caseName(File f) => f.uri.pathSegments.last.replaceAll('.ir.json', '');

Future<void> setWidth(WidgetTester tester, double width, {double height = 900}) async {
  tester.view.devicePixelRatio = 1;
  tester.view.physicalSize = Size(width, height);
  addTearDown(tester.view.reset);
}

/// Deterministic stand-in for network images: a tinted box labelled with the source.
Widget testImage(BuildContext context, String src, JotlNode node) {
  final int hash = src.codeUnits.fold<int>(7, (int h, int c) => (h * 31 + c) & 0xFFFFFF);
  return Container(color: Color(0xFF000000 | hash).withValues(alpha: 0.35));
}

Widget app(Widget child, {ThemeData? theme}) => MaterialApp(
      debugShowCheckedModeBanner: false,
      theme: theme ?? ThemeData(colorSchemeSeed: const Color(0xFF6750A4)),
      home: Scaffold(body: child),
    );
