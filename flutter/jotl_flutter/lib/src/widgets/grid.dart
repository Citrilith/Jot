import 'dart:math' as math;

import 'package:flutter/rendering.dart';
import 'package:flutter/widgets.dart';

import '../document.dart';
import '../render.dart';
import '../scope.dart';
import '../theme.dart';

// ── IR values ──────────────────────────────────────────────────────────

enum _TrackKind { fixed, flex, auto }

/// One grid track (RULEBOOK §15.1).
@immutable
class _Track {
  const _Track(this.kind, {this.size, this.min, this.max, this.factor = 1});

  static const _Track flex1 = _Track(_TrackKind.flex);
  static const _Track auto = _Track(_TrackKind.auto);

  static _Track? fromJson(Object? json) {
    if (json is! Map<String, Object?>) return null;
    double? d(String k) => json[k] is num ? (json[k]! as num).toDouble() : null;
    return switch (json['kind']) {
      'fixed' => _Track(_TrackKind.fixed, size: d('size'), min: d('min'), max: d('max')),
      'flex' => _Track(_TrackKind.flex, min: d('min'), max: d('max'), factor: d('factor') ?? 1),
      'auto' => _Track(_TrackKind.auto, max: d('max')),
      _ => null,
    };
  }

  static List<_Track>? list(Object? json) {
    if (json is! List<Object?>) return null;
    return <_Track>[for (final Object? t in json) _Track.fromJson(t) ?? flex1];
  }

  final _TrackKind kind;
  final double? size;
  final double? min;
  final double? max;
  final double factor;

  bool get isRange => kind == _TrackKind.fixed && size == null;
}

/// Grid height rule (`fill`, RULEBOOK §15.3, D8d).
@immutable
class _Fill {
  const _Fill(this.mode, {this.size, this.min, this.max});

  static _Fill? fromJson(Object? json) {
    if (json is! Map<String, Object?>) return null;
    double? d(String k) => json[k] is num ? (json[k]! as num).toDouble() : null;
    final Object? mode = json['mode'];
    if (mode is! String) return null;
    return _Fill(mode, size: d('size'), min: d('min'), max: d('max'));
  }

  final String mode;
  final double? size;
  final double? min;
  final double? max;

  /// The grid height for this rule, or null to use the content height.
  double? height({required double content, required double viewport, required BoxConstraints constraints}) {
    return switch (mode) {
      'viewport' => viewport,
      'parent' => constraints.hasBoundedHeight ? constraints.maxHeight : null,
      'fixed' => size,
      'range' => content.clamp(min ?? 0, max ?? double.infinity),
      'max' => math.min(content, max ?? double.infinity),
      _ => null,
    };
  }

  /// Whether rows can be sized against a known height (so `flex` rows share it).
  bool get bounded => mode != 'parent';
}

/// A child's cell rectangle, 0-based and inclusive.
@immutable
class _Cell {
  const _Cell(this.row0, this.col0, this.row1, this.col1);
  final int row0;
  final int col0;
  final int row1;
  final int col1;
}

// ── grid.fixed ─────────────────────────────────────────────────────────

/// `grid.fixed`: explicit tracks, named areas and placement (RULEBOOK §15.1, D8).
class JotlFixedGrid extends StatelessWidget {
  const JotlFixedGrid({super.key, required this.node});

  final JotlNode node;

  @override
  Widget build(BuildContext context) {
    final JotlScope scope = JotlScope.of(context);
    final JotlTheme theme = scope.theme;
    final double width = scope.resolveWidth(context);

    final List<List<String?>>? areas = _areas(node.attr('areas', width));
    final List<_Track> cols = _Track.list(node.attr('cols', width)) ??
        List<_Track>.filled(areas == null || areas.isEmpty ? 1 : areas.first.length, _Track.flex1);
    final List<_Track>? declaredRows = _Track.list(node.attr('rows', width));
    final double gap = theme.spacing(node.attr('gap', width));
    final double gapRow = theme.spacing(node.attr('gap-row', width), gap);
    final double gapCol = theme.spacing(node.attr('gap-col', width), gap);
    final _Fill? fill = _Fill.fromJson(node.attr('fill', width));

    final List<_Cell> cells = _place(node.children, cols.length, areas, width);
    int rowCount = math.max(declaredRows?.length ?? 0, areas?.length ?? 0);
    for (final _Cell c in cells) {
      rowCount = math.max(rowCount, c.row1 + 1);
    }
    final List<_Track> rows = <_Track>[
      for (int i = 0; i < rowCount; i += 1)
        if (declaredRows != null && i < declaredRows.length) declaredRows[i] else _Track.auto,
    ];

    final List<Widget> children = <Widget>[];
    for (int i = 0; i < node.children.length; i += 1) {
      Widget child = JotlNodeView(node: node.children[i]);
      final _Cell c = cells[i];
      final bool inFlexRow = <int>[for (int r = c.row0; r <= c.row1; r += 1) r].any((int r) => rows[r].kind == _TrackKind.flex);
      // Content larger than a bounded flex row scrolls (D8b).
      if (fill != null && fill.bounded && inFlexRow) child = StretchScroll(child: child);
      final key = scope.keyFor(node.children[i]);
      children.add(key == null ? child : KeyedSubtree(key: key, child: child));
    }

    final Widget grid = _FixedGridLayout(
      cols: cols,
      rows: rows,
      cells: cells,
      gapRow: gapRow,
      gapCol: gapCol,
      fill: fill,
      viewportHeight: MediaQuery.sizeOf(context).height,
      children: children,
    );
    final double pad = theme.spacing(node.attr('pad', width));
    return pad > 0 ? Padding(padding: EdgeInsets.all(pad), child: grid) : grid;
  }

  static List<List<String?>>? _areas(Object? json) {
    if (json is! List<Object?> || json.isEmpty) return null;
    return <List<String?>>[
      for (final Object? row in json)
        <String?>[for (final Object? cell in row is List<Object?> ? row : const <Object?>[]) cell is String ? cell : null],
    ];
  }

  /// Explicit placements first, then automatic placement row by row (D8h, D8i).
  static List<_Cell> _place(List<JotlNode> children, int colCount, List<List<String?>>? areas, double width) {
    final Set<int> taken = <int>{};
    int key(int r, int c) => r * 10000 + c;
    bool free(int r0, int c0, int r1, int c1) {
      if (c0 < 0 || c1 >= colCount) return false;
      for (int r = r0; r <= r1; r += 1) {
        for (int c = c0; c <= c1; c += 1) {
          if (taken.contains(key(r, c))) return false;
        }
      }
      return true;
    }

    void take(_Cell cell) {
      for (int r = cell.row0; r <= cell.row1; r += 1) {
        for (int c = cell.col0; c <= cell.col1; c += 1) {
          taken.add(key(r, c));
        }
      }
    }

    final List<_Cell?> result = List<_Cell?>.filled(children.length, null);
    // Pass 1: areas and fully explicit placements.
    for (int i = 0; i < children.length; i += 1) {
      final JotlNode n = children[i];
      final Object? area = n.attr('area', width);
      if (area is String && areas != null) {
        int r0 = 1 << 30, c0 = 1 << 30, r1 = -1, c1 = -1;
        for (int r = 0; r < areas.length; r += 1) {
          for (int c = 0; c < areas[r].length; c += 1) {
            if (areas[r][c] == area) {
              r0 = math.min(r0, r);
              c0 = math.min(c0, c);
              r1 = math.max(r1, r);
              c1 = math.max(c1, c);
            }
          }
        }
        if (r1 >= 0) {
          result[i] = _Cell(r0, c0, r1, math.min(c1, colCount - 1));
          take(result[i]!);
          continue;
        }
      }
      final (int, int)? col = _range(n.attr('col', width));
      final (int, int)? row = _range(n.attr('row', width));
      if (col != null && row != null) {
        result[i] = _Cell(row.$1, math.min(col.$1, colCount - 1), row.$2, math.min(col.$2, colCount - 1));
        take(result[i]!);
      }
    }
    // Pass 2: partial and automatic placement.
    int cursorRow = 0, cursorCol = 0;
    for (int i = 0; i < children.length; i += 1) {
      if (result[i] != null) continue;
      final JotlNode n = children[i];
      final (int, int)? col = _range(n.attr('col', width));
      final (int, int)? row = _range(n.attr('row', width));
      final Object? span = n.attr('span', width);
      final int w = col != null
          ? col.$2 - col.$1 + 1
          : span == 'full'
              ? colCount
              : span is num
                  ? math.min(span.toInt(), colCount)
                  : 1;
      final int h = row != null ? row.$2 - row.$1 + 1 : 1;
      _Cell? cell;
      if (col != null) {
        final int c0 = math.min(col.$1, colCount - 1);
        final int c1 = math.min(col.$2, colCount - 1);
        for (int r = 0; cell == null; r += 1) {
          if (free(r, c0, r + h - 1, c1)) cell = _Cell(r, c0, r + h - 1, c1);
        }
      } else if (row != null) {
        for (int c = 0; c + w <= colCount && cell == null; c += 1) {
          if (free(row.$1, c, row.$2, c + w - 1)) cell = _Cell(row.$1, c, row.$2, c + w - 1);
        }
        cell ??= _Cell(row.$1, 0, row.$2, w - 1); // overlaps when the row is full
      } else {
        int r = cursorRow, c = cursorCol;
        while (cell == null) {
          if (c + w > colCount) {
            r += 1;
            c = 0;
            continue;
          }
          if (free(r, c, r, c + w - 1)) {
            cell = _Cell(r, c, r, c + w - 1);
          } else {
            c += 1;
          }
        }
        cursorRow = cell.row0;
        cursorCol = cell.col1 + 1;
      }
      result[i] = cell;
      take(cell);
    }
    return result.cast<_Cell>();
  }

  /// IR placement `{start, end}` (1-based, inclusive) → 0-based inclusive.
  static (int, int)? _range(Object? json) {
    if (json is! Map<String, Object?>) return null;
    final Object? s = json['start'], e = json['end'];
    if (s is! num || e is! num) return null;
    return (s.toInt() - 1, e.toInt() - 1);
  }
}

class _FixedGridLayout extends MultiChildRenderObjectWidget {
  const _FixedGridLayout({
    required this.cols,
    required this.rows,
    required this.cells,
    required this.gapRow,
    required this.gapCol,
    required this.fill,
    required this.viewportHeight,
    required super.children,
  });

  final List<_Track> cols;
  final List<_Track> rows;
  final List<_Cell> cells;
  final double gapRow;
  final double gapCol;
  final _Fill? fill;
  final double viewportHeight;

  @override
  RenderObject createRenderObject(BuildContext context) => _RenderFixedGrid()..configure(this);

  @override
  void updateRenderObject(BuildContext context, _RenderFixedGrid renderObject) => renderObject.configure(this);
}

class _GridParentData extends ContainerBoxParentData<RenderBox> {}

typedef _Measure = double Function(RenderBox child, double width);

class _RenderFixedGrid extends RenderBox
    with ContainerRenderObjectMixin<RenderBox, _GridParentData>, RenderBoxContainerDefaultsMixin<RenderBox, _GridParentData> {
  List<_Track> _cols = const <_Track>[];
  List<_Track> _rows = const <_Track>[];
  List<_Cell> _cells = const <_Cell>[];
  double _gapRow = 0;
  double _gapCol = 0;
  _Fill? _fill;
  double _viewportHeight = 0;

  void configure(_FixedGridLayout w) {
    _cols = w.cols;
    _rows = w.rows;
    _cells = w.cells;
    _gapRow = w.gapRow;
    _gapCol = w.gapCol;
    _fill = w.fill;
    _viewportHeight = w.viewportHeight;
    markNeedsLayout();
  }

  @override
  void setupParentData(RenderBox child) {
    if (child.parentData is! _GridParentData) child.parentData = _GridParentData();
  }

  List<RenderBox> get _children {
    final List<RenderBox> out = <RenderBox>[];
    RenderBox? c = firstChild;
    while (c != null) {
      out.add(c);
      c = childAfter(c);
    }
    return out;
  }

  // Column widths for an available width (D8a; flex columns share the rest).
  List<double> _columnSizes(double available, {bool unbounded = false}) {
    final List<RenderBox> kids = _children;
    final int n = _cols.length;
    final List<double> sizes = List<double>.filled(n, 0);
    final List<bool> isFlex = List<bool>.filled(n, false);
    double contentWidth(int col) {
      double w = 0;
      for (int i = 0; i < kids.length && i < _cells.length; i += 1) {
        final _Cell c = _cells[i];
        if (c.col0 == col && c.col1 == col) w = math.max(w, kids[i].getMaxIntrinsicWidth(double.infinity));
      }
      return w;
    }

    for (int i = 0; i < n; i += 1) {
      final _Track t = _cols[i];
      switch (t.kind) {
        case _TrackKind.fixed:
          sizes[i] = t.size ?? t.max ?? 0;
        case _TrackKind.auto:
          sizes[i] = math.min(contentWidth(i), t.max ?? double.infinity);
        case _TrackKind.flex:
          if (unbounded) {
            sizes[i] = contentWidth(i).clamp(t.min ?? 0, t.max ?? double.infinity);
          } else {
            isFlex[i] = true;
          }
      }
    }
    if (unbounded) return sizes;
    final double avail = math.max(0, available - _gapCol * (n - 1));
    _shrinkRanges(_cols, sizes, avail);
    double used = 0;
    for (int i = 0; i < n; i += 1) {
      if (!isFlex[i]) used += sizes[i];
    }
    _distribute(_cols, sizes, isFlex, math.max(0, avail - used));
    return sizes;
  }

  /// `fixed MIN->MAX` tracks give up space toward MIN before anything overflows (D8a).
  static void _shrinkRanges(List<_Track> tracks, List<double> sizes, double avail) {
    double total = 0;
    double shrinkable = 0;
    for (int i = 0; i < tracks.length; i += 1) {
      if (tracks[i].kind != _TrackKind.flex) total += sizes[i];
      if (tracks[i].isRange) shrinkable += (tracks[i].max ?? 0) - (tracks[i].min ?? 0);
    }
    final double excess = total - avail;
    if (excess <= 0 || shrinkable <= 0) return;
    final double k = math.min(1, excess / shrinkable);
    for (int i = 0; i < tracks.length; i += 1) {
      final _Track t = tracks[i];
      if (t.isRange) sizes[i] = (t.max ?? 0) - ((t.max ?? 0) - (t.min ?? 0)) * k;
    }
  }

  /// Shares [free] among flex tracks by factor, respecting their MIN->MAX bounds.
  static void _distribute(List<_Track> tracks, List<double> sizes, List<bool> isFlex, double free) {
    final Set<int> pool = <int>{for (int i = 0; i < tracks.length; i += 1) if (isFlex[i]) i};
    double remaining = free;
    while (pool.isNotEmpty) {
      final double total = pool.fold<double>(0, (double s, int i) => s + tracks[i].factor);
      int? clamped;
      for (final int i in pool) {
        final double share = total > 0 ? remaining * tracks[i].factor / total : 0;
        final _Track t = tracks[i];
        if (t.min != null && share < t.min!) {
          sizes[i] = t.min!;
          clamped = i;
          break;
        }
        if (t.max != null && share > t.max!) {
          sizes[i] = t.max!;
          clamped = i;
          break;
        }
      }
      if (clamped == null) {
        for (final int i in pool) {
          sizes[i] = total > 0 ? math.max(0, remaining * tracks[i].factor / total) : 0;
        }
        return;
      }
      remaining -= sizes[clamped];
      pool.remove(clamped);
    }
  }

  double _span(List<double> sizes, int a, int b, double gap) {
    double s = 0;
    for (int i = a; i <= b && i < sizes.length; i += 1) {
      s += sizes[i];
    }
    return s + gap * (b - a);
  }

  /// Row heights given column widths; [height] is the grid height when known.
  List<double> _rowSizes(List<double> colSizes, _Measure measure, double? height) {
    final List<RenderBox> kids = _children;
    final int m = _rows.length;
    final List<double> sizes = List<double>.filled(m, 0);
    final bool bounded = height != null;
    final List<bool> isFlex = <bool>[for (final _Track t in _rows) bounded && t.kind == _TrackKind.flex];
    final List<double> content = List<double>.filled(m, 0);
    for (int i = 0; i < kids.length && i < _cells.length; i += 1) {
      final _Cell c = _cells[i];
      if (c.row0 != c.row1) continue;
      final double h = measure(kids[i], _span(colSizes, c.col0, c.col1, _gapCol));
      content[c.row0] = math.max(content[c.row0], h);
    }
    for (int r = 0; r < m; r += 1) {
      final _Track t = _rows[r];
      sizes[r] = switch (t.kind) {
        _TrackKind.fixed => t.size ?? t.max ?? 0,
        _TrackKind.auto => math.min(content[r], t.max ?? double.infinity),
        _TrackKind.flex => isFlex[r] ? 0 : content[r].clamp(t.min ?? 0, t.max ?? double.infinity),
      };
    }
    // Items spanning rows grow the last content-sized row they cover.
    for (int i = 0; i < kids.length && i < _cells.length; i += 1) {
      final _Cell c = _cells[i];
      if (c.row0 == c.row1) continue;
      final double need = measure(kids[i], _span(colSizes, c.col0, c.col1, _gapCol));
      final double have = _span(sizes, c.row0, c.row1, _gapRow);
      if (need <= have) continue;
      for (int r = c.row1; r >= c.row0; r -= 1) {
        if (_rows[r].kind == _TrackKind.auto || (_rows[r].kind == _TrackKind.flex && !isFlex[r])) {
          sizes[r] += need - have;
          break;
        }
      }
    }
    if (bounded) {
      final double avail = math.max(0, height - _gapRow * (m - 1));
      _shrinkRanges(_rows, sizes, avail);
      double used = 0;
      for (int r = 0; r < m; r += 1) {
        if (!isFlex[r]) used += sizes[r];
      }
      _distribute(_rows, sizes, isFlex, math.max(0, avail - used));
    }
    return sizes;
  }

  double? _gridHeight(List<double> colSizes, _Measure measure, BoxConstraints constraints) {
    final _Fill? fill = _fill;
    if (fill == null) return null;
    final double content = _sum(_rowSizes(colSizes, measure, null), _gapRow);
    return fill.height(content: content, viewport: _viewportHeight, constraints: constraints);
  }

  static double _sum(List<double> sizes, double gap) =>
      sizes.fold<double>(0, (double s, double x) => s + x) + (sizes.isEmpty ? 0 : gap * (sizes.length - 1));

  double _measureLayout(RenderBox child, double width) {
    child.layout(BoxConstraints(minWidth: width, maxWidth: width), parentUsesSize: true);
    return child.size.height;
  }

  @override
  void performLayout() {
    final BoxConstraints constraints = this.constraints;
    final bool unbounded = !constraints.hasBoundedWidth;
    final List<double> colSizes = _columnSizes(constraints.maxWidth, unbounded: unbounded);
    final double width = unbounded ? _sum(colSizes, _gapCol) : constraints.maxWidth;
    final double? height = _gridHeight(colSizes, _measureLayout, constraints);
    final List<double> rowSizes = _rowSizes(colSizes, _measureLayout, height);

    final List<double> xs = _offsets(colSizes, _gapCol);
    final List<double> ys = _offsets(rowSizes, _gapRow);
    final List<RenderBox> kids = _children;
    for (int i = 0; i < kids.length; i += 1) {
      final RenderBox child = kids[i];
      if (i >= _cells.length) {
        child.layout(const BoxConstraints.tightFor(width: 0, height: 0));
        continue;
      }
      final _Cell c = _cells[i];
      final double w = _span(colSizes, c.col0, c.col1, _gapCol);
      final double h = _span(rowSizes, c.row0, c.row1, _gapRow);
      child.layout(BoxConstraints.tight(Size(math.max(0, w), math.max(0, h))));
      (child.parentData! as _GridParentData).offset = Offset(xs[c.col0], ys[c.row0]);
    }
    size = constraints.constrain(Size(width, height ?? _sum(rowSizes, _gapRow)));
  }

  static List<double> _offsets(List<double> sizes, double gap) {
    final List<double> out = <double>[];
    double x = 0;
    for (final double s in sizes) {
      out.add(x);
      x += s + gap;
    }
    return out;
  }

  double _intrinsicHeight(double width) {
    if (!width.isFinite) return 0;
    final List<double> colSizes = _columnSizes(width);
    double measure(RenderBox child, double w) => child.getMaxIntrinsicHeight(w);
    final double? height = _gridHeight(colSizes, measure, BoxConstraints(maxWidth: width));
    return height ?? _sum(_rowSizes(colSizes, measure, null), _gapRow);
  }

  @override
  double computeMinIntrinsicWidth(double height) => _sum(_columnSizes(0, unbounded: true), _gapCol);

  @override
  double computeMaxIntrinsicWidth(double height) => _sum(_columnSizes(0, unbounded: true), _gapCol);

  @override
  double computeMinIntrinsicHeight(double width) => _intrinsicHeight(width);

  @override
  double computeMaxIntrinsicHeight(double width) => _intrinsicHeight(width);

  @override
  Size computeDryLayout(BoxConstraints constraints) {
    final double width = constraints.hasBoundedWidth ? constraints.maxWidth : computeMaxIntrinsicWidth(double.infinity);
    return constraints.constrain(Size(width, _intrinsicHeight(width)));
  }

  @override
  void paint(PaintingContext context, Offset offset) => defaultPaint(context, offset);

  @override
  bool hitTestChildren(BoxHitTestResult result, {required Offset position}) => defaultHitTestChildren(result, position: position);
}

// ── grid.flow ──────────────────────────────────────────────────────────

/// `grid.flow`: items flow in source order and wrap into rows (RULEBOOK §15.2, D8c, D8g).
class JotlFlowGrid extends StatelessWidget {
  const JotlFlowGrid({super.key, required this.node});

  final JotlNode node;

  @override
  Widget build(BuildContext context) {
    final JotlScope scope = JotlScope.of(context);
    final JotlTheme theme = scope.theme;
    final double width = scope.resolveWidth(context);
    final double gap = theme.spacing(node.attr('gap', width));
    final Object? cols = node.attr('cols', width);
    final Object? rows = node.attr('rows', width);
    final _FlowRule rule = _FlowRule.fromJson(cols, theme.minFlowItemWidth);
    final double? rowHeight = rows is Map<String, Object?> && rows['mode'] == 'fixed' && rows['size'] is num ? (rows['size']! as num).toDouble() : null;

    Widget grid = _FlowGridLayout(
      rule: rule,
      gapRow: theme.spacing(node.attr('gap-row', width), gap),
      gapCol: theme.spacing(node.attr('gap-col', width), gap),
      rowHeight: rowHeight,
      spans: <int?>[
        for (final JotlNode c in node.children)
          switch (c.attr('span', width)) {
            'full' => null,
            final num n => n.toInt(),
            _ => 1,
          },
      ],
      children: <Widget>[for (final JotlNode c in node.children) JotlNodeView(key: scope.keyFor(c), node: c)],
    );
    final _Fill? fill = _Fill.fromJson(node.attr('fill', width));
    if (fill != null && fill.mode != 'parent') {
      final double vh = MediaQuery.sizeOf(context).height;
      grid = ConstrainedBox(
        constraints: switch (fill.mode) {
          'viewport' => BoxConstraints.tightFor(height: vh),
          'fixed' => BoxConstraints.tightFor(height: fill.size),
          'range' => BoxConstraints(minHeight: fill.min ?? 0, maxHeight: fill.max ?? double.infinity),
          _ => BoxConstraints(maxHeight: fill.max ?? double.infinity),
        },
        child: SingleChildScrollView(child: grid),
      );
    }
    final double pad = theme.spacing(node.attr('pad', width));
    return pad > 0 ? Padding(padding: EdgeInsets.all(pad), child: grid) : grid;
  }
}

@immutable
class _FlowRule {
  const _FlowRule({required this.fit, required this.min, this.max, this.maxCount});

  factory _FlowRule.fromJson(Object? json, double themeMin) {
    if (json is Map<String, Object?>) {
      double? d(String k) => json[k] is num ? (json[k]! as num).toDouble() : null;
      if (json['mode'] == 'fit') {
        return _FlowRule(fit: true, min: d('min') ?? themeMin, max: d('max'), maxCount: d('maxCount')?.toInt());
      }
      if (json['mode'] == 'count') {
        return _FlowRule(fit: false, min: d('min') ?? themeMin, maxCount: d('max')?.toInt() ?? 1);
      }
    }
    return _FlowRule(fit: false, min: themeMin, maxCount: 1);
  }

  final bool fit;
  final double min;
  final double? max;
  final int? maxCount;

  /// Columns and item width for an available width.
  (int, double) columns(double width, double gap) {
    if (!width.isFinite) return (maxCount ?? 1, max ?? min);
    int n;
    if (fit) {
      n = math.max(1, ((width + gap) / (min + gap)).floor());
      if (maxCount != null) n = math.min(n, maxCount!);
    } else {
      n = math.max(1, maxCount ?? 1);
      while (n > 1 && (width - gap * (n - 1)) / n < min) {
        n -= 1;
      }
    }
    double item = (width - gap * (n - 1)) / n;
    if (max != null) item = math.min(item, max!);
    return (n, math.max(0, item));
  }
}

class _FlowGridLayout extends MultiChildRenderObjectWidget {
  const _FlowGridLayout({
    required this.rule,
    required this.gapRow,
    required this.gapCol,
    required this.rowHeight,
    required this.spans,
    required super.children,
  });

  final _FlowRule rule;
  final double gapRow;
  final double gapCol;
  final double? rowHeight;

  /// Slots per child; null for `span=full`.
  final List<int?> spans;

  @override
  RenderObject createRenderObject(BuildContext context) => _RenderFlowGrid()..configure(this);

  @override
  void updateRenderObject(BuildContext context, _RenderFlowGrid renderObject) => renderObject.configure(this);
}

class _RenderFlowGrid extends RenderBox
    with ContainerRenderObjectMixin<RenderBox, _GridParentData>, RenderBoxContainerDefaultsMixin<RenderBox, _GridParentData> {
  late _FlowRule _rule;
  double _gapRow = 0;
  double _gapCol = 0;
  double? _rowHeight;
  List<int?> _spans = const <int?>[];

  void configure(_FlowGridLayout w) {
    _rule = w.rule;
    _gapRow = w.gapRow;
    _gapCol = w.gapCol;
    _rowHeight = w.rowHeight;
    _spans = w.spans;
    markNeedsLayout();
  }

  @override
  void setupParentData(RenderBox child) {
    if (child.parentData is! _GridParentData) child.parentData = _GridParentData();
  }

  /// Rows of (child, slot, slots) for a column count.
  List<List<(RenderBox, int, int)>> _rows(int n) {
    final List<List<(RenderBox, int, int)>> rows = <List<(RenderBox, int, int)>>[];
    List<(RenderBox, int, int)> row = <(RenderBox, int, int)>[];
    int used = 0;
    int i = 0;
    RenderBox? child = firstChild;
    while (child != null) {
      final int? span = i < _spans.length ? _spans[i] : 1;
      final int slots = span == null ? n : math.max(1, math.min(span, n));
      if (used + slots > n && row.isNotEmpty) {
        rows.add(row);
        row = <(RenderBox, int, int)>[];
        used = 0;
      }
      row.add((child, used, slots));
      used += slots;
      child = childAfter(child);
      i += 1;
    }
    if (row.isNotEmpty) rows.add(row);
    return rows;
  }

  double _cellWidth(double item, int slots) => item * slots + _gapCol * (slots - 1);

  double _layout({required double width, required bool dry, required bool position}) {
    final (int n, double item) = _rule.columns(width, _gapCol);
    double y = 0;
    final List<List<(RenderBox, int, int)>> rows = _rows(n);
    for (int r = 0; r < rows.length; r += 1) {
      double h = _rowHeight ?? 0;
      if (_rowHeight == null) {
        for (final (RenderBox child, int _, int slots) in rows[r]) {
          final double w = _cellWidth(item, slots);
          if (dry) {
            h = math.max(h, child.getMaxIntrinsicHeight(w));
          } else {
            child.layout(BoxConstraints(minWidth: w, maxWidth: w), parentUsesSize: true);
            h = math.max(h, child.size.height);
          }
        }
      }
      if (position) {
        for (final (RenderBox child, int slot, int slots) in rows[r]) {
          child.layout(BoxConstraints.tight(Size(_cellWidth(item, slots), h)));
          (child.parentData! as _GridParentData).offset = Offset(slot * (item + _gapCol), y);
        }
      }
      y += h + (r < rows.length - 1 ? _gapRow : 0);
    }
    return y;
  }

  @override
  void performLayout() {
    final double width = constraints.hasBoundedWidth ? constraints.maxWidth : computeMaxIntrinsicWidth(double.infinity);
    final double height = _layout(width: width, dry: false, position: true);
    size = constraints.constrain(Size(width, height));
  }

  @override
  double computeMinIntrinsicWidth(double height) => _rule.min;

  @override
  double computeMaxIntrinsicWidth(double height) {
    final int n = _rule.maxCount ?? 1;
    final double item = _rule.max ?? _rule.min;
    return item * n + _gapCol * (n - 1);
  }

  @override
  double computeMinIntrinsicHeight(double width) => computeMaxIntrinsicHeight(width);

  @override
  double computeMaxIntrinsicHeight(double width) => width.isFinite ? _layout(width: width, dry: true, position: false) : 0;

  @override
  Size computeDryLayout(BoxConstraints constraints) {
    final double width = constraints.hasBoundedWidth ? constraints.maxWidth : computeMaxIntrinsicWidth(double.infinity);
    return constraints.constrain(Size(width, computeMaxIntrinsicHeight(width)));
  }

  @override
  void paint(PaintingContext context, Offset offset) => defaultPaint(context, offset);

  @override
  bool hitTestChildren(BoxHitTestResult result, {required Offset position}) => defaultHitTestChildren(result, position: position);
}

// ── stretch-or-scroll cells ────────────────────────────────────────────

/// A vertical scroll view whose child is at least as tall as the view: content
/// shorter than a bounded `flex` row fills the cell, longer content scrolls (D8b).
class StretchScroll extends StatelessWidget {
  const StretchScroll({super.key, required this.child});

  final Widget child;

  @override
  Widget build(BuildContext context) {
    return Scrollable(
      axisDirection: AxisDirection.down,
      viewportBuilder: (BuildContext context, ViewportOffset offset) => _StretchViewport(offset: offset, child: child),
    );
  }
}

class _StretchViewport extends SingleChildRenderObjectWidget {
  const _StretchViewport({required this.offset, required super.child});

  final ViewportOffset offset;

  @override
  RenderObject createRenderObject(BuildContext context) => _RenderStretchViewport(offset);

  @override
  void updateRenderObject(BuildContext context, _RenderStretchViewport renderObject) => renderObject.offset = offset;
}

class _RenderStretchViewport extends RenderBox with RenderObjectWithChildMixin<RenderBox> {
  _RenderStretchViewport(this._offset);

  ViewportOffset _offset;
  final LayerHandle<ClipRectLayer> _clip = LayerHandle<ClipRectLayer>();

  set offset(ViewportOffset value) {
    if (value == _offset) return;
    if (attached) _offset.removeListener(markNeedsPaint);
    _offset = value;
    if (attached) _offset.addListener(markNeedsPaint);
    markNeedsLayout();
  }

  @override
  void attach(PipelineOwner owner) {
    super.attach(owner);
    _offset.addListener(markNeedsPaint);
  }

  @override
  void detach() {
    _offset.removeListener(markNeedsPaint);
    super.detach();
  }

  @override
  void dispose() {
    _clip.layer = null;
    super.dispose();
  }

  @override
  bool get isRepaintBoundary => true;

  double get _overflow => child == null ? 0 : math.max(0, child!.size.height - size.height);

  Offset get _paintOffset => Offset(0, -_offset.pixels.clamp(0.0, _overflow));

  @override
  void performLayout() {
    final RenderBox? c = child;
    if (c == null) {
      size = constraints.smallest;
    } else if (constraints.hasBoundedHeight) {
      c.layout(
        BoxConstraints(minWidth: constraints.minWidth, maxWidth: constraints.maxWidth, minHeight: constraints.maxHeight),
        parentUsesSize: true,
      );
      size = constraints.constrain(Size(c.size.width, constraints.maxHeight));
    } else {
      c.layout(constraints, parentUsesSize: true);
      size = constraints.constrain(c.size);
    }
    _offset.applyViewportDimension(size.height);
    _offset.applyContentDimensions(0, _overflow);
  }

  @override
  void paint(PaintingContext context, Offset offset) {
    final RenderBox? c = child;
    if (c == null) return;
    if (_overflow <= 0) {
      _clip.layer = null;
      context.paintChild(c, offset);
      return;
    }
    _clip.layer = context.pushClipRect(
      needsCompositing,
      offset,
      Offset.zero & size,
      (PaintingContext context, Offset offset) => context.paintChild(c, offset + _paintOffset),
      oldLayer: _clip.layer,
    );
  }

  @override
  void applyPaintTransform(RenderBox child, Matrix4 transform) => transform.translateByDouble(0, _paintOffset.dy, 0, 1);

  @override
  bool hitTestChildren(BoxHitTestResult result, {required Offset position}) {
    final RenderBox? c = child;
    if (c == null || !(Offset.zero & size).contains(position)) return false;
    return result.addWithPaintOffset(
      offset: _paintOffset,
      position: position,
      hitTest: (BoxHitTestResult result, Offset transformed) => c.hitTest(result, position: transformed),
    );
  }

  @override
  double computeMinIntrinsicWidth(double height) => child?.getMinIntrinsicWidth(height) ?? 0;

  @override
  double computeMaxIntrinsicWidth(double height) => child?.getMaxIntrinsicWidth(height) ?? 0;

  @override
  double computeMinIntrinsicHeight(double width) => child?.getMinIntrinsicHeight(width) ?? 0;

  @override
  double computeMaxIntrinsicHeight(double width) => child?.getMaxIntrinsicHeight(width) ?? 0;

  @override
  Size computeDryLayout(BoxConstraints constraints) {
    final Size childSize = child?.getDryLayout(constraints.copyWith(minHeight: 0)) ?? Size.zero;
    return constraints.hasBoundedHeight
        ? constraints.constrain(Size(childSize.width, constraints.maxHeight))
        : constraints.constrain(childSize);
  }
}
