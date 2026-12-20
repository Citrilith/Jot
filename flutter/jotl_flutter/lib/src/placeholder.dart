import 'package:material_ui/material_ui.dart';

import 'document.dart';

/// A [JotlImageBuilder] for demos, previews and golden tests: a soft gradient
/// derived from the image source, with an icon guessed from its name. It needs
/// no network or assets and draws the same picture for the same source.
Widget jotlPlaceholderImage(BuildContext context, String src, JotlNode node) {
  final int hash = src.codeUnits.fold<int>(17, (int h, int c) => (h * 31 + c) & 0x7fffffff);
  final double hue = (hash % 360).toDouble();
  final Color a = HSLColor.fromAHSL(1, hue, 0.38, 0.80).toColor();
  final Color b = HSLColor.fromAHSL(1, (hue + 28) % 360, 0.42, 0.66).toColor();
  final Color ink = HSLColor.fromAHSL(1, hue, 0.30, 0.38).toColor();
  return DecoratedBox(
    decoration: BoxDecoration(
      gradient: LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: <Color>[a, b]),
    ),
    // No LayoutBuilder: carousels and grids ask their children for intrinsic sizes.
    child: Center(
      child: FractionallySizedBox(
        widthFactor: 0.3,
        heightFactor: 0.3,
        child: FittedBox(child: Icon(_iconFor(src), color: ink.withValues(alpha: 0.55))),
      ),
    ),
  );
}

IconData _iconFor(String src) {
  final String s = src.toLowerCase();
  const List<(List<String>, IconData)> table = <(List<String>, IconData)>[
    (<String>['bag', 'tote'], Icons.shopping_bag_outlined),
    (<String>['mug', 'ceramic', 'cup'], Icons.coffee_outlined),
    (<String>['candle'], Icons.local_fire_department_outlined),
    (<String>['shirt', 'linen', 'knit', 'throw', 'wool'], Icons.checkroom_outlined),
    (<String>['hero', 'banner', 'autumn'], Icons.landscape_outlined),
    (<String>['avatar', 'user', 'profile'], Icons.person_outline),
  ];
  for (final (List<String> words, IconData icon) in table) {
    if (words.any(s.contains)) return icon;
  }
  return Icons.image_outlined;
}
