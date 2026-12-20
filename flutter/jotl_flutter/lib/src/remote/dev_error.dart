import 'package:material_ui/material_ui.dart';

import 'client.dart';

/// Shows what a development server reported about a screen that failed (D43):
/// each diagnostic with its location, message, hint and source line, or the
/// error message and stack of a failed loader. Production servers do not send
/// these details, so apps show it only against a development server.
class JotlDevErrorView extends StatelessWidget {
  const JotlDevErrorView({super.key, required this.error, required this.path, this.onRetry, this.live = false});

  final JotlServerError error;

  /// The screen's path, e.g. `/products/tote`.
  final String path;
  final VoidCallback? onRetry;

  /// Whether the screen reloads by itself once the file is fixed.
  final bool live;

  @override
  Widget build(BuildContext context) {
    final ThemeData theme = Theme.of(context);
    final ColorScheme colors = theme.colorScheme;
    final List<JotlDiagnostic> diagnostics = error.diagnostics;
    final String title = diagnostics.isNotEmpty ? (diagnostics.length == 1 ? 'This screen has a problem' : 'This screen has ${diagnostics.length} problems') : 'The server could not build this screen';
    final String? where = error.file ?? error.route;
    return ColoredBox(
      color: colors.surface,
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: <Widget>[
          Row(
            spacing: 8,
            children: <Widget>[
              Icon(Icons.error_outline, color: colors.error),
              Expanded(
                child: Text(title, style: theme.textTheme.titleMedium?.copyWith(color: colors.error)),
              ),
            ],
          ),
          const SizedBox(height: 4),
          Text(where == null ? path : '$path  ·  $where', style: theme.textTheme.bodySmall?.copyWith(color: colors.onSurfaceVariant)),
          const SizedBox(height: 12),
          for (final JotlDiagnostic d in diagnostics) _DiagnosticCard(diagnostic: d),
          if (diagnostics.isEmpty && error.message != null) _MessageCard(message: error.message!, stack: error.stack),
          const SizedBox(height: 8),
          Text(live ? 'Fix the file and save: this screen reloads by itself.' : 'Fix the file, then try again.', style: theme.textTheme.bodySmall?.copyWith(color: colors.onSurfaceVariant)),
          if (onRetry != null) ...<Widget>[
            const SizedBox(height: 8),
            Align(
              alignment: AlignmentDirectional.centerStart,
              child: FilledButton.tonal(onPressed: onRetry, child: const Text('Try again')),
            ),
          ],
        ],
      ),
    );
  }
}

class _DiagnosticCard extends StatelessWidget {
  const _DiagnosticCard({required this.diagnostic});

  final JotlDiagnostic diagnostic;

  @override
  Widget build(BuildContext context) {
    final ThemeData theme = Theme.of(context);
    final ColorScheme colors = theme.colorScheme;
    final JotlDiagnostic d = diagnostic;
    final Color accent = d.severity == 'error' ? colors.error : colors.tertiary;
    final TextStyle mono = _mono(theme);
    return Card.outlined(
      margin: const EdgeInsets.only(bottom: 12),
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          spacing: 6,
          children: <Widget>[
            Text('${d.location}  ${d.severity} ${d.code}', style: mono.copyWith(color: accent)),
            Text(d.message, style: theme.textTheme.bodyLarge),
            if (d.hint != null) Text(d.hint!, style: theme.textTheme.bodyMedium?.copyWith(color: colors.onSurfaceVariant)),
            if (d.sourceLine != null) _SourceExcerpt(diagnostic: d, style: mono, accent: accent),
          ],
        ),
      ),
    );
  }
}

/// The source line with its number; the reported columns are underlined, which
/// lines up in any font (carets would need a monospace one).
class _SourceExcerpt extends StatelessWidget {
  const _SourceExcerpt({required this.diagnostic, required this.style, required this.accent});

  final JotlDiagnostic diagnostic;
  final TextStyle style;
  final Color accent;

  @override
  Widget build(BuildContext context) {
    final JotlDiagnostic d = diagnostic;
    final String text = d.sourceLine!;
    final int start = (d.column - 1).clamp(0, text.length);
    final int end = d.endLine == d.line && d.endColumn != null ? (d.endColumn! - 1).clamp(start, text.length) : text.length;
    // An empty span (e.g. a missing `<` at the end of the line) marks the next
    // character, or a space after the line.
    final String marked = end > start ? text.substring(start, end) : (start < text.length ? text[start] : ' ');
    final String after = end > start ? text.substring(end) : (start < text.length ? text.substring(start + 1) : '');
    return DecoratedBox(
      decoration: BoxDecoration(color: Theme.of(context).colorScheme.surfaceContainerHighest, borderRadius: BorderRadius.circular(6)),
      child: SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        padding: const EdgeInsets.all(8),
        child: Text.rich(
          TextSpan(
            style: style,
            children: <InlineSpan>[
              TextSpan(text: '${d.line} | ', style: TextStyle(color: style.color?.withValues(alpha: 0.6))),
              TextSpan(text: text.substring(0, start)),
              TextSpan(
                text: marked,
                style: TextStyle(
                  color: accent,
                  backgroundColor: accent.withValues(alpha: 0.12),
                  decoration: TextDecoration.underline,
                  decorationStyle: TextDecorationStyle.wavy,
                  decorationColor: accent,
                ),
              ),
              TextSpan(text: after),
            ],
          ),
          softWrap: false,
        ),
      ),
    );
  }
}

class _MessageCard extends StatelessWidget {
  const _MessageCard({required this.message, this.stack});

  final String message;
  final String? stack;

  @override
  Widget build(BuildContext context) {
    final ThemeData theme = Theme.of(context);
    final String? frames = stack?.split('\n').skip(1).take(12).map((String l) => l.trim()).join('\n');
    return Card.outlined(
      margin: const EdgeInsets.only(bottom: 12),
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          spacing: 6,
          children: <Widget>[
            Text(message, style: theme.textTheme.bodyLarge),
            if (frames != null && frames.isNotEmpty)
              SingleChildScrollView(
                scrollDirection: Axis.horizontal,
                child: Text(frames, style: _mono(theme).copyWith(color: theme.colorScheme.onSurfaceVariant), softWrap: false),
              ),
          ],
        ),
      ),
    );
  }
}

TextStyle _mono(ThemeData theme) => (theme.textTheme.bodySmall ?? const TextStyle()).copyWith(fontFamily: 'monospace', fontFamilyFallback: const <String>['Menlo', 'Courier New', 'Roboto Mono']);
