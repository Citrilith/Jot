import 'package:material_ui/material_ui.dart';

import 'document.dart';
import 'render.dart';
import 'scope.dart';
import 'theme.dart';

/// Renders a compiled JOTL document.
///
/// ```dart
/// JotlView(
///   document: JotlDocument.parse(irJson),
///   onEvent: (e) => print(e),
/// )
/// ```
class JotlView extends StatelessWidget {
  const JotlView({
    super.key,
    required this.document,
    this.theme = const JotlTheme(),
    this.onEvent,
    this.onLink,
    this.imageBuilder,
    this.iconResolver,
    this.scrollable = true,
    this.padding = const EdgeInsets.all(16),
    this.width,
  });

  final JotlDocument document;
  final JotlTheme theme;

  /// Called for `on.press`, `on.submit`, `on.change`, … with the action the document names.
  final JotlEventHandler? onEvent;

  /// Called when a link is followed.
  final JotlLinkHandler? onLink;

  /// Builds images; by default `http(s)` sources use [Image.network] and others show a placeholder.
  final JotlImageBuilder? imageBuilder;

  /// Maps icon names to icons before the built-in table.
  final JotlIconResolver? iconResolver;

  /// Wraps the document in a vertical scroll view.
  final bool scrollable;

  final EdgeInsetsGeometry padding;

  /// Width used for breakpoint overrides; defaults to the viewport width.
  final double? width;

  @override
  Widget build(BuildContext context) {
    Widget body = Padding(
      padding: padding,
      child: JotlFlow(nodes: document.children, gap: theme.flowGap),
    );
    if (theme.maxContentWidth != null) {
      body = Align(
        alignment: Alignment.topCenter,
        heightFactor: 1, // as tall as the content, not the space offered
        child: ConstrainedBox(constraints: BoxConstraints(maxWidth: theme.maxContentWidth!), child: body),
      );
    }
    if (scrollable) body = SingleChildScrollView(child: body);
    return JotlScope(
      document: document,
      theme: theme,
      onEvent: onEvent,
      onLink: onLink,
      imageBuilder: imageBuilder,
      iconResolver: iconResolver,
      width: width,
      child: body,
    );
  }
}
