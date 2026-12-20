import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;

import '../document.dart';

/// Extra headers for every request, such as `Authorization` (spec/PROTOCOL.md §6).
typedef JotlHeaders = FutureOr<Map<String, String>> Function();

/// A path on the app's server: starts with `/` and not `//` (D38).
bool jotlIsLocalPath(Object? path) => path is String && path.startsWith('/') && !path.startsWith('//') && !path.startsWith(r'/\') && !path.contains(RegExp(r'[\x00-\x1f]'));

/// A URL `@open` may hand to the host: `https:`, `http:`, `mailto:` or `tel:` (D38).
bool jotlIsOpenableUrl(Object? url) {
  if (url is! String) return false;
  final Uri? uri = Uri.tryParse(url);
  if (uri == null) return false;
  return switch (uri.scheme) {
    'https' || 'http' => uri.host.isNotEmpty,
    'mailto' || 'tel' => true,
    _ => false,
  };
}

/// A request to the JOTL server failed: no connection, an error status, or a
/// body that is not a screen (spec/PROTOCOL.md §5).
class JotlRemoteException implements Exception {
  JotlRemoteException(this.message, {this.uri, this.statusCode, this.cause, this.serverError, this.live});

  final String message;
  final Uri? uri;
  final int? statusCode;
  final Object? cause;

  /// The error body the server sent, if it sent one. A development server
  /// includes diagnostics or the error message (D43).
  final JotlServerError? serverError;

  /// The `JOTL-Live` path a development server sent with the error (D42), so
  /// the app can reload once the problem is fixed.
  final String? live;

  @override
  String toString() {
    final String details = switch (serverError) {
      JotlServerError(:final List<JotlDiagnostic> diagnostics) when diagnostics.isNotEmpty => '\n${diagnostics.map((JotlDiagnostic d) => '  $d').join('\n')}',
      JotlServerError(message: final String message) => '\n  $message',
      _ => '',
    };
    return 'JotlRemoteException: $message${uri == null ? '' : ' ($uri)'}$details';
  }
}

/// A problem the compiler found in a screen, as a development server reports
/// it (spec/PROTOCOL.md, D43).
@immutable
class JotlDiagnostic {
  const JotlDiagnostic({
    required this.code,
    required this.severity,
    required this.message,
    required this.line,
    required this.column,
    this.endLine,
    this.endColumn,
    this.hint,
    this.file,
    this.sourceLine,
  });

  /// Reads one entry of an error body's `diagnostics`; `null` if it is not one.
  static JotlDiagnostic? fromJson(Object? json) {
    if (json is! Map<String, Object?>) return null;
    final Object? code = json['code'];
    final Object? message = json['message'];
    final Object? line = json['line'];
    final Object? column = json['column'];
    if (code is! String || message is! String || line is! int || column is! int) return null;
    final Object? severity = json['severity'];
    final Object? endLine = json['endLine'];
    final Object? endColumn = json['endColumn'];
    final Object? hint = json['hint'];
    final Object? file = json['file'];
    final Object? sourceLine = json['sourceLine'];
    return JotlDiagnostic(
      code: code,
      severity: severity is String ? severity : 'error',
      message: message,
      line: line,
      column: column,
      endLine: endLine is int ? endLine : null,
      endColumn: endColumn is int ? endColumn : null,
      hint: hint is String ? hint : null,
      file: file is String ? file : null,
      sourceLine: sourceLine is String ? sourceLine : null,
    );
  }

  final String code;

  /// `error`, `warning` or `info`.
  final String severity;
  final String message;
  final String? hint;

  /// The screen's file relative to the screens folder, or another file such as `jotl.config.jot`.
  final String? file;

  /// 1-based.
  final int line;

  /// 1-based.
  final int column;
  final int? endLine;
  final int? endColumn;

  /// The text of [line], when the server sent it.
  final String? sourceLine;

  /// `products/[id].jot:12:5`.
  String get location => '${file ?? '<screen>'}:$line:$column';

  @override
  String toString() => '$location $severity $code: $message${hint == null ? '' : ' ($hint)'}';
}

/// The JSON body of a failed request (spec/PROTOCOL.md §5, D43).
@immutable
class JotlServerError {
  const JotlServerError({required this.error, this.route, this.file, this.message, this.stack, this.diagnostics = const <JotlDiagnostic>[]});

  /// Reads an error body; `null` if [json] is not one.
  static JotlServerError? fromJson(Object? json) {
    if (json is! Map<String, Object?>) return null;
    final Object? error = json['error'];
    if (error is! String) return null;
    final Object? route = json['route'];
    final Object? file = json['file'];
    final Object? message = json['message'];
    final Object? stack = json['stack'];
    final Object? diagnostics = json['diagnostics'];
    return JotlServerError(
      error: error,
      route: route is String ? route : null,
      file: file is String ? file : null,
      message: message is String ? message : null,
      stack: stack is String ? stack : null,
      diagnostics: diagnostics is List<Object?> ? <JotlDiagnostic>[...diagnostics.map(JotlDiagnostic.fromJson).nonNulls] : const <JotlDiagnostic>[],
    );
  }

  /// `render-failed`, `server-error`, `not-found`, …
  final String error;
  final String? route;
  final String? file;
  final String? message;
  final String? stack;
  final List<JotlDiagnostic> diagnostics;

  /// Whether the body has the details only a development server sends.
  bool get isDevelopment => diagnostics.isNotEmpty || message != null;
}

/// The answer to fetching a screen.
sealed class JotlFetchResult {
  const JotlFetchResult();
}

/// `200`: a new copy of the screen.
class JotlFetched extends JotlFetchResult {
  const JotlFetched(this.document, this.body, this.etag, {this.live});

  final JotlDocument document;

  /// The IR JSON as received, for the cache.
  final String body;
  final String? etag;

  /// A development server's `JOTL-Live` URL path (D42).
  final String? live;
}

/// `304`: the cached copy is current.
class JotlNotModified extends JotlFetchResult {
  const JotlNotModified({this.live});

  /// A development server's `JOTL-Live` URL path (D42).
  final String? live;
}

/// The answer to `@post` (D39).
sealed class JotlPostResult {
  const JotlPostResult();
}

/// IR: replace the current screen with [document].
class JotlPostScreen extends JotlPostResult {
  const JotlPostScreen(this.document);
  final JotlDocument document;
}

/// `{"navigate": path}`: open the screen at [path].
class JotlPostNavigate extends JotlPostResult {
  const JotlPostNavigate(this.path);
  final String path;
}

/// `204`: reload the current screen.
class JotlPostReload extends JotlPostResult {
  const JotlPostReload();
}

/// Talks to a JOTL server (spec/PROTOCOL.md): fetches screens and sends `@post`.
class JotlRemoteClient {
  JotlRemoteClient({required this.baseUrl, http.Client? httpClient, this.headers, this.timeout = const Duration(seconds: 15)}) : _http = httpClient ?? http.Client();

  /// Paths are appended to this URL: `https://shop.example/app` + `/cart`.
  final Uri baseUrl;
  final JotlHeaders? headers;
  final Duration timeout;
  final http.Client _http;

  /// The URL of a path on the server.
  Uri resolve(String path) {
    if (!jotlIsLocalPath(path)) throw ArgumentError.value(path, 'path', 'must start with "/"');
    String base = baseUrl.toString();
    if (base.endsWith('/')) base = base.substring(0, base.length - 1);
    return Uri.parse('$base$path');
  }

  Future<Map<String, String>> _headers(Map<String, String> extra) async => <String, String>{...?(await headers?.call()), 'JOTL-Accept': jotlIrVersion, 'Accept': 'application/json', ...extra};

  /// Fetches the screen at [path]; [etag] is the cached copy's, for `304`.
  Future<JotlFetchResult> fetch(String path, {String? etag}) async {
    final Uri uri = resolve(path);
    final http.Response response = await _send(uri, () async => _http.get(uri, headers: await _headers(<String, String>{'If-None-Match': ?etag})));
    final String? live = _liveHeader(response);
    if (response.statusCode == 304) return JotlNotModified(live: live);
    if (response.statusCode != 200) throw _statusError(response, uri, live: live);
    final String? version = response.headers['jotl-version'];
    if (version != null && version != jotlIrVersion) {
      throw JotlRemoteException('The server sent IR version $version; this app reads $jotlIrVersion.', uri: uri, statusCode: 200);
    }
    final String body = utf8.decode(response.bodyBytes, allowMalformed: true);
    return JotlFetched(_parse(body, uri), body, response.headers['etag'], live: live);
  }

  /// Waits for the screens of a development server to change (D42): [live] is
  /// a `JOTL-Live` path. The server answers when something changes, or after
  /// about 25 s; returns the path to wait on next, which differs from [live]
  /// when something changed. No timeout: the caller sets one.
  Future<String> waitForChange(String live) async {
    if (!jotlIsLocalPath(live)) throw ArgumentError.value(live, 'live', 'must be a path on the server');
    final Uri uri = baseUrl.resolve(live);
    final http.Response response;
    try {
      response = await _http.get(uri, headers: await _headers(const <String, String>{}));
    } catch (e) {
      throw JotlRemoteException('Could not reach the server.', uri: uri, cause: e);
    }
    if (response.statusCode != 200) throw _statusError(response, uri);
    final Object? json = _decode(utf8.decode(response.bodyBytes, allowMalformed: true), uri);
    final Object? next = json is Map<String, Object?> ? json['next'] : null;
    return jotlIsLocalPath(next) ? next! as String : live;
  }

  static String? _liveHeader(http.Response response) {
    final String? value = response.headers['jotl-live'];
    return jotlIsLocalPath(value) ? value : null;
  }

  JotlRemoteException _statusError(http.Response response, Uri uri, {String? live}) {
    JotlServerError? serverError;
    try {
      serverError = JotlServerError.fromJson(jsonDecode(utf8.decode(response.bodyBytes, allowMalformed: true)));
    } on FormatException {
      serverError = null;
    }
    final String message = switch (serverError) {
      JotlServerError(:final List<JotlDiagnostic> diagnostics) when diagnostics.isNotEmpty =>
        'The screen has ${diagnostics.length == 1 ? 'a problem' : '${diagnostics.length} problems'} (${diagnostics.first.location}).',
      JotlServerError(message: final String message) => message,
      _ => 'The server answered ${response.statusCode}.',
    };
    return JotlRemoteException(message, uri: uri, statusCode: response.statusCode, serverError: serverError, live: live);
  }

  /// Sends `@post(path, …args)` with the form's field values (D39).
  Future<JotlPostResult> post(String path, List<Object?> args, Map<String, Object?> form) async {
    final Uri uri = resolve(path);
    final String body = jsonEncode(<String, Object?>{'args': args, 'form': form}, toEncodable: (Object? v) => '$v');
    final http.Response response = await _send(uri, () async => _http.post(uri, headers: await _headers(const <String, String>{'Content-Type': 'application/json; charset=utf-8'}), body: body));
    if (response.statusCode == 204 || (response.statusCode >= 200 && response.statusCode < 300 && response.bodyBytes.isEmpty)) {
      return const JotlPostReload();
    }
    if (response.statusCode < 200 || response.statusCode >= 300) throw _statusError(response, uri);
    final String text = utf8.decode(response.bodyBytes, allowMalformed: true);
    final Object? json = _decode(text, uri);
    if (json is Map<String, Object?> && json.containsKey('navigate')) {
      final Object? to = json['navigate'];
      if (!jotlIsLocalPath(to)) throw JotlRemoteException('The server asked to navigate to "$to", which is not a path on this server.', uri: uri);
      return JotlPostNavigate(to! as String);
    }
    return JotlPostScreen(_parse(text, uri));
  }

  Future<http.Response> _send(Uri uri, Future<http.Response> Function() send) async {
    try {
      return await send().timeout(timeout);
    } on TimeoutException catch (e) {
      throw JotlRemoteException('The server did not answer in time.', uri: uri, cause: e);
    } on JotlRemoteException {
      rethrow;
    } catch (e) {
      throw JotlRemoteException('Could not reach the server.', uri: uri, cause: e);
    }
  }

  Object? _decode(String text, Uri uri) {
    try {
      return jsonDecode(text);
    } on FormatException catch (e) {
      throw JotlRemoteException('The server did not send JSON.', uri: uri, statusCode: 200, cause: e);
    }
  }

  JotlDocument _parse(String text, Uri uri) {
    final Object? json = _decode(text, uri);
    if (json is! Map<String, Object?>) throw JotlRemoteException('The server did not send a screen.', uri: uri, statusCode: 200);
    try {
      return JotlDocument.fromJson(json);
    } on JotlFormatException catch (e) {
      throw JotlRemoteException(e.message, uri: uri, statusCode: 200, cause: e);
    }
  }

  /// Closes the HTTP client if this client created it.
  @mustCallSuper
  void close() => _http.close();
}
