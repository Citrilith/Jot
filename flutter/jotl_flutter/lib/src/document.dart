import 'dart:convert';

import 'package:flutter/foundation.dart';

/// The IR version this package renders (spec/IR.md).
const String jotlIrVersion = '0.5';

/// Thrown when IR JSON does not have the expected shape.
class JotlFormatException implements Exception {
  JotlFormatException(this.message);

  final String message;

  @override
  String toString() => 'JotlFormatException: $message';
}

/// A compiled JOTL document: the output of `jotl compile --target ir`.
@immutable
class JotlDocument {
  const JotlDocument({
    required this.meta,
    required this.breakpoints,
    required this.children,
    this.localModel = false,
  });

  /// Decodes IR JSON text.
  factory JotlDocument.parse(String json) {
    final Object? decoded = jsonDecode(json);
    if (decoded is! Map<String, Object?>) {
      throw JotlFormatException('IR must be a JSON object.');
    }
    return JotlDocument.fromJson(decoded);
  }

  factory JotlDocument.fromJson(Map<String, Object?> json) {
    final Object? version = json['jotl'];
    if (version != jotlIrVersion) {
      throw JotlFormatException(
          'Unsupported IR version "$version"; this renderer reads "$jotlIrVersion".');
    }
    final Map<String, double> breakpoints = <String, double>{};
    final Object? bps = json['breakpoints'];
    if (bps is Map<String, Object?>) {
      bps.forEach((String k, Object? v) {
        if (v is num) breakpoints[k] = v.toDouble();
      });
    }
    final Object? meta = json['meta'];
    return JotlDocument(
      meta: meta is Map<String, Object?> ? Map<String, Object?>.unmodifiable(meta) : const <String, Object?>{},
      breakpoints: Map<String, double>.unmodifiable(breakpoints),
      children: JotlNode._list(json['children']),
    );
  }

  /// True for a local JotKit frame whose field values are controlled by the model.
  final bool localModel;
  final Map<String, Object?> meta;
  final Map<String, double> breakpoints;
  final List<JotlNode> children;

  String? get title => meta['title'] is String ? meta['title'] as String : null;
}

/// One element of the IR tree.
@immutable
class JotlNode {
  const JotlNode({
    required this.tag,
    this.variant,
    this.attrs = const <String, Object?>{},
    this.responsive = const <String, List<JotlOverride>>{},
    this.on = const <String, JotlAction>{},
    this.data = const <String, Object?>{},
    this.aria = const <String, Object?>{},
    this.children = const <JotlNode>[],
    this.content,
  });

  factory JotlNode.fromJson(Map<String, Object?> json) {
    final Object? tag = json['tag'];
    if (tag is! String) throw JotlFormatException('Node without a "tag": $json');

    final Map<String, List<JotlOverride>> responsive = <String, List<JotlOverride>>{};
    final Object? r = json['responsive'];
    if (r is Map<String, Object?>) {
      r.forEach((String key, Object? list) {
        if (list is! List<Object?>) return;
        responsive[key] = <JotlOverride>[
          for (final Object? o in list)
            if (o is Map<String, Object?> && o['min'] is num)
              JotlOverride((o['min']! as num).toDouble(), o['value']),
        ]..sort((JotlOverride a, JotlOverride b) => a.min.compareTo(b.min));
      });
    }

    final Map<String, JotlAction> on = <String, JotlAction>{};
    final Object? events = json['on'];
    if (events is Map<String, Object?>) {
      events.forEach((String k, Object? v) {
        final JotlAction? a = JotlAction.tryParse(v);
        if (a != null) on[k] = a;
      });
    }

    final Object? content = json['content'];
    return JotlNode(
      tag: tag,
      variant: json['variant'] is String ? json['variant']! as String : null,
      attrs: _map(json['attrs']),
      responsive: responsive,
      on: on,
      data: _map(json['data']),
      aria: _map(json['aria']),
      children: _list(json['children']),
      content: content is List<Object?> ? <JotlSpan>[for (final Object? s in content) JotlSpan.fromJson(s)] : null,
    );
  }

  final String tag;
  final String? variant;
  final Map<String, Object?> attrs;
  final Map<String, List<JotlOverride>> responsive;
  final Map<String, JotlAction> on;
  final Map<String, Object?> data;
  final Map<String, Object?> aria;
  final List<JotlNode> children;

  /// Inline content, for tags with an inline content model.
  final List<JotlSpan>? content;

  /// The value of [key] at viewport [width]: the base value, replaced by each
  /// override whose `min` is at or below [width] (mobile-first, RULEBOOK §12.5).
  Object? attr(String key, double width) {
    Object? value = attrs[key];
    final List<JotlOverride>? overrides = responsive[key];
    if (overrides != null) {
      for (final JotlOverride o in overrides) {
        if (o.min <= width) value = o.value;
      }
    }
    return value;
  }

  bool has(String key) => attrs.containsKey(key) || responsive.containsKey(key);

  /// Plain text of the inline content (references as their source text).
  String get plainText => content == null ? '' : content!.map((JotlSpan s) => s.plainText).join();

  static Map<String, Object?> _map(Object? v) =>
      v is Map<String, Object?> ? Map<String, Object?>.unmodifiable(v) : const <String, Object?>{};

  static List<JotlNode> _list(Object? v) {
    if (v == null) return const <JotlNode>[];
    if (v is! List<Object?>) throw JotlFormatException('"children" must be a list.');
    return List<JotlNode>.unmodifiable(<JotlNode>[
      for (final Object? c in v)
        if (c is Map<String, Object?>) JotlNode.fromJson(c) else throw JotlFormatException('Child is not an object: $c'),
    ]);
  }
}

/// A breakpoint override: [value] applies from [min] logical pixels upward.
@immutable
class JotlOverride {
  const JotlOverride(this.min, this.value);

  final double min;
  final Object? value;
}

/// A host action reference such as `@addToCart($product.id, 1)`.
@immutable
class JotlAction {
  const JotlAction(this.name, [this.args = const <Object?>[]]);

  static JotlAction? tryParse(Object? json) {
    if (json is! Map<String, Object?> || json['action'] is! String) return null;
    final Object? args = json['args'];
    return JotlAction(json['action']! as String, args is List<Object?> ? List<Object?>.unmodifiable(args) : const <Object?>[]);
  }

  final String name;

  /// Arguments as IR values; references stay unresolved maps such as `{"ref": "product.id", "sigil": "$"}`.
  final List<Object?> args;

  String get source => args.isEmpty ? '@$name' : '@$name(${args.map(_valueSource).join(', ')})';

  @override
  String toString() => source;
}

String _valueSource(Object? v) {
  if (v is Map<String, Object?>) {
    if (v['ref'] is String) return '${v['sigil']}${v['ref']}';
    if (v['expr'] is String) return '{${v['expr']}}';
    final JotlAction? a = JotlAction.tryParse(v);
    if (a != null) return a.source;
  }
  if (v is String) return jsonEncode(v);
  return '$v';
}

/// One piece of inline content.
sealed class JotlSpan {
  const JotlSpan();

  factory JotlSpan.fromJson(Object? json) {
    if (json is String) return JotlTextSpan(json);
    if (json is Map<String, Object?>) {
      if (json['tag'] is String) return JotlNodeSpan(JotlNode.fromJson(json));
      if (json['ref'] is String) return JotlRefSpan(json['sigil'] == r'$' ? r'$' : '&', json['ref']! as String);
      if (json['expr'] is String) return JotlExprSpan(json['expr']! as String);
      final JotlAction? a = JotlAction.tryParse(json);
      if (a != null) return JotlActionSpan(a);
    }
    throw JotlFormatException('Unknown inline content: $json');
  }

  String get plainText;
}

class JotlTextSpan extends JotlSpan {
  const JotlTextSpan(this.text);
  final String text;
  @override
  String get plainText => text;
}

class JotlNodeSpan extends JotlSpan {
  const JotlNodeSpan(this.node);
  final JotlNode node;
  @override
  String get plainText => node.plainText;
}

/// An unresolved data reference (`&path` or `$path`); rendered as its source text (D22).
class JotlRefSpan extends JotlSpan {
  const JotlRefSpan(this.sigil, this.path);
  final String sigil;
  final String path;
  @override
  String get plainText => '$sigil$path';
}

class JotlActionSpan extends JotlSpan {
  const JotlActionSpan(this.action);
  final JotlAction action;
  @override
  String get plainText => action.source;
}

class JotlExprSpan extends JotlSpan {
  const JotlExprSpan(this.expr);
  final String expr;
  @override
  String get plainText => '{$expr}';
}
