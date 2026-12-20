import 'package:material_ui/material_ui.dart';

import '../document.dart';
import '../rich_text.dart';
import '../scope.dart';

/// Colours for status variants (`badge`); derived from the colour scheme where it has them.
({Color background, Color foreground}) statusColors(ColorScheme scheme, String? variant) {
  final bool dark = scheme.brightness == Brightness.dark;
  return switch (variant) {
    'info' => (background: scheme.primaryContainer, foreground: scheme.onPrimaryContainer),
    'danger' => (background: scheme.errorContainer, foreground: scheme.onErrorContainer),
    'success' => dark
        ? (background: const Color(0xFF1E4D2B), foreground: const Color(0xFFB7F0C4))
        : (background: const Color(0xFFD9F2DF), foreground: const Color(0xFF14532D)),
    'warning' => dark
        ? (background: const Color(0xFF5A4200), foreground: const Color(0xFFFFE08A))
        : (background: const Color(0xFFFFF1C2), foreground: const Color(0xFF6B4A00)),
    _ => (background: scheme.surfaceContainerHighest, foreground: scheme.onSurfaceVariant),
  };
}

class JotlBadge extends StatelessWidget {
  const JotlBadge({super.key, required this.node});

  final JotlNode node;

  @override
  Widget build(BuildContext context) {
    final ThemeData theme = Theme.of(context);
    final ({Color background, Color foreground}) c = statusColors(theme.colorScheme, node.variant);
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
      decoration: BoxDecoration(color: c.background, borderRadius: BorderRadius.circular(999)),
      child: DefaultTextStyle.merge(
        style: (theme.textTheme.labelMedium ?? const TextStyle()).copyWith(color: c.foreground, fontWeight: FontWeight.w600),
        child: JotlRichText(spans: node.content ?? const <JotlSpan>[]),
      ),
    );
  }
}

const Map<String, IconData> _icons = <String, IconData>{
  'add': Icons.add,
  'arrow-left': Icons.arrow_back,
  'arrow-right': Icons.arrow_forward,
  'bag': Icons.shopping_bag_outlined,
  'bell': Icons.notifications_none,
  'calendar': Icons.calendar_today_outlined,
  'cart': Icons.shopping_cart_outlined,
  'check': Icons.check,
  'chevron-down': Icons.expand_more,
  'chevron-left': Icons.chevron_left,
  'chevron-right': Icons.chevron_right,
  'chevron-up': Icons.expand_less,
  'close': Icons.close,
  'delete': Icons.delete_outline,
  'download': Icons.download,
  'edit': Icons.edit_outlined,
  'error': Icons.error_outline,
  'eye': Icons.visibility_outlined,
  'filter': Icons.filter_list,
  'gift': Icons.card_giftcard,
  'heart': Icons.favorite_border,
  'home': Icons.home_outlined,
  'info': Icons.info_outline,
  'leaf': Icons.eco_outlined,
  'location': Icons.place_outlined,
  'lock': Icons.lock_outline,
  'mail': Icons.mail_outline,
  'menu': Icons.menu,
  'minus': Icons.remove,
  'pause': Icons.pause,
  'phone': Icons.phone_outlined,
  'play': Icons.play_arrow,
  'plus': Icons.add,
  'refresh': Icons.refresh,
  'search': Icons.search,
  'settings': Icons.settings_outlined,
  'share': Icons.share_outlined,
  'sort': Icons.sort,
  'star': Icons.star,
  'star-outline': Icons.star_border,
  'tag': Icons.local_offer_outlined,
  'trash': Icons.delete_outline,
  'truck': Icons.local_shipping_outlined,
  'upload': Icons.upload,
  'user': Icons.person_outline,
  'warning': Icons.warning_amber,
};

double iconSize(Object? size, {double fallback = 20}) => switch (size) {
      'sm' => 16,
      'md' => 20,
      'lg' => 28,
      final num n => n.toDouble(),
      _ => fallback,
    };

class JotlIcon extends StatelessWidget {
  const JotlIcon({super.key, required this.node, this.inline = false});

  final JotlNode node;
  final bool inline;

  @override
  Widget build(BuildContext context) {
    final JotlScope scope = JotlScope.of(context);
    final double width = scope.resolveWidth(context);
    final String name = '${node.attr('name', width) ?? ''}';
    final double fallback = inline ? (DefaultTextStyle.of(context).style.fontSize ?? 16) * 1.15 : 20;
    final double size = iconSize(node.attr('size', width), fallback: fallback);
    final IconData data = scope.iconResolver?.call(name) ?? _icons[name] ?? Icons.help_outline;
    return Icon(data, size: size, semanticLabel: node.aria['label'] as String? ?? name);
  }
}

class JotlAvatar extends StatelessWidget {
  const JotlAvatar({super.key, required this.node, this.inline = false});

  final JotlNode node;
  final bool inline;

  @override
  Widget build(BuildContext context) {
    final JotlScope scope = JotlScope.of(context);
    final double width = scope.resolveWidth(context);
    final double size = iconSize(node.attr('size', width), fallback: inline ? 24 : 40) * (node.attr('size', width) is String ? 2 : 1);
    final String name = '${node.attr('name', width) ?? ''}';
    final Object? src = node.attr('src', width);
    final String initials = name
        .split(RegExp(r'\s+'))
        .where((String s) => s.isNotEmpty)
        .take(2)
        .map((String s) => s.characters.first.toUpperCase())
        .join();
    final ColorScheme scheme = Theme.of(context).colorScheme;
    Widget face = Center(
      child: Text(initials, style: TextStyle(fontSize: size * 0.4, fontWeight: FontWeight.w600, color: scheme.onSecondaryContainer)),
    );
    if (src is String && src.isNotEmpty) {
      face = scope.imageBuilder?.call(context, src, node) ??
          Image.network(src, fit: BoxFit.cover, errorBuilder: (BuildContext _, Object _, StackTrace? _) => face);
    }
    return Semantics(
      label: name.isEmpty ? null : name,
      image: true,
      child: ClipOval(
        child: Container(width: size, height: size, color: scheme.secondaryContainer, child: face),
      ),
    );
  }
}
