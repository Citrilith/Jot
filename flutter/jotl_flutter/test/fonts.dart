import 'dart:io';

import 'package:flutter/services.dart';

/// Loads real fonts from the Flutter SDK so screenshots and goldens show text
/// instead of the test font's boxes: Roboto (the Material default on the test
/// platform), Roboto Mono for `monospace`, and Material Icons.
Future<void> loadSdkFonts() async {
  final String root = Platform.environment['FLUTTER_ROOT'] ?? '/opt/flutter';
  const String roboto = 'engine/src/flutter/txt/third_party/fonts';
  const String mono = 'bin/cache/dart-sdk/bin/resources/devtools/assets/packages/devtools_app_shared/fonts/Roboto_Mono';
  await _load('Roboto', <String>['$root/$roboto/Roboto-Regular.ttf', '$root/$roboto/Roboto-Medium.ttf']);
  await _load('monospace', <String>['$root/$mono/RobotoMono-Regular.ttf', '$root/$mono/RobotoMono-Bold.ttf']);
  await _load('MaterialIcons', <String>['$root/bin/cache/artifacts/material_fonts/MaterialIcons-Regular.otf']);
}

Future<void> _load(String family, List<String> paths) async {
  final FontLoader loader = FontLoader(family);
  for (final String path in paths) {
    final Uint8List bytes = File(path).readAsBytesSync();
    loader.addFont(Future<ByteData>.value(ByteData.view(bytes.buffer)));
  }
  await loader.load();
}
