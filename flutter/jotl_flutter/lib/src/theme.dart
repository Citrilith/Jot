import 'package:flutter/foundation.dart' show kDebugMode;
import 'package:material_ui/material_ui.dart';

/// Layout and typography settings for rendered JOTL documents.
///
/// Colours and fonts come from the app's [ThemeData] (D1); this class holds
/// the spacing scale and the few layout constants the spec leaves to the theme.
@immutable
class JotlTheme {
  const JotlTheme({
    this.space = const <String, double>{
      'none': 0,
      'xs': 4,
      'sm': 8,
      'md': 16,
      'lg': 24,
      'xl': 32,
      'xxl': 48,
    },
    this.flowGap = 16,
    this.cardPadding = 16,
    this.minFlowItemWidth = 160,
    this.carouselItemFraction = 0.85,
    this.maxContentWidth,
    this.markUnsupported = kDebugMode,
  });

  /// Spacing tokens in logical pixels (RULEBOOK §12.7).
  final Map<String, double> space;

  /// Gap between children of semantic containers, cards and forms (RULEBOOK §14.1).
  final double flowGap;

  /// Default padding inside cards.
  final double cardPadding;

  /// Narrowest item `grid.flow` with `cols=N` allows before using fewer columns (D8c).
  final double minFlowItemWidth;

  /// Largest carousel item width, as a fraction of the carousel width (D10).
  final double carouselItemFraction;

  /// Optional cap on the document width in [JotlView].
  final double? maxContentWidth;

  /// Shows a marker where a tag is not supported by this renderer. When false
  /// (the default in release builds), the tag renders its children or text, or
  /// nothing, so a screen from a newer server still works (D41).
  final bool markUnsupported;

  /// Resolves a spacing value from the IR: a token name or a number of pixels.
  double spacing(Object? value, [double fallback = 0]) {
    if (value is num) return value.toDouble();
    if (value is String) return space[value] ?? fallback;
    return fallback;
  }

  TextStyle heading(BuildContext context, String? level) {
    final TextTheme t = Theme.of(context).textTheme;
    final TextStyle? style = switch (level) {
      '2' => t.headlineMedium,
      '3' => t.headlineSmall,
      '4' => t.titleLarge,
      '5' => t.titleMedium,
      '6' => t.titleSmall,
      _ => t.headlineLarge,
    };
    return (style ?? const TextStyle()).copyWith(fontWeight: FontWeight.w600);
  }

  TextStyle text(BuildContext context, String? variant) {
    final ThemeData theme = Theme.of(context);
    final TextTheme t = theme.textTheme;
    final Color muted = theme.colorScheme.onSurfaceVariant;
    return switch (variant) {
          'lead' => t.titleMedium?.copyWith(fontSize: 18, fontWeight: FontWeight.w400, height: 1.4),
          'muted' => t.bodyLarge?.copyWith(color: muted),
          'caption' => t.bodySmall?.copyWith(color: muted),
          _ => t.bodyLarge,
        } ??
        const TextStyle();
  }

  TextStyle code(BuildContext context) {
    final ThemeData theme = Theme.of(context);
    return TextStyle(
      fontFamily: 'monospace',
      fontFamilyFallback: const <String>['Courier New', 'Courier'],
      fontSize: (theme.textTheme.bodyMedium?.fontSize ?? 14) * 0.95,
      backgroundColor: theme.colorScheme.surfaceContainerHighest,
    );
  }
}
