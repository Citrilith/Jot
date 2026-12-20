/// Flutter adapter for a compiled, local JotKit model.
///
/// A transport can come from native.dart or an in-process test double. This
/// library does not import dart:ffi or change the remote document reader.
library;

import 'package:material_ui/material_ui.dart';

import 'jotl_flutter.dart';

typedef JotMessage = Map<String, Object?>;
typedef JotTransport = JotMessage Function(JotMessage request);

/// Owns one mounted frame. The caller owns the transport unless [onClose] is supplied.
class JotKitController extends ChangeNotifier {
  JotKitController(this._send, {this.onEffect, this.onClose, this.describeError}) {
    try {
      final response = _send({'op': 'view'});
      if (response['ok'] != true) throw StateError('Could not mount the local screen. ${response['error']}');
      _accept(response);
    } catch (_) {
      onClose?.call();
      rethrow;
    }
  }

  final JotTransport _send;
  final ValueChanged<JotMessage>? onEffect;
  final VoidCallback? onClose;
  final String Function(JotMessage problem)? describeError;
  bool _closed = false;
  late JotlDocument _document;
  late int _revision;
  JotMessage? _error;

  JotlDocument get document => _document;
  int get revision => _revision;
  JotMessage? get error => _error;

  String _message(JotMessage problem) {
    if (describeError != null) return describeError!(problem);
    final detail = problem['detail'];
    if (detail is String && detail.isNotEmpty) return detail;
    return problem['code'] == 'custom' ? 'Check this value.' : '${problem['code']}';
  }

  String? get _summary {
    final problem = _error;
    if (problem == null) return null;
    if (problem['code'] != 'validation') return _message(problem);
    final issues = problem['detail'];
    if (issues is! List<Object?>) return _message(problem);
    final hidden = [
      for (final item in issues)
        if (item case {'field': null, 'name': final String name, 'error': final JotMessage reason})
          '$name — ${_message(reason)}',
    ];
    return hidden.isEmpty ? null : hidden.join('\n');
  }

  void _accept(JotMessage response) {
    final view = response['view'];
    final revision = response['revision'];
    if (revision is! int || view is! JotMessage || view['jotl'] != '0.6' || view['children'] is! List<Object?>) {
      throw JotlFormatException('Expected a local JotKit frame with IR 0.6.');
    }
    final points = view['breakpoints'];
    final meta = view['meta'];
    _document = JotlDocument(
      localModel: true,
      meta: meta is JotMessage ? Map.unmodifiable(meta) : const {},
      breakpoints: Map.unmodifiable({
        if (points is JotMessage)
          for (final entry in points.entries)
            if (entry.value is num) entry.key: (entry.value! as num).toDouble(),
      }),
      children: List.unmodifiable([
        for (final child in view['children']! as List<Object?>)
          JotlNode.fromJson(_wire(child, revision, false, response['focus'], null)),
      ]),
    );
    _revision = revision;
    _error = null;
  }

  // Only forward handles the mounted model supplied. A control never chooses
  // the handler name, argument list or revision of another control.
  JotMessage _wire(Object? input, int revision, bool blocked, Object? focus, int? parent) {
    if (input is! JotMessage || input['tag'] is! String) throw JotlFormatException('Invalid local node.');
    final attrs = input['attrs'];
    final disabled = blocked || (attrs is JotMessage && attrs['disabled'] == true);
    final on = input['on'];
    final press = on is JotMessage ? on['press'] : null;
    final field = input['field'];
    final form = input['form'] is int ? input['form']! as int : parent;
    final issue = input['error'];
    final events = <String, Object?>{};
    if (!disabled) {
      if (press is JotMessage && press['event'] is int) {
        events['press'] = {
          'action': 'press',
          'args': [revision, press['event']],
        };
      }
      if (field is int && attrs is JotMessage && attrs['readonly'] != true) {
        final type = attrs['type'];
        final change = const {'radio', 'select', 'checkbox', 'date'}.contains(type);
        if (on is JotMessage && on['focus'] != null) {
          events['focus'] = {
            'action': 'focus',
            'args': [revision, field],
          };
        }
        if (form != null ||
            on is JotMessage && (on['blur'] != null || on['change'] != null) ||
            const [
              'required',
              'pattern',
              'min',
              'max',
              'minLength',
              'maxLength',
              'validate',
              'validateOn',
            ].any(attrs.containsKey)) {
          events['blur'] = {
            'action': 'blur',
            'args': [revision, field],
          };
        }
        if (!change && form != null && type != 'textarea') {
          events['change'] = {
            'action': 'submit',
            'args': [revision, form],
          };
        }
        events[change ? 'change' : 'input'] = {
          'action': 'edit',
          'args': [revision, field],
        };
      }
    }
    return {
      ...input,
      if (disabled || field is int)
        'attrs': {
          if (attrs is JotMessage) ...attrs,
          if (disabled) 'disabled': true,
          if (issue is JotMessage) '_localError': _message(issue),
          if (field is int && field == focus) '_localFocus': revision,
        },
      'on': events,
      for (final key in ['children', 'content'])
        if (input[key] case final List<Object?> children)
          key: [
            for (final child in children) child is String ? child : _wire(child, revision, disabled, focus, form),
          ],
    };
  }

  void _dispatch(JotlEvent event) {
    if (_closed) return;
    final args = event.action.args;
    if (args.length != 2 || args[0] is! int || args[1] is! int) return;
    switch (event.action.name) {
      case 'press':
        request({'op': 'press', 'revision': args[0], 'event': args[1]});
      case 'submit':
        request({'op': 'submit', 'revision': args[0], 'form': args[1]});
      case 'blur' || 'focus':
        // Ignore focus changes emitted while a previous step is being removed.
        if (args[0] == _revision) request({'op': event.action.name, 'revision': args[0], 'field': args[1]});
      case 'edit':
        Object? value = event.value;
        if (event.node.attrs['type'] == 'number' && value is String) {
          final number = num.tryParse(value);
          if (value.isEmpty) {
            value = null;
          } else if (number != null && number.isFinite) {
            value = number.abs() <= 9007199254740991 && number == number.truncate() ? number.truncate() : number;
          }
        }
        request({'op': 'edit', 'revision': args[0], 'field': args[1], 'value': value});
    }
  }

  /// Forward a protocol message. Application failures keep the previous frame mounted.
  JotMessage request(JotMessage message) {
    if (_closed) throw StateError('The JotKit controller is closed.');
    final response = _send(message);
    if (response['ok'] == true) {
      if (response['view'] == null) return response;
      _accept(response);
    } else {
      final error = response['error'];
      if (error is JotMessage && error['code'] == 'validation' && response['view'] != null) _accept(response);
      _error = error is JotMessage ? Map.unmodifiable(error) : const {'code': 'invalid-response'};
    }
    final effect = response['effect'];
    notifyListeners();
    if (effect is JotMessage) onEffect?.call(effect);
    return response;
  }

  /// Keep storage policy in the host. Only persist data appropriate for this device.
  JotMessage save() {
    final response = request({'op': 'save'});
    final saved = response['saved'];
    if (saved is! JotMessage) throw StateError('Could not save this model.');
    return saved;
  }

  bool restore(JotMessage saved) => request({'op': 'restore', 'saved': saved})['ok'] == true;
  void reset() => request({'op': 'reset'});

  @override
  void dispose() {
    _closed = true;
    onClose?.call();
    super.dispose();
  }
}

/// Reuses the JotlView layout, theme and controls. The controller can outlive the view.
class JotKitView extends StatelessWidget {
  const JotKitView({
    super.key,
    required this.controller,
    this.theme = const JotlTheme(),
    this.onLink,
    this.imageBuilder,
    this.iconResolver,
    this.errorBuilder,
    this.padding = const EdgeInsets.all(16),
    this.scrollable = true,
    this.width,
  });

  final JotKitController controller;
  final JotlTheme theme;
  final JotlLinkHandler? onLink;
  final JotlImageBuilder? imageBuilder;
  final JotlIconResolver? iconResolver;
  final Widget Function(BuildContext, JotMessage)? errorBuilder;
  final EdgeInsetsGeometry padding;
  final bool scrollable;
  final double? width;

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: controller,
      builder: (context, _) => LayoutBuilder(
        builder: (context, constraints) {
          final error = controller.error;
          final summary = controller._summary;
          final view = JotlView(
            key: ObjectKey(controller),
            document: controller.document,
            onEvent: controller._dispatch,
            theme: theme,
            onLink: onLink,
            imageBuilder: imageBuilder,
            iconResolver: iconResolver,
            padding: padding,
            scrollable: scrollable,
            width: width,
          );
          return Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              if (constraints.hasBoundedHeight && scrollable) Flexible(child: view) else view,
              if (error != null && (summary != null || errorBuilder != null))
                Semantics(
                  liveRegion: true,
                  child:
                      errorBuilder?.call(context, error) ??
                      Padding(
                        padding: padding,
                        child: Text(summary!, style: TextStyle(color: Theme.of(context).colorScheme.error)),
                      ),
                ),
            ],
          );
        },
      ),
    );
  }
}
