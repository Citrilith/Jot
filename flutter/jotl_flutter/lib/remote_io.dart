/// A screen cache on disk for `JotlRemote`, so an app opens offline with the
/// screens it saw last. Uses `dart:io`, so it is not available on the web.
library;

import 'dart:convert';
import 'dart:io';

import 'src/remote/cache.dart';

/// Keeps one JSON file per screen in [directory] (for example the app's
/// support directory from `path_provider`).
class JotlFileCache implements JotlScreenCache {
  JotlFileCache(this.directory);

  final Directory directory;

  File _file(String url) => File('${directory.path}${Platform.pathSeparator}jotl-${_hash(url)}.json');

  @override
  Future<JotlCachedScreen?> read(String url) async {
    final File file = _file(url);
    if (!file.existsSync()) return null;
    try {
      final Object? json = jsonDecode(await file.readAsString());
      if (json is! Map<String, Object?> || json['url'] != url || json['body'] is! String) return null;
      return JotlCachedScreen(
        body: json['body']! as String,
        etag: json['etag'] is String ? json['etag']! as String : null,
        savedAt: DateTime.tryParse('${json['savedAt']}') ?? DateTime.fromMillisecondsSinceEpoch(0),
      );
    } on FormatException {
      return null;
    }
  }

  @override
  Future<void> write(String url, JotlCachedScreen screen) async {
    await directory.create(recursive: true);
    final File file = _file(url);
    final File temp = File('${file.path}.tmp');
    await temp.writeAsString(jsonEncode(<String, Object?>{'url': url, 'etag': screen.etag, 'savedAt': screen.savedAt.toIso8601String(), 'body': screen.body}), flush: true);
    await temp.rename(file.path); // replace in one step, so a crash never leaves half a file
  }

  /// FNV-1a over the URL, as two 32-bit halves.
  static String _hash(String url) {
    int a = 0x811c9dc5;
    int b = 0x01000193 ^ url.length;
    for (final int unit in utf8.encode(url)) {
      a = ((a ^ unit) * 0x01000193) & 0xffffffff;
      b = ((b ^ unit) * 0x0100019d) & 0xffffffff;
    }
    return '${a.toRadixString(16).padLeft(8, '0')}${b.toRadixString(16).padLeft(8, '0')}';
  }
}
