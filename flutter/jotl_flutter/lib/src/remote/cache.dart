import 'dart:async';

import 'package:flutter/foundation.dart';

/// A screen kept for offline use and `If-None-Match` (spec/PROTOCOL.md §2).
@immutable
class JotlCachedScreen {
  const JotlCachedScreen({required this.body, this.etag, required this.savedAt});

  /// The IR JSON as the server sent it.
  final String body;
  final String? etag;
  final DateTime savedAt;
}

/// Stores screens by URL. [JotlMemoryCache] keeps them while the app runs;
/// `JotlFileCache` (`package:jotl_flutter/remote_io.dart`) keeps them on disk.
abstract interface class JotlScreenCache {
  FutureOr<JotlCachedScreen?> read(String url);
  FutureOr<void> write(String url, JotlCachedScreen screen);
}

class JotlMemoryCache implements JotlScreenCache {
  final Map<String, JotlCachedScreen> _screens = <String, JotlCachedScreen>{};

  @override
  JotlCachedScreen? read(String url) => _screens[url];

  @override
  void write(String url, JotlCachedScreen screen) => _screens[url] = screen;
}
