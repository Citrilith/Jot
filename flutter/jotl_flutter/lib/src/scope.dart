import 'package:flutter/widgets.dart';

import 'document.dart';
import 'theme.dart';

/// An event raised by a rendered document: `on.press`, `on.submit`, `on.change`, …
@immutable
class JotlEvent {
  const JotlEvent({required this.event, required this.action, required this.node, this.value});

  /// Event name without the `on.` prefix (`press`, `submit`, `change`, …).
  final String event;

  /// The action named in the document, e.g. `@addToCart($product.id)`.
  final JotlAction action;

  /// The element that raised the event.
  final JotlNode node;

  /// The field value for field events; a map of field names to values for `submit`.
  final Object? value;

  @override
  String toString() => 'JotlEvent(on.$event → ${action.source}${value == null ? '' : ', value: $value'})';
}

typedef JotlEventHandler = void Function(JotlEvent event);
typedef JotlLinkHandler = void Function(String url, JotlNode node);
typedef JotlImageBuilder = Widget Function(BuildContext context, String src, JotlNode node);
typedef JotlIconResolver = IconData? Function(String name);

/// Makes the document, theme and host callbacks available to every rendered node.
class JotlScope extends InheritedWidget {
  const JotlScope({
    super.key,
    required this.document,
    required this.theme,
    required super.child,
    this.onEvent,
    this.onLink,
    this.imageBuilder,
    this.iconResolver,
    this.width,
  });

  final JotlDocument document;
  final JotlTheme theme;
  final JotlEventHandler? onEvent;
  final JotlLinkHandler? onLink;
  final JotlImageBuilder? imageBuilder;
  final JotlIconResolver? iconResolver;

  /// Width used to resolve breakpoint overrides; the viewport width when null.
  final double? width;

  static JotlScope of(BuildContext context) {
    final JotlScope? scope = context.dependOnInheritedWidgetOfExactType<JotlScope>();
    assert(scope != null, 'JOTL nodes must be built inside a JotlView.');
    return scope!;
  }

  /// The width that breakpoint overrides are resolved against (RULEBOOK §12.5).
  double resolveWidth(BuildContext context) => width ?? MediaQuery.sizeOf(context).width;

  /// Local row identities preserve their original integer or string type.
  Key? keyFor(JotlNode node) {
    final id = node.attrs['key'];
    return document.localModel && (id is int || id is String) ? ValueKey<Object>(id!) : null;
  }

  void emit(String event, JotlNode node, {Object? value}) {
    final JotlAction? action = node.on[event];
    if (action == null) return;
    onEvent?.call(JotlEvent(event: event, action: action, node: node, value: value));
  }

  @override
  bool updateShouldNotify(JotlScope oldWidget) =>
      document != oldWidget.document ||
      theme != oldWidget.theme ||
      onEvent != oldWidget.onEvent ||
      onLink != oldWidget.onLink ||
      imageBuilder != oldWidget.imageBuilder ||
      iconResolver != oldWidget.iconResolver ||
      width != oldWidget.width;
}
