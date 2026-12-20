/// Server-driven screens: fetches JOTL IR from a server (spec/PROTOCOL.md),
/// caches it, falls back to bundled screens offline, and performs the
/// built-in actions `@navigate`, `@back`, `@reload`, `@open` and `@post`.
///
/// Use `remote_io.dart` for a cache that survives restarts (not on the web).
library;

export 'jotl_flutter.dart';
export 'src/remote/cache.dart';
export 'src/remote/client.dart';
export 'src/remote/dev_error.dart';
export 'src/remote/remote.dart';
