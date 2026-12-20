import 'package:flutter/gestures.dart';
import 'package:material_ui/material_ui.dart';

import 'document.dart';
import 'scope.dart';
import 'widgets/small.dart';

/// Renders inline content (text, Markdown, inline elements, references) as one [Text.rich].
class JotlRichText extends StatefulWidget {
  const JotlRichText({super.key, required this.spans, this.style, this.textAlign});

  final List<JotlSpan> spans;
  final TextStyle? style;
  final TextAlign? textAlign;

  @override
  State<JotlRichText> createState() => _JotlRichTextState();
}

class _JotlRichTextState extends State<JotlRichText> {
  final List<GestureRecognizer> _recognizers = <GestureRecognizer>[];

  void _disposeRecognizers() {
    for (final GestureRecognizer r in _recognizers) {
      r.dispose();
    }
    _recognizers.clear();
  }

  @override
  void dispose() {
    _disposeRecognizers();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    _disposeRecognizers();
    final JotlScope scope = JotlScope.of(context);
    final List<InlineSpan> children = <InlineSpan>[
      for (final JotlSpan s in widget.spans) _span(context, scope, s),
    ];
    return Text.rich(
      TextSpan(children: children),
      style: widget.style,
      textAlign: widget.textAlign,
    );
  }

  /// [tap] is the recognizer of an enclosing link. Flutter only dispatches taps
  /// to the text span under the pointer, so every text leaf inside a link carries it.
  InlineSpan _span(BuildContext context, JotlScope scope, JotlSpan span, [GestureRecognizer? tap]) {
    switch (span) {
      case JotlTextSpan(:final String text):
        return TextSpan(text: text, recognizer: tap);
      case JotlRefSpan() || JotlActionSpan() || JotlExprSpan():
        // References are shown as written until data binding exists (D22).
        return TextSpan(text: span.plainText, recognizer: tap);
      case JotlNodeSpan(:final JotlNode node):
        return _element(context, scope, node, tap);
    }
  }

  List<InlineSpan> _children(BuildContext context, JotlScope scope, JotlNode node, GestureRecognizer? tap) =>
      <InlineSpan>[for (final JotlSpan s in node.content ?? const <JotlSpan>[]) _span(context, scope, s, tap)];

  InlineSpan _element(BuildContext context, JotlScope scope, JotlNode node, GestureRecognizer? tap) {
    final ThemeData theme = Theme.of(context);
    switch (node.tag) {
      case 'strong':
        return TextSpan(style: const TextStyle(fontWeight: FontWeight.w700), children: _children(context, scope, node, tap));
      case 'em':
        return TextSpan(style: const TextStyle(fontStyle: FontStyle.italic), children: _children(context, scope, node, tap));
      case 'code':
        return TextSpan(style: scope.theme.code(context), children: _children(context, scope, node, tap));
      case 'span':
        return TextSpan(children: _children(context, scope, node, tap));
      case 'time':
        final List<InlineSpan> kids = _children(context, scope, node, tap);
        return TextSpan(
          text: kids.isEmpty ? '${node.attrs['value'] ?? ''}' : null,
          recognizer: kids.isEmpty ? tap : null,
          children: kids.isEmpty ? null : kids,
        );
      case 'break':
        return const TextSpan(text: '\n');
      case 'button':
        if (scope.document.localModel && node.variant == 'link') {
          return WidgetSpan(
            alignment: PlaceholderAlignment.middle,
            child: TextButton(
              onPressed: node.attrs['disabled'] == true ? null : () => scope.emit('press', node),
              child: Text(node.plainText),
            ),
          );
        }
        return TextSpan(text: node.plainText, recognizer: tap);
      case 'link':
        if (scope.document.localModel && node.attrs['disabled'] == true) {
          return TextSpan(text: node.plainText);
        }
        final String url = '${node.attrs['url'] ?? ''}';
        final TapGestureRecognizer recognizer = TapGestureRecognizer()
          ..onTap = () {
            scope.emit('press', node);
            scope.onLink?.call(url, node);
          };
        _recognizers.add(recognizer);
        return TextSpan(
          style: TextStyle(color: theme.colorScheme.primary, decoration: TextDecoration.underline),
          children: _children(context, scope, node, recognizer),
        );
      case 'badge':
        return WidgetSpan(
          alignment: PlaceholderAlignment.middle,
          child: JotlBadge(node: node),
        );
      case 'icon':
        return WidgetSpan(
          alignment: PlaceholderAlignment.middle,
          child: JotlIcon(node: node, inline: true),
        );
      case 'avatar':
        return WidgetSpan(
          alignment: PlaceholderAlignment.middle,
          child: JotlAvatar(node: node, inline: true),
        );
      default:
        return TextSpan(text: node.plainText, recognizer: tap);
    }
  }
}
