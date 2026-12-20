import 'dart:async';
import 'dart:math' as math;

import 'package:http/http.dart' as http;
import 'package:material_ui/material_ui.dart';

import '../document.dart';
import '../scope.dart';
import '../theme.dart';
import '../view.dart';
import 'cache.dart';
import 'client.dart';
import 'dev_error.dart';

/// Where the screen on display came from.
enum JotlScreenSource {
  /// Fetched from the server, or confirmed current with `304`.
  network,

  /// A copy saved earlier, shown while the server is checked or unreachable.
  cache,

  /// A screen bundled with the app, for when there is no copy at all (D41).
  fallback,
}

/// The state of a [JotlRemoteScreen], for [JotlRemote.screenBuilder].
@immutable
class JotlScreenInfo {
  const JotlScreenInfo({required this.path, required this.canPop, this.document, this.source, this.error, this.busy = false});

  final String path;

  /// Whether the screen can go back (it was opened by `@navigate`).
  final bool canPop;
  final JotlDocument? document;
  final JotlScreenSource? source;

  /// The last failure, also while an older copy is on display.
  final Object? error;

  /// A `@post` is in progress.
  final bool busy;

  /// The document's `>> meta [title=…]`.
  String? get title => document?.title;
}

typedef JotlScreenBuilder = Widget Function(BuildContext context, JotlScreenInfo screen, Widget body);
typedef JotlLoadingBuilder = Widget Function(BuildContext context, String path);
typedef JotlErrorBuilder = Widget Function(BuildContext context, String path, Object error, VoidCallback retry);
typedef JotlRouteBuilder = Route<void> Function(String path, WidgetBuilder builder);
typedef JotlRemoteErrorHandler = void Function(BuildContext context, JotlRemoteException error);

/// Connects the screens below it to a JOTL server (spec/PROTOCOL.md).
///
/// ```dart
/// JotlRemote(
///   baseUrl: Uri.parse('https://shop.example/app'),
///   fallbacks: {'/': StorefrontView.document},
///   onEvent: handleHostAction,
///   child: MaterialApp(home: JotlRemoteScreen(path: '/')),
/// )
/// ```
///
/// `@navigate`, `@back`, `@reload`, `@open` and `@post` are handled here (D38);
/// other actions go to [onEvent]. A link whose `url` is a path opens that
/// screen; other links go to [onLink].
///
/// Against a development server, screens reload as soon as their files change
/// ([live], D42), and a screen with errors shows them (D43).
class JotlRemote extends StatefulWidget {
  const JotlRemote({
    super.key,
    required this.baseUrl,
    required this.child,
    this.headers,
    this.httpClient,
    this.cache,
    this.fallbacks = const <String, JotlDocument>{},
    this.timeout = const Duration(seconds: 15),
    this.onEvent,
    this.onLink,
    this.onError,
    this.theme = const JotlTheme(),
    this.imageBuilder,
    this.iconResolver,
    this.padding = const EdgeInsets.all(16),
    this.screenBuilder,
    this.loadingBuilder,
    this.errorBuilder,
    this.routeBuilder,
    this.live = true,
  });

  /// Paths are appended to this URL.
  final Uri baseUrl;
  final Widget child;

  /// Extra headers for every request, such as `Authorization`.
  final JotlHeaders? headers;

  /// The HTTP client to use, e.g. a `MockClient` in tests.
  final http.Client? httpClient;

  /// Where screens are kept for offline use; [JotlMemoryCache] by default.
  /// Use `JotlFileCache` from `remote_io.dart` to keep them across launches.
  final JotlScreenCache? cache;

  /// Screens bundled with the app by path, shown when a screen has never been
  /// loaded and the server cannot be reached (D41).
  final Map<String, JotlDocument> fallbacks;

  final Duration timeout;

  /// Host actions: every action that is not built in.
  final JotlEventHandler? onEvent;

  /// Links to other sites and `@open(url)`.
  final JotlLinkHandler? onLink;

  /// Called when a screen cannot be loaded or a `@post` fails. Without it, a
  /// failed `@post` shows a [SnackBar].
  final JotlRemoteErrorHandler? onError;

  final JotlTheme theme;
  final JotlImageBuilder? imageBuilder;
  final JotlIconResolver? iconResolver;
  final EdgeInsetsGeometry padding;

  /// Wraps each screen's body; by default a [Scaffold] with an [AppBar] on
  /// screens that can go back.
  final JotlScreenBuilder? screenBuilder;
  final JotlLoadingBuilder? loadingBuilder;
  final JotlErrorBuilder? errorBuilder;

  /// Builds the route `@navigate` pushes; a [MaterialPageRoute] by default.
  final JotlRouteBuilder? routeBuilder;

  /// Follows a development server's changes (D42): when it sends `JOTL-Live`,
  /// every screen reloads as soon as a file changes. Production servers never
  /// send it, so this only has an effect during development.
  final bool live;

  /// The nearest [JotlRemote] above [context].
  static JotlRemoteController of(BuildContext context) {
    final _JotlRemoteScope? scope = context.dependOnInheritedWidgetOfExactType<_JotlRemoteScope>();
    assert(scope != null, 'JotlRemoteScreen must be built below a JotlRemote.');
    return scope!.controller;
  }

  @override
  State<JotlRemote> createState() => JotlRemoteController();
}

/// The state of a [JotlRemote]: its client and the screens loaded so far.
class JotlRemoteController extends State<JotlRemote> {
  late JotlRemoteClient _client;
  late JotlScreenCache _cache;
  final Map<String, ({JotlCachedScreen screen, JotlDocument document})> _memory = <String, ({JotlCachedScreen screen, JotlDocument document})>{};
  final Set<JotlRemoteScreenState> _screens = <JotlRemoteScreenState>{};

  // Live updates (D42): one long poll at a time, for every screen.
  String? _live;
  bool _polling = false;
  bool _paused = false;
  int _generation = 0;
  Timer? _pollTimer;
  Completer<String?>? _poll;
  late final AppLifecycleListener _lifecycle;

  /// How long one live poll may take before it is retried. The server answers
  /// within about 25 s.
  static const Duration livePollTimeout = Duration(seconds: 45);

  JotlRemoteClient get client => _client;
  JotlRemote get config => widget;

  /// Whether a development server is being followed for changes.
  bool get isLive => _live != null && widget.live;

  @override
  void initState() {
    super.initState();
    _client = _makeClient();
    _cache = widget.cache ?? JotlMemoryCache();
    _lifecycle = AppLifecycleListener(
      onHide: () {
        _paused = true;
        _stopLive();
      },
      onShow: () {
        _paused = false;
        _startLive();
      },
    );
  }

  JotlRemoteClient _makeClient() =>
      JotlRemoteClient(baseUrl: widget.baseUrl, httpClient: widget.httpClient, headers: () => widget.headers?.call() ?? const <String, String>{}, timeout: widget.timeout);

  @override
  void didUpdateWidget(JotlRemote oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.baseUrl != widget.baseUrl || oldWidget.httpClient != widget.httpClient || oldWidget.timeout != widget.timeout) {
      _stopLive();
      _live = null;
      if (oldWidget.httpClient == null) _client.close();
      _client = _makeClient();
      _memory.clear();
    }
    if (oldWidget.cache != widget.cache) _cache = widget.cache ?? JotlMemoryCache();
    if (!widget.live) _stopLive();
  }

  @override
  void dispose() {
    _stopLive();
    _lifecycle.dispose();
    if (widget.httpClient == null) _client.close();
    super.dispose();
  }

  /// Every screen checks the server again, e.g. after a change on the server.
  Future<void> refreshAll() => Future.wait(<Future<void>>[for (final JotlRemoteScreenState s in _screens.toList()) s.refresh()]).then((_) {});

  /// A screen saw `JOTL-Live`: start following the server's changes.
  void _sawLive(String? live) {
    if (live == null || !widget.live) return;
    _live ??= live;
    _startLive();
  }

  void _startLive() {
    if (_polling || _paused || !mounted || !widget.live || _live == null) return;
    _polling = true;
    unawaited(_pollLoop(++_generation));
  }

  void _stopLive() {
    _generation++;
    _polling = false;
    _pollTimer?.cancel();
    _pollTimer = null;
    final Completer<String?>? poll = _poll;
    _poll = null;
    if (poll != null && !poll.isCompleted) poll.complete(null);
  }

  Future<void> _pollLoop(int generation) async {
    int failures = 0;
    bool current() => mounted && generation == _generation && _live != null;
    while (current()) {
      final String live = _live!;
      final Completer<String?> poll = _poll = Completer<String?>();
      _pollTimer = Timer(livePollTimeout, () {
        if (!poll.isCompleted) poll.completeError(TimeoutException('live poll'));
      });
      _client
          .waitForChange(live)
          .then(
            (String next) {
              if (!poll.isCompleted) poll.complete(next);
            },
            onError: (Object e) {
              if (!poll.isCompleted) poll.completeError(e);
            },
          );
      try {
        final String? next = await poll.future;
        _pollTimer?.cancel();
        if (next == null || !current()) break;
        failures = 0;
        _live = next;
        if (next != live) await refreshAll();
      } catch (e) {
        _pollTimer?.cancel();
        if (!current()) break;
        failures++;
        // 1, 2, 4, 8, 16 s, then every 30 s while the server is away.
        final Duration wait = Duration(seconds: math.min(30, 1 << math.min(failures - 1, 5)));
        final Completer<String?> pause = _poll = Completer<String?>();
        _pollTimer = Timer(wait, () {
          if (!pause.isCompleted) pause.complete('');
        });
        if (await pause.future == null) break;
      }
    }
    if (generation == _generation) _polling = false;
  }

  String _key(String path) => _client.resolve(path).toString();

  /// The copy of the screen at [path] loaded in this session, if any.
  JotlDocument? peek(String path) => _memory[_key(path)]?.document;

  Future<({JotlCachedScreen screen, JotlDocument document})?> _read(String path) async {
    final String key = _key(path);
    final ({JotlCachedScreen screen, JotlDocument document})? hit = _memory[key];
    if (hit != null) return hit;
    try {
      final JotlCachedScreen? screen = await _cache.read(key);
      if (screen == null) return null;
      return _memory[key] = (screen: screen, document: JotlDocument.parse(screen.body));
    } catch (e) {
      debugPrint('jotl_flutter: ignoring an unreadable cached screen for $path: $e');
      return null;
    }
  }

  Future<void> _write(String path, JotlFetched fetched) async {
    final String key = _key(path);
    final JotlCachedScreen screen = JotlCachedScreen(body: fetched.body, etag: fetched.etag, savedAt: DateTime.now());
    _memory[key] = (screen: screen, document: fetched.document);
    try {
      await _cache.write(key, screen);
    } catch (e) {
      debugPrint('jotl_flutter: could not cache $path: $e');
    }
  }

  @override
  Widget build(BuildContext context) => _JotlRemoteScope(controller: this, config: widget, child: widget.child);
}

class _JotlRemoteScope extends InheritedWidget {
  const _JotlRemoteScope({required this.controller, required this.config, required super.child});

  final JotlRemoteController controller;
  final JotlRemote config;

  @override
  bool updateShouldNotify(_JotlRemoteScope old) => config != old.config;
}

/// A screen loaded from the server below a [JotlRemote].
///
/// It shows a saved copy at once when there is one, then checks the server
/// (stale-while-revalidate); it checks again on pull-to-refresh, when the app
/// resumes, and when a screen it opened is closed.
class JotlRemoteScreen extends StatefulWidget {
  const JotlRemoteScreen({super.key, required this.path});

  /// The screen's path on the server, e.g. `/products/tote`.
  final String path;

  @override
  State<JotlRemoteScreen> createState() => JotlRemoteScreenState();
}

class JotlRemoteScreenState extends State<JotlRemoteScreen> {
  JotlDocument? _document;
  JotlScreenSource? _source;
  Object? _error;
  bool _busy = false;
  bool _started = false;
  Future<void>? _loading;
  late final AppLifecycleListener _lifecycle;

  JotlDocument? get document => _document;
  JotlScreenSource? get source => _source;

  @override
  void initState() {
    super.initState();
    _lifecycle = AppLifecycleListener(
      onResume: () {
        if (mounted && (ModalRoute.of(context)?.isCurrent ?? true)) refresh();
      },
    );
  }

  JotlRemoteController? _remote;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final JotlRemoteController remote = JotlRemote.of(context);
    if (!identical(remote, _remote)) {
      _remote?._screens.remove(this);
      _remote = remote.._screens.add(this);
    }
    if (_started) return;
    _started = true;
    _document = remote.peek(widget.path);
    if (_document != null) _source = JotlScreenSource.cache;
    refresh();
  }

  @override
  void didUpdateWidget(JotlRemoteScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.path != widget.path) {
      _document = JotlRemote.of(context).peek(widget.path);
      _source = _document == null ? null : JotlScreenSource.cache;
      _error = null;
      refresh();
    }
  }

  @override
  void dispose() {
    _remote?._screens.remove(this);
    _lifecycle.dispose();
    super.dispose();
  }

  /// Checks the server for a newer copy of this screen. Loads run one at a time.
  Future<void> refresh() {
    final Future<void>? previous = _loading;
    late final Future<void> next;
    next =
        () async {
          if (previous != null) await previous;
          if (mounted) await _load();
        }().whenComplete(() {
          if (identical(_loading, next)) _loading = null;
        });
    return _loading = next;
  }

  Future<void> _load() async {
    final JotlRemoteController remote = JotlRemote.of(context);
    final String path = widget.path;
    final ({JotlCachedScreen screen, JotlDocument document})? cached = await remote._read(path);
    if (!mounted || path != widget.path) return;
    if (_document == null && cached != null) {
      setState(() {
        _document = cached.document;
        _source = JotlScreenSource.cache;
      });
    }
    try {
      final JotlFetchResult result = await remote.client.fetch(path, etag: cached?.screen.etag);
      if (!mounted || path != widget.path) return;
      switch (result) {
        case JotlFetched(:final String? live) || JotlNotModified(:final String? live):
          remote._sawLive(live);
      }
      switch (result) {
        case JotlFetched():
          await remote._write(path, result);
          if (!mounted) return;
          setState(() {
            _document = result.document;
            _source = JotlScreenSource.network;
            _error = null;
          });
        case JotlNotModified():
          setState(() {
            _document = cached?.document ?? _document;
            _source = JotlScreenSource.network;
            _error = null;
          });
      }
    } on JotlRemoteException catch (e) {
      if (!mounted || path != widget.path) return;
      remote._sawLive(e.live);
      remote.config.onError?.call(context, e);
      setState(() {
        _error = e;
        if (_document == null) {
          final JotlDocument? fallback = remote.config.fallbacks[path];
          if (fallback != null) {
            _document = fallback;
            _source = JotlScreenSource.fallback;
          }
        }
      });
    }
  }

  void _onEvent(JotlEvent event) {
    final JotlRemoteController remote = JotlRemote.of(context);
    final JotlAction action = event.action;
    final List<Object?> args = action.args;
    final Object? first = args.isEmpty ? null : args.first;
    final bool valid = switch (action.name) {
      'navigate' => args.length == 1 && jotlIsLocalPath(first),
      'back' || 'reload' => args.isEmpty,
      'open' => args.length == 1 && jotlIsOpenableUrl(first),
      'post' => jotlIsLocalPath(first),
      _ => true,
    };
    if (!valid) {
      // A built-in action with arguments the compiler would have rejected (D38).
      _fail(JotlRemoteException('Ignored ${action.source}: its arguments are not valid for a built-in action.'));
      return;
    }
    switch (action.name) {
      case 'navigate':
        unawaited(_open(first! as String));
      case 'back':
        Navigator.maybePop(context);
      case 'reload':
        unawaited(refresh());
      case 'open':
        remote.config.onLink?.call(first! as String, event.node);
      case 'post':
        final Object? value = event.value;
        final Map<String, Object?> form = event.event == 'submit' && value is Map<String, Object?> ? value : const <String, Object?>{};
        unawaited(_post(first! as String, args.sublist(1), form));
      default:
        remote.config.onEvent?.call(event);
    }
  }

  void _onLink(String url, JotlNode node) {
    if (jotlIsLocalPath(url)) {
      unawaited(_open(url));
    } else {
      JotlRemote.of(context).config.onLink?.call(url, node);
    }
  }

  Future<void> _open(String path) async {
    final JotlRemoteController remote = JotlRemote.of(context);
    Widget builder(BuildContext _) => JotlRemoteScreen(path: path);
    final Route<void> route =
        remote.config.routeBuilder?.call(path, builder) ??
        MaterialPageRoute<void>(
          settings: RouteSettings(name: path),
          builder: builder,
        );
    await Navigator.of(context).push(route);
    if (mounted) await refresh(); // what it shows may have changed meanwhile
  }

  Future<void> _post(String path, List<Object?> args, Map<String, Object?> form) async {
    if (_busy) return;
    final JotlRemoteController remote = JotlRemote.of(context);
    setState(() => _busy = true);
    try {
      final JotlPostResult result = await remote.client.post(path, args, form);
      if (!mounted) return;
      switch (result) {
        case JotlPostScreen(:final JotlDocument document):
          setState(() {
            _document = document;
            _source = JotlScreenSource.network;
          });
        case JotlPostNavigate(path: final String to):
          setState(() => _busy = false);
          await _open(to);
        case JotlPostReload():
          await refresh();
      }
    } on JotlRemoteException catch (e) {
      if (mounted) _fail(e);
    } finally {
      if (mounted && _busy) setState(() => _busy = false);
    }
  }

  void _fail(JotlRemoteException error) {
    final JotlRemoteController remote = JotlRemote.of(context);
    debugPrint('jotl_flutter: $error');
    if (remote.config.onError != null) {
      remote.config.onError!(context, error);
    } else {
      // A development server says what went wrong (D43); production servers do not.
      final String text = error.serverError?.isDevelopment == true ? error.message : 'Something went wrong. Please try again.';
      ScaffoldMessenger.maybeOf(context)?.showSnackBar(SnackBar(content: Text(text)));
    }
  }

  @override
  Widget build(BuildContext context) {
    final JotlRemote config = JotlRemote.of(context).config;
    final JotlDocument? document = _document;
    final Object? error = _error;
    // Errors in the screen itself, from a development server, replace the old
    // copy so they are seen at once (D43); connection errors keep it.
    final bool devError = error is JotlRemoteException && (error.serverError?.isDevelopment ?? false);
    final Widget body;
    if (devError) {
      body = (config.errorBuilder ?? _defaultError)(context, widget.path, error, refresh);
    } else if (document != null) {
      body = RefreshIndicator(
        onRefresh: refresh,
        child: SingleChildScrollView(
          physics: const AlwaysScrollableScrollPhysics(),
          child: JotlView(
            key: ObjectKey(document), // a new copy starts with fresh field state
            document: document,
            scrollable: false,
            theme: config.theme,
            padding: config.padding,
            onEvent: _onEvent,
            onLink: _onLink,
            imageBuilder: config.imageBuilder,
            iconResolver: config.iconResolver,
          ),
        ),
      );
    } else if (_error != null) {
      body = (config.errorBuilder ?? _defaultError)(context, widget.path, _error!, refresh);
    } else {
      body = (config.loadingBuilder ?? _defaultLoading)(context, widget.path);
    }
    final JotlScreenInfo info = JotlScreenInfo(path: widget.path, canPop: ModalRoute.of(context)?.canPop ?? false, document: document, source: _source, error: _error, busy: _busy);
    return (config.screenBuilder ?? jotlDefaultScreenBuilder)(context, info, body);
  }
}

/// A [Scaffold] with an [AppBar] (titled from `>> meta [title=…]`) on screens
/// that can go back, and a progress bar while a `@post` runs.
Widget jotlDefaultScreenBuilder(BuildContext context, JotlScreenInfo screen, Widget body) {
  return Scaffold(
    appBar: screen.canPop ? AppBar(title: Text(screen.title ?? '')) : null,
    body: SafeArea(
      top: !screen.canPop,
      child: Stack(
        children: <Widget>[
          Positioned.fill(child: body),
          if (screen.busy) const Positioned(top: 0, left: 0, right: 0, child: LinearProgressIndicator()),
        ],
      ),
    ),
  );
}

Widget _defaultLoading(BuildContext context, String path) => const Center(child: CircularProgressIndicator());

Widget _defaultError(BuildContext context, String path, Object error, VoidCallback retry) {
  if (error is JotlRemoteException && error.serverError != null && error.serverError!.isDevelopment) {
    return JotlDevErrorView(error: error.serverError!, path: path, onRetry: retry, live: JotlRemote.of(context).isLive);
  }
  return Center(
    child: Padding(
      padding: const EdgeInsets.all(24),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        spacing: 12,
        children: <Widget>[
          Text('This screen could not be loaded.', style: Theme.of(context).textTheme.titleMedium, textAlign: TextAlign.center),
          FilledButton.tonal(onPressed: retry, child: const Text('Try again')),
        ],
      ),
    ),
  );
}
