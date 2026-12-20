import 'package:material_ui/material_ui.dart';

import 'document.dart';
import 'rich_text.dart';
import 'scope.dart';
import 'theme.dart';
import 'widgets/carousel.dart';
import 'widgets/fields.dart';
import 'widgets/grid.dart';
import 'widgets/small.dart';

/// Renders one IR node, plus the behaviour every element shares (D28):
/// `on.press`, `aria.*` semantics and `data.testid` as a [ValueKey].
class JotlNodeView extends StatelessWidget {
  const JotlNodeView({super.key, required this.node});

  final JotlNode node;

  @override
  Widget build(BuildContext context) {
    final JotlScope scope = JotlScope.of(context);
    final double width = scope.resolveWidth(context);
    Widget w = _build(context, scope, width);

    if (scope.document.localModel && node.attrs['disabled'] == true) {
      // Consume taps on disabled controls before an enclosing control can act.
      w = GestureDetector(
        excludeFromSemantics: true,
        behavior: HitTestBehavior.opaque,
        onTap: () {},
        child: AbsorbPointer(child: w),
      );
    } else if (node.on.containsKey('press') && node.tag != 'button' && node.tag != 'link') {
      w = MouseRegion(
        cursor: SystemMouseCursors.click,
        child: GestureDetector(behavior: HitTestBehavior.opaque, onTap: () => scope.emit('press', node), child: w),
      );
    }
    if (node.aria['hidden'] == true) {
      w = ExcludeSemantics(child: w);
    } else if (node.tag != 'button') {
      // Buttons are their own semantics node; `_button` applies `aria.*` inside it.
      w = _aria(w, container: true);
    }
    final Object? testId = node.data['testid'];
    if (testId != null) w = KeyedSubtree(key: ValueKey<String>('$testId'), child: w);
    return w;
  }

  /// `aria.label`, `aria.pressed`, `aria.expanded` and `aria.live` as [Semantics].
  /// With `container: false` they merge into the enclosing node (a button), and
  /// the label replaces the content's text, as `aria-label` does on the web.
  Widget _aria(Widget child, {required bool container}) {
    final Object? label = node.aria['label'];
    if (label is! String && !node.aria.containsKey('pressed') && !node.aria.containsKey('expanded') && !node.aria.containsKey('live')) {
      return child;
    }
    return Semantics(
      container: container,
      label: label is String ? label : null,
      excludeSemantics: !container && label is String,
      toggled: node.aria['pressed'] is bool ? node.aria['pressed']! as bool : null,
      expanded: node.aria['expanded'] is bool ? node.aria['expanded']! as bool : null,
      liveRegion: node.aria['live'] == 'polite' || node.aria['live'] == 'assertive',
      child: child,
    );
  }

  Widget _build(BuildContext context, JotlScope scope, double width) {
    final JotlTheme theme = scope.theme;
    switch (node.tag) {
      case 'section' || 'article' || 'aside' || 'header' || 'footer' || 'main' || 'nav' || 'form':
        final Widget flow = _padded(
          JotlFlow(
            nodes: node.children,
            gap: theme.spacing(node.attr('gap', width), theme.flowGap),
            align: node.attr('align', width),
          ),
          theme.spacing(node.attr('pad', width)),
        );
        return node.tag == 'form' ? JotlForm(node: node, child: flow) : flow;
      case 'bare':
        return _padded(
          JotlFlow(nodes: node.children, gap: theme.spacing(node.attr('gap', width)), align: node.attr('align', width)),
          theme.spacing(node.attr('pad', width)),
        );
      case 'card':
        return _card(context, theme, width);
      case 'heading':
        return Semantics(
          header: true,
          child: JotlRichText(
            spans: node.content ?? const <JotlSpan>[],
            style: theme.heading(context, node.variant),
            textAlign: _textAlign(node.attr('align', width)),
          ),
        );
      case 'text':
        return JotlRichText(
          spans: node.content ?? const <JotlSpan>[],
          style: theme.text(context, node.variant),
          textAlign: _textAlign(node.attr('align', width)),
        );
      case 'brand':
        return JotlRichText(
          spans: node.content ?? const <JotlSpan>[],
          style: Theme.of(context).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w700),
        );
      case 'list':
        return _list(context, theme, width);
      case 'links':
        return Wrap(
          spacing: theme.spacing(node.attr('gap', width), 16),
          runSpacing: 8,
          crossAxisAlignment: WrapCrossAlignment.center,
          children: <Widget>[
            for (final JotlNode item in node.children)
              JotlRichText(spans: item.content ?? const <JotlSpan>[], style: Theme.of(context).textTheme.titleSmall),
          ],
        );
      case 'codeblock':
        return _codeBlock(context, theme);
      case 'flex':
        return _flex(context, theme, width);
      case 'grid':
        return node.variant == 'flow' ? JotlFlowGrid(node: node) : JotlFixedGrid(node: node);
      case 'stack':
        return _stack(scope, theme, width);
      case 'carousel':
        return JotlCarousel(node: node);
      case 'progress':
        final Object? done = node.attrs['value'];
        final Object? total = node.attrs['max'];
        if (!scope.document.localModel || done is! num || total is! num || !done.isFinite || !total.isFinite || total <= 0 || done < 0 || done > total) {
          return _unsupported(context);
        }
        return LinearProgressIndicator(value: done / total);
      case 'button':
        return _button(context, scope, width);
      case 'link':
        return _blockLink(scope, theme);
      case 'field':
        return JotlField(
          key: scope.document.localModel ? ValueKey((node.attrs['name'], node.attrs['type'], node.attrs['bind'])) : null,
          node: node,
        );
      case 'table':
        return _table(context);
      case 'image':
        return JotlImage(node: node);
      case 'icon':
        return JotlIcon(node: node);
      case 'avatar':
        return Align(alignment: AlignmentDirectional.centerStart, child: JotlAvatar(node: node));
      case 'divider':
        return Divider(height: 1, color: Theme.of(context).colorScheme.outlineVariant);
      case 'spacer':
        return SizedBox.square(dimension: theme.spacing(node.attr('size', width), 16));
      case 'break':
        return const SizedBox(height: 0);
      default:
        return _unsupported(context);
    }
  }

  Widget _card(BuildContext context, JotlTheme theme, double width) {
    final Widget body = _padded(
      JotlFlow(
        nodes: node.children,
        gap: theme.spacing(node.attr('gap', width), theme.flowGap * 0.75),
        align: node.attr('align', width),
      ),
      theme.spacing(node.attr('pad', width), theme.cardPadding),
    );
    return switch (node.variant) {
      'bordered' => Card.outlined(margin: EdgeInsets.zero, clipBehavior: Clip.antiAlias, child: body),
      'flat' => Card.filled(margin: EdgeInsets.zero, clipBehavior: Clip.antiAlias, child: body),
      _ => Card(margin: EdgeInsets.zero, elevation: 1, clipBehavior: Clip.antiAlias, child: body),
    };
  }

  Widget _list(BuildContext context, JotlTheme theme, double width) {
    final TextStyle style = theme.text(context, 'body');
    final String kind = node.variant ?? 'bullet';
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      mainAxisSize: MainAxisSize.min,
      spacing: theme.spacing(node.attr('gap', width), 4),
      children: <Widget>[
        for (int i = 0; i < node.children.length; i += 1)
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: <Widget>[
              if (kind != 'none') SizedBox(width: 28, child: Text(kind == 'number' ? '${i + 1}.' : '•', style: style)),
              Expanded(child: JotlRichText(spans: node.children[i].content ?? const <JotlSpan>[], style: style)),
            ],
          ),
      ],
    );
  }

  Widget _codeBlock(BuildContext context, JotlTheme theme) {
    final ColorScheme scheme = Theme.of(context).colorScheme;
    final String code = node.plainText;
    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(color: scheme.surfaceContainerHighest, borderRadius: BorderRadius.circular(8)),
      child: SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        child: Text(code, style: theme.code(context).copyWith(backgroundColor: Colors.transparent, height: 1.4)),
      ),
    );
  }

  Widget _flex(BuildContext context, JotlTheme theme, double width) {
    final scope = JotlScope.of(context);
    final bool row = node.attr('dir', width) == 'row';
    final double gap = theme.spacing(node.attr('gap', width));
    final Object? justify = node.attr('justify', width);
    final Object align = node.attr('align', width) ?? 'stretch';
    final bool wrap = node.attr('wrap', width) == true;
    final double pad = theme.spacing(node.attr('pad', width));

    final MainAxisAlignment main = switch (justify) {
      'center' => MainAxisAlignment.center,
      'end' => MainAxisAlignment.end,
      'between' => MainAxisAlignment.spaceBetween,
      'around' => MainAxisAlignment.spaceAround,
      'evenly' => MainAxisAlignment.spaceEvenly,
      _ => MainAxisAlignment.start,
    };

    if (row && wrap) {
      return _padded(
        Wrap(
          spacing: gap,
          runSpacing: gap,
          alignment: switch (justify) {
            'center' => WrapAlignment.center,
            'end' => WrapAlignment.end,
            'between' => WrapAlignment.spaceBetween,
            'around' => WrapAlignment.spaceAround,
            'evenly' => WrapAlignment.spaceEvenly,
            _ => WrapAlignment.start,
          },
          crossAxisAlignment: switch (align) {
            'center' => WrapCrossAlignment.center,
            'end' => WrapCrossAlignment.end,
            _ => WrapCrossAlignment.start,
          },
          children: <Widget>[for (final JotlNode c in node.children) JotlNodeView(key: scope.keyFor(c), node: c)],
        ),
        pad,
      );
    }

    final bool anyGrow = node.children.any((JotlNode c) => _grow(c, width) > 0);
    List<Widget> children(bool allowGrow) => <Widget>[
          for (final JotlNode c in node.children)
            if (allowGrow && _grow(c, width) > 0)
              Expanded(key: scope.keyFor(c), flex: (_grow(c, width) * 100).round(), child: JotlNodeView(node: c))
            else if (row && !_isCompact(c))
              Flexible(key: scope.keyFor(c), child: JotlNodeView(node: c))
            else
              JotlNodeView(key: scope.keyFor(c), node: c),
        ];

    if (row) {
      final Widget r = Row(
        // A row packed at the start looks the same at its natural width, and
        // natural width keeps a nested row from filling its parent's share.
        mainAxisSize: main == MainAxisAlignment.start && !anyGrow ? MainAxisSize.min : MainAxisSize.max,
        mainAxisAlignment: main,
        crossAxisAlignment: _cross(align),
        spacing: gap,
        children: children(true),
      );
      return _padded(align == 'stretch' ? IntrinsicHeight(child: r) : r, pad);
    }
    Widget column(bool allowGrow) => Column(
          mainAxisSize: allowGrow ? MainAxisSize.max : MainAxisSize.min,
          mainAxisAlignment: main,
          crossAxisAlignment: _cross(align),
          spacing: gap,
          children: children(allowGrow),
        );
    if (!anyGrow) return _padded(column(false), pad);
    // `grow` only has meaning when the column's height is bounded.
    return _padded(
      LayoutBuilder(builder: (BuildContext _, BoxConstraints c) => column(c.hasBoundedHeight)),
      pad,
    );
  }

  /// Tags that keep their natural width in a row instead of sharing it.
  static const Set<String> _compact = <String>{'button', 'icon', 'avatar', 'spacer', 'badge'};

  /// A compact tag, or a flex holding only compact children (a group of buttons).
  static bool _isCompact(JotlNode c) =>
      _compact.contains(c.tag) || (c.tag == 'flex' && c.children.isNotEmpty && c.children.every(_isCompact));

  static double _grow(JotlNode c, double width) {
    final Object? g = c.attr('grow', width);
    return g is num ? g.toDouble() : 0;
  }

  Widget _stack(JotlScope scope, JotlTheme theme, double width) {
    final double pad = theme.spacing(node.attr('pad', width));
    final List<Widget> children = <Widget>[];
    bool anyUnpinned = false;
    for (final JotlNode c in node.children) {
      final Object? pin = c.attr('pin', width);
      if (pin == null) {
        anyUnpinned = true;
        children.add(JotlNodeView(key: scope.keyFor(c), node: c));
      } else if (pin == 'fill') {
        children.add(Positioned.fill(key: scope.keyFor(c), child: JotlNodeView(node: c)));
      } else {
        children.add(Positioned(
          key: scope.keyFor(c),
          left: pad,
          top: pad,
          right: pad,
          bottom: pad,
          // Like an absolutely positioned box on the web: as wide as its content, at most the stack.
          child: Align(alignment: position(pin), child: IntrinsicWidth(child: JotlNodeView(node: c))),
        ));
      }
    }
    final Widget stack = Stack(alignment: position(node.attr('align', width)), children: children);
    // With only pinned children the stack has no size of its own (D9).
    return anyUnpinned ? stack : LimitedBox(maxHeight: 0, maxWidth: 0, child: stack);
  }

  Widget _button(BuildContext context, JotlScope scope, double width) {
    final ColorScheme scheme = Theme.of(context).colorScheme;
    final TextTheme text = Theme.of(context).textTheme;
    final bool disabled = node.attr('disabled', width) == true;
    final bool submit = !scope.document.localModel && node.attr('type', width) == 'submit';
    final VoidCallback? onPressed = disabled
        ? null
        : () {
            if (submit) JotlForm.maybeOf(context)?.submit();
            scope.emit('press', node);
          };
    final Object? size = node.attr('size', width);
    final (EdgeInsets padding, double height, TextStyle? labelStyle) = switch (size) {
      'sm' => (const EdgeInsets.symmetric(horizontal: 12, vertical: 6), 32.0, text.labelMedium),
      'lg' => (const EdgeInsets.symmetric(horizontal: 28, vertical: 16), 52.0, text.titleMedium),
      _ => (const EdgeInsets.symmetric(horizontal: 20, vertical: 10), 40.0, text.labelLarge),
    };
    final ButtonStyle base = ButtonStyle(
      padding: WidgetStatePropertyAll<EdgeInsets>(padding),
      minimumSize: WidgetStatePropertyAll<Size>(Size(height, height)),
      textStyle: WidgetStatePropertyAll<TextStyle?>(labelStyle?.copyWith(fontWeight: FontWeight.w600)),
    );
    final Widget label = _aria(JotlRichText(spans: node.content ?? const <JotlSpan>[]), container: false);
    return switch (node.variant) {
      'primary' => FilledButton(onPressed: onPressed, style: base, child: label),
      'ghost' || 'link' => TextButton(onPressed: onPressed, style: base, child: label),
      'danger' => FilledButton(
          onPressed: onPressed,
          style: base.merge(FilledButton.styleFrom(backgroundColor: scheme.error, foregroundColor: scheme.onError)),
          child: label,
        ),
      _ => OutlinedButton(onPressed: onPressed, style: base, child: label),
    };
  }

  Widget _blockLink(JotlScope scope, JotlTheme theme) {
    final String url = '${node.attrs['url'] ?? ''}';
    return Semantics(
      link: true,
      child: MouseRegion(
        cursor: SystemMouseCursors.click,
        child: GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTap: () {
            scope.emit('press', node);
            scope.onLink?.call(url, node);
          },
          child: JotlFlow(nodes: node.children, gap: theme.flowGap * 0.5),
        ),
      ),
    );
  }

  Widget _table(BuildContext context) {
    final ThemeData theme = Theme.of(context);
    final int columns = node.children.fold<int>(0, (int m, JotlNode r) => r.children.length > m ? r.children.length : m);
    if (columns == 0) return const SizedBox.shrink();
    return Table(
      border: TableBorder(horizontalInside: BorderSide(color: theme.colorScheme.outlineVariant)),
      defaultVerticalAlignment: TableCellVerticalAlignment.middle,
      children: <TableRow>[
        for (final JotlNode row in node.children)
          TableRow(
            decoration: row.tag == 'headers' ? BoxDecoration(color: theme.colorScheme.surfaceContainerHighest) : null,
            children: <Widget>[
              for (int i = 0; i < columns; i += 1)
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                  child: i < row.children.length
                      ? JotlRichText(
                          spans: row.children[i].content ?? const <JotlSpan>[],
                          style: row.tag == 'headers' ? theme.textTheme.titleSmall : theme.textTheme.bodyMedium,
                        )
                      : const SizedBox.shrink(),
                ),
            ],
          ),
      ],
    );
  }

  /// A tag this renderer does not know, e.g. from a newer server (D41).
  Widget _unsupported(BuildContext context) {
    final JotlTheme theme = JotlScope.of(context).theme;
    if (!theme.markUnsupported) {
      if (node.children.isNotEmpty) return JotlFlow(nodes: node.children, gap: theme.flowGap);
      if (node.content != null && node.content!.isNotEmpty) return JotlRichText(spans: node.content!, style: theme.text(context, 'body'));
      return const SizedBox.shrink();
    }
    final ColorScheme scheme = Theme.of(context).colorScheme;
    return Container(
      padding: const EdgeInsets.all(8),
      decoration: BoxDecoration(border: Border.all(color: scheme.error)),
      child: Text('`${node.tag}` is not rendered by this version of jotl_flutter', style: TextStyle(color: scheme.error)),
    );
  }

  static Widget _padded(Widget child, double pad) => pad > 0 ? Padding(padding: EdgeInsets.all(pad), child: child) : child;
}

/// Children stacked vertically: the default flow of containers (RULEBOOK §14.1).
class JotlFlow extends StatelessWidget {
  const JotlFlow({super.key, required this.nodes, this.gap = 0, this.align});

  final List<JotlNode> nodes;
  final double gap;
  final Object? align;

  @override
  Widget build(BuildContext context) {
    final scope = JotlScope.of(context);
    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: _cross(align ?? 'stretch'),
      spacing: gap,
      children: <Widget>[for (final JotlNode n in nodes) JotlNodeView(key: scope.keyFor(n), node: n)],
    );
  }
}

CrossAxisAlignment _cross(Object? align) => switch (align) {
      'start' => CrossAxisAlignment.start,
      'center' => CrossAxisAlignment.center,
      'end' => CrossAxisAlignment.end,
      _ => CrossAxisAlignment.stretch,
    };

TextAlign? _textAlign(Object? align) => switch (align) {
      'start' => TextAlign.start,
      'center' => TextAlign.center,
      'end' => TextAlign.end,
      _ => null,
    };

/// Stack positions (D9).
Alignment position(Object? value) => switch (value) {
      'top' => Alignment.topCenter,
      'top-right' => Alignment.topRight,
      'left' => Alignment.centerLeft,
      'center' => Alignment.center,
      'right' => Alignment.centerRight,
      'bottom-left' => Alignment.bottomLeft,
      'bottom' => Alignment.bottomCenter,
      'bottom-right' => Alignment.bottomRight,
      _ => Alignment.topLeft,
    };

/// An image (`!> image`). Hosts usually supply [JotlView.imageBuilder].
class JotlImage extends StatelessWidget {
  const JotlImage({super.key, required this.node});

  final JotlNode node;

  @override
  Widget build(BuildContext context) {
    final JotlScope scope = JotlScope.of(context);
    final double width = scope.resolveWidth(context);
    final String src = '${node.attr('src', width) ?? node.attr('url', width) ?? ''}';
    final Object? alt = node.attr('alt', width);
    final Object? ratio = node.attr('ratio', width);
    final Object? w = node.attr('width', width);
    final Object? h = node.attr('height', width);
    final BoxFit fit = switch (node.attr('fit', width)) {
      'contain' => BoxFit.contain,
      'fill' => BoxFit.fill,
      _ => BoxFit.cover,
    };
    final ColorScheme scheme = Theme.of(context).colorScheme;
    Widget placeholder() => Container(
          color: scheme.surfaceContainerHighest,
          alignment: Alignment.center,
          child: Icon(Icons.image_outlined, color: scheme.onSurfaceVariant),
        );

    Widget image;
    if (scope.imageBuilder != null) {
      image = scope.imageBuilder!(context, src, node);
    } else if (src.startsWith('http://') || src.startsWith('https://')) {
      image = Image.network(
        src,
        fit: fit,
        width: double.infinity,
        height: double.infinity,
        errorBuilder: (BuildContext _, Object _, StackTrace? _) => placeholder(),
      );
    } else {
      image = placeholder();
    }
    // Without a size the box needs a shape; 16:9 until the host says otherwise.
    final double aspect = ratio is num && ratio > 0 ? ratio.toDouble() : (h is num ? 0 : 16 / 9);
    Widget box = aspect > 0 ? AspectRatio(aspectRatio: aspect, child: image) : image;
    if (w is num || h is num) {
      box = SizedBox(width: w is num ? w.toDouble() : null, height: h is num ? h.toDouble() : null, child: box);
    }
    return Semantics(image: true, label: alt is String ? alt : null, child: ExcludeSemantics(child: box));
  }
}
