import 'dart:async';
import 'dart:math' as math;

import 'package:material_ui/material_ui.dart';
import 'package:flutter/rendering.dart';

import '../document.dart';
import '../render.dart';
import '../scope.dart';
import '../theme.dart';

/// `carousel` and its variants (RULEBOOK §14.4, D10).
class JotlCarousel extends StatefulWidget {
  const JotlCarousel({super.key, required this.node});

  final JotlNode node;

  @override
  State<JotlCarousel> createState() => _JotlCarouselState();
}

class _JotlCarouselState extends State<JotlCarousel> {
  final ScrollController _scroll = ScrollController();
  final _ItemOffsets _offsets = _ItemOffsets();
  Timer? _timer;
  int _index = 0;
  Duration? _interval;

  JotlNode get node => widget.node;
  bool get _slideshow => node.variant == 'slideshow';
  int get _count => node.children.length;

  @override
  void initState() {
    super.initState();
    _scroll.addListener(_onScroll);
  }

  @override
  void dispose() {
    _timer?.cancel();
    _scroll.dispose();
    super.dispose();
  }

  void _onScroll() {
    if (!_scroll.hasClients || _offsets.items.isEmpty) return;
    final int i = _nearestItem(_scroll.offset);
    if (i != _index) setState(() => _index = i);
  }

  int _nearestItem(double offset) {
    int best = 0;
    double bestD = double.infinity;
    for (int i = 0; i < _offsets.items.length; i += 1) {
      final double d = (_offsets.items[i] - offset).abs();
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return best;
  }

  void _syncTimer(bool auto, Duration interval) {
    if (!auto || _count < 2) {
      _timer?.cancel();
      _timer = null;
      _interval = null;
      return;
    }
    if (_timer != null && _interval == interval) return;
    _timer?.cancel();
    _interval = interval;
    _timer = Timer.periodic(interval, (_) => _go(1, wrap: true));
  }

  void _go(int delta, {bool wrap = false}) {
    if (!mounted || _count == 0) return;
    final bool loop = node.attr('loop', JotlScope.of(context).resolveWidth(context)) == true || wrap;
    int next = _index + delta;
    if (next >= _count) {
      if (!loop) return;
      next = 0;
    } else if (next < 0) {
      if (!loop) return;
      next = _count - 1;
    }
    if (_slideshow) {
      setState(() => _index = next);
      return;
    }
    if (!_scroll.hasClients) return;
    final double max = _scroll.position.maxScrollExtent;
    final double target = node.variant == 'paged'
        ? (_scroll.offset + delta * _scroll.position.viewportDimension).clamp(0.0, max)
        : (next < _offsets.items.length ? _offsets.items[next] : 0.0).clamp(0.0, max);
    _scroll.animateTo(target, duration: const Duration(milliseconds: 350), curve: Curves.easeOutCubic);
  }

  @override
  Widget build(BuildContext context) {
    final JotlScope scope = JotlScope.of(context);
    final JotlTheme theme = scope.theme;
    final double width = scope.resolveWidth(context);
    final Object? interval = node.attr('interval', width);
    _syncTimer(node.attr('auto', width) == true, Duration(milliseconds: interval is num ? interval.round() : 5000));
    final bool controls = node.attr('controls', width) == true;
    final bool indicators = node.attr('indicators', width) == true;
    final List<Widget> items = <Widget>[for (final JotlNode c in node.children) JotlNodeView(node: c)];

    Widget body;
    if (_slideshow) {
      body = GestureDetector(
        onHorizontalDragEnd: (DragEndDetails d) {
          final double v = d.primaryVelocity ?? 0;
          if (v < -100) _go(1);
          if (v > 100) _go(-1);
        },
        child: _Slides(
          index: math.min(_index, math.max(0, _count - 1)),
          children: <Widget>[
            for (int i = 0; i < items.length; i += 1)
              TickerMode(enabled: i == _index, child: ExcludeFocus(excluding: i != _index, child: items[i])),
          ],
        ),
      );
    } else {
      final Object? itemWidth = node.attr('item-width', width);
      final Widget row = _CarouselRow(
        gap: theme.spacing(node.attr('gap', width)),
        fraction: theme.carouselItemFraction,
        itemWidth: itemWidth is num ? itemWidth.toDouble() : null,
        offsets: _offsets,
        children: items,
      );
      body = Scrollable(
        axisDirection: AxisDirection.right,
        controller: _scroll,
        physics: switch (node.variant) {
          'snap' => _SnapPhysics(_offsets),
          'paged' => const PageScrollPhysics(),
          _ => null,
        },
        viewportBuilder: (BuildContext context, ViewportOffset offset) => _CarouselViewport(offset: offset, child: row),
      );
    }

    // Controls and indicators sit in a bar under the items, so they never cover content.
    final bool showControls = controls && _count > 1;
    final bool showIndicators = indicators && _count > 1;
    if (showControls || showIndicators) {
      final ColorScheme scheme = Theme.of(context).colorScheme;
      body = Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 4,
        children: <Widget>[
          body,
          Row(
            mainAxisAlignment: MainAxisAlignment.center,
            spacing: 6,
            children: <Widget>[
              if (showControls) _arrow(Icons.chevron_left, 'Previous', () => _go(-1)),
              if (showIndicators)
                for (int i = 0; i < _count; i += 1)
                  AnimatedContainer(
                    duration: const Duration(milliseconds: 200),
                    width: i == _index ? 18 : 8,
                    height: 8,
                    decoration: BoxDecoration(
                      color: i == _index ? scheme.primary : scheme.outlineVariant,
                      borderRadius: BorderRadius.circular(4),
                    ),
                  ),
              if (showControls) _arrow(Icons.chevron_right, 'Next', () => _go(1)),
            ],
          ),
        ],
      );
    }
    return Semantics(container: true, label: 'Carousel, item ${_index + 1} of $_count', child: body);
  }

  Widget _arrow(IconData icon, String label, VoidCallback onTap) =>
      IconButton(icon: Icon(icon), tooltip: label, onPressed: onTap, visualDensity: VisualDensity.compact);
}

/// Start offsets of carousel items, written during layout and read by snapping.
class _ItemOffsets {
  List<double> items = const <double>[];
}

/// Settles on the start of the nearest item in the direction of the fling.
class _SnapPhysics extends ScrollPhysics {
  const _SnapPhysics(this.offsets, {super.parent});

  final _ItemOffsets offsets;

  @override
  _SnapPhysics applyTo(ScrollPhysics? ancestor) => _SnapPhysics(offsets, parent: buildParent(ancestor));

  @override
  Simulation? createBallisticSimulation(ScrollMetrics position, double velocity) {
    if (offsets.items.isEmpty ||
        (velocity <= 0 && position.pixels <= position.minScrollExtent) ||
        (velocity >= 0 && position.pixels >= position.maxScrollExtent)) {
      return super.createBallisticSimulation(position, velocity);
    }
    final double projected = position.pixels + velocity * 0.25;
    double target = offsets.items.first;
    for (final double o in offsets.items) {
      if ((o - projected).abs() < (target - projected).abs()) target = o;
    }
    target = target.clamp(position.minScrollExtent, position.maxScrollExtent);
    if ((target - position.pixels).abs() < toleranceFor(position).distance) return null;
    return ScrollSpringSimulation(spring, position.pixels, target, velocity, tolerance: toleranceFor(position));
  }
}

/// Lays carousel items out in a row: each as wide as its content up to
/// [fraction] of the visible width (or exactly [itemWidth]), all as tall as the tallest (D10).
class _CarouselRow extends MultiChildRenderObjectWidget {
  const _CarouselRow({
    required this.gap,
    required this.fraction,
    required this.itemWidth,
    required this.offsets,
    required super.children,
  });

  final double gap;
  final double fraction;
  final double? itemWidth;
  final _ItemOffsets offsets;

  @override
  RenderObject createRenderObject(BuildContext context) =>
      _RenderCarouselRow(MediaQuery.sizeOf(context).width)..configure(this);

  @override
  void updateRenderObject(BuildContext context, _RenderCarouselRow renderObject) {
    renderObject.fallbackWidth = MediaQuery.sizeOf(context).width;
    renderObject.configure(this);
  }
}

class _RowParentData extends ContainerBoxParentData<RenderBox> {}

class _RenderCarouselRow extends RenderBox
    with ContainerRenderObjectMixin<RenderBox, _RowParentData>, RenderBoxContainerDefaultsMixin<RenderBox, _RowParentData> {
  _RenderCarouselRow(this.fallbackWidth);

  /// Used for the width cap when the carousel's own width is unknown (unbounded parent).
  double fallbackWidth;

  /// The carousel's visible width: [_CarouselViewport] passes it as the minimum width.
  double _visibleWidth(BoxConstraints c) => c.minWidth > 0 && c.minWidth.isFinite ? c.minWidth : fallbackWidth;
  double _gap = 0;
  double _fraction = 0.85;
  double? _itemWidth;
  _ItemOffsets _offsets = _ItemOffsets();

  void configure(_CarouselRow w) {
    _gap = w.gap;
    _fraction = w.fraction;
    _itemWidth = w.itemWidth;
    _offsets = w.offsets;
    markNeedsLayout();
  }

  @override
  void setupParentData(RenderBox child) {
    if (child.parentData is! _RowParentData) child.parentData = _RowParentData();
  }

  double _widthOf(RenderBox child, double visible) {
    if (_itemWidth != null) return _itemWidth!;
    return math.min(child.getMaxIntrinsicWidth(double.infinity), visible * _fraction);
  }

  @override
  void performLayout() {
    final List<(RenderBox, double)> items = <(RenderBox, double)>[];
    final double visible = _visibleWidth(constraints);
    double height = 0;
    RenderBox? child = firstChild;
    while (child != null) {
      final double w = _widthOf(child, visible);
      child.layout(BoxConstraints(minWidth: w, maxWidth: w), parentUsesSize: true);
      height = math.max(height, child.size.height);
      items.add((child, w));
      child = childAfter(child);
    }
    if (constraints.hasBoundedHeight) height = math.min(height, constraints.maxHeight);
    double x = 0;
    final List<double> offsets = <double>[];
    for (final (RenderBox c, double w) in items) {
      c.layout(BoxConstraints.tight(Size(w, height)));
      (c.parentData! as _RowParentData).offset = Offset(x, 0);
      offsets.add(x);
      x += w + _gap;
    }
    _offsets.items = offsets;
    size = constraints.constrain(Size(items.isEmpty ? 0 : x - _gap, height));
  }

  @override
  double computeMaxIntrinsicHeight(double width) {
    double h = 0;
    RenderBox? child = firstChild;
    while (child != null) {
      h = math.max(h, child.getMaxIntrinsicHeight(_widthOf(child, fallbackWidth)));
      child = childAfter(child);
    }
    return h;
  }

  @override
  double computeMinIntrinsicHeight(double width) => computeMaxIntrinsicHeight(width);

  @override
  double computeMaxIntrinsicWidth(double height) {
    double w = 0;
    int n = 0;
    RenderBox? child = firstChild;
    while (child != null) {
      w += _widthOf(child, fallbackWidth);
      n += 1;
      child = childAfter(child);
    }
    return w + _gap * math.max(0, n - 1);
  }

  @override
  double computeMinIntrinsicWidth(double height) => computeMaxIntrinsicWidth(height);

  @override
  Size computeDryLayout(BoxConstraints constraints) =>
      constraints.constrain(Size(computeMaxIntrinsicWidth(double.infinity), computeMaxIntrinsicHeight(double.infinity)));

  @override
  void paint(PaintingContext context, Offset offset) => defaultPaint(context, offset);

  @override
  bool hitTestChildren(BoxHitTestResult result, {required Offset position}) => defaultHitTestChildren(result, position: position);
}

/// Horizontal viewport for carousel rows. Unlike a plain horizontal scroll view it
/// passes its own width to the row as `minWidth`, so items can be capped at a
/// fraction of the carousel rather than of the screen (D10).
class _CarouselViewport extends SingleChildRenderObjectWidget {
  const _CarouselViewport({required this.offset, required super.child});

  final ViewportOffset offset;

  @override
  RenderObject createRenderObject(BuildContext context) => _RenderCarouselViewport(offset);

  @override
  void updateRenderObject(BuildContext context, _RenderCarouselViewport renderObject) => renderObject.offset = offset;
}

class _RenderCarouselViewport extends RenderBox with RenderObjectWithChildMixin<RenderBox> {
  _RenderCarouselViewport(this._offset);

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

  double get _overflow => child == null ? 0 : math.max(0, child!.size.width - size.width);

  Offset get _paintOffset => Offset(-_offset.pixels.clamp(0.0, _overflow), 0);

  BoxConstraints _childConstraints(BoxConstraints c) => BoxConstraints(
        minWidth: c.hasBoundedWidth ? c.maxWidth : 0,
        minHeight: c.minHeight,
        maxHeight: c.maxHeight,
      );

  @override
  void performLayout() {
    final RenderBox? c = child;
    if (c == null) {
      size = constraints.smallest;
    } else {
      c.layout(_childConstraints(constraints), parentUsesSize: true);
      size = constraints.constrain(Size(constraints.hasBoundedWidth ? constraints.maxWidth : c.size.width, c.size.height));
    }
    _offset.applyViewportDimension(size.width);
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
  void applyPaintTransform(RenderBox child, Matrix4 transform) => transform.translateByDouble(_paintOffset.dx, 0, 0, 1);

  @override
  Rect? describeApproximatePaintClip(RenderObject child) => _overflow > 0 ? Offset.zero & size : null;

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
  double computeMinIntrinsicWidth(double height) => 0;

  @override
  double computeMaxIntrinsicWidth(double height) => child?.getMaxIntrinsicWidth(height) ?? 0;

  @override
  double computeMinIntrinsicHeight(double width) => child?.getMinIntrinsicHeight(double.infinity) ?? 0;

  @override
  double computeMaxIntrinsicHeight(double width) => child?.getMaxIntrinsicHeight(double.infinity) ?? 0;

  @override
  Size computeDryLayout(BoxConstraints constraints) {
    final Size childSize = child?.getDryLayout(_childConstraints(constraints)) ?? Size.zero;
    return constraints.constrain(Size(constraints.hasBoundedWidth ? constraints.maxWidth : childSize.width, childSize.height));
  }
}

/// Slideshow body: every slide is laid out at the full width and the height of
/// the tallest slide (D10); only the slide at [index] is painted, hit-tested
/// and exposed to semantics.
class _Slides extends MultiChildRenderObjectWidget {
  const _Slides({required this.index, required super.children});

  final int index;

  @override
  RenderObject createRenderObject(BuildContext context) => _RenderSlides(index);

  @override
  void updateRenderObject(BuildContext context, _RenderSlides renderObject) => renderObject.index = index;
}

class _SlideParentData extends ContainerBoxParentData<RenderBox> {}

class _RenderSlides extends RenderBox
    with ContainerRenderObjectMixin<RenderBox, _SlideParentData>, RenderBoxContainerDefaultsMixin<RenderBox, _SlideParentData> {
  _RenderSlides(this._index);

  int _index;
  set index(int value) {
    if (value == _index) return;
    _index = value;
    markNeedsPaint();
    markNeedsSemanticsUpdate();
  }

  RenderBox? get _current {
    RenderBox? child = firstChild;
    for (int i = 0; child != null && i < _index; i += 1) {
      child = childAfter(child);
    }
    return child;
  }

  @override
  void setupParentData(RenderBox child) {
    if (child.parentData is! _SlideParentData) child.parentData = _SlideParentData();
  }

  double _width(BoxConstraints c) {
    if (c.hasBoundedWidth) return c.maxWidth;
    double w = 0;
    RenderBox? child = firstChild;
    while (child != null) {
      w = math.max(w, child.getMaxIntrinsicWidth(double.infinity));
      child = childAfter(child);
    }
    return c.constrainWidth(w);
  }

  @override
  void performLayout() {
    final double width = _width(constraints);
    double height = 0;
    RenderBox? child = firstChild;
    while (child != null) {
      child.layout(BoxConstraints(minWidth: width, maxWidth: width, maxHeight: constraints.maxHeight), parentUsesSize: true);
      height = math.max(height, child.size.height);
      child = childAfter(child);
    }
    height = constraints.constrainHeight(height);
    child = firstChild;
    while (child != null) {
      child.layout(BoxConstraints.tight(Size(width, height)));
      child = childAfter(child);
    }
    size = Size(width, height);
  }

  @override
  void paint(PaintingContext context, Offset offset) {
    final RenderBox? c = _current;
    if (c != null) context.paintChild(c, offset);
  }

  @override
  bool hitTestChildren(BoxHitTestResult result, {required Offset position}) =>
      _current?.hitTest(result, position: position) ?? false;

  @override
  void visitChildrenForSemantics(RenderObjectVisitor visitor) {
    final RenderBox? c = _current;
    if (c != null) visitor(c);
  }

  @override
  double computeMinIntrinsicWidth(double height) {
    double w = 0;
    RenderBox? child = firstChild;
    while (child != null) {
      w = math.max(w, child.getMinIntrinsicWidth(height));
      child = childAfter(child);
    }
    return w;
  }

  @override
  double computeMaxIntrinsicWidth(double height) {
    double w = 0;
    RenderBox? child = firstChild;
    while (child != null) {
      w = math.max(w, child.getMaxIntrinsicWidth(height));
      child = childAfter(child);
    }
    return w;
  }

  @override
  double computeMinIntrinsicHeight(double width) => computeMaxIntrinsicHeight(width);

  @override
  double computeMaxIntrinsicHeight(double width) {
    double h = 0;
    RenderBox? child = firstChild;
    while (child != null) {
      h = math.max(h, child.getMaxIntrinsicHeight(width));
      child = childAfter(child);
    }
    return h;
  }

  @override
  Size computeDryLayout(BoxConstraints constraints) {
    final double width = constraints.hasBoundedWidth ? constraints.maxWidth : computeMaxIntrinsicWidth(double.infinity);
    return constraints.constrain(Size(width, computeMaxIntrinsicHeight(width)));
  }
}
