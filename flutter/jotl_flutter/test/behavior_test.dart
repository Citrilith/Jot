import 'dart:convert';
import 'dart:io';

import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:jotl_flutter/jotl_flutter.dart';
import 'package:material_ui/material_ui.dart';

import 'helpers.dart';

JotlDocument load(String name) => JotlDocument.parse(File('${casesDir.path}/$name.ir.json').readAsStringSync());

Finder byId(String testId) => find.byKey(ValueKey<String>(testId));

Rect rectOf(WidgetTester tester, String testId) => tester.getRect(byId(testId));

Future<void> pumpCase(WidgetTester tester, String name, double width, {double height = 1600, double? viewWidth}) async {
  await setWidth(tester, width, height: height);
  await tester.pumpWidget(app(JotlView(document: load(name), imageBuilder: testImage, width: viewWidth)));
  await tester.pump();
  expect(tester.takeException(), isNull);
}

void main() {
  group('flex (005)', () {
    for (final double width in testWidths) {
      testWidgets('grow, justify and direction at ${width.toInt()}px', (WidgetTester tester) async {
        await pumpCase(tester, '005-flex-layout', width);

        // grow: free space is shared 1:2; the button keeps its natural width at the end.
        final Rect row = rectOf(tester, 'row');
        final Rect g1 = rectOf(tester, 'g1');
        final Rect g2 = rectOf(tester, 'g2');
        final Rect btn = rectOf(tester, 'btn');
        expect(g1.left, row.left);
        expect(g2.left, moreOrLessEquals(g1.right + 16)); // gap=md
        expect(g2.width, moreOrLessEquals(2 * g1.width));
        expect(btn.right, moreOrLessEquals(row.right));

        // justify=between puts the two buttons at the ends.
        final Rect between = rectOf(tester, 'between');
        expect(rectOf(tester, 'left').left, between.left);
        expect(rectOf(tester, 'right').right, moreOrLessEquals(between.right));

        // dir=col dir^desktop=row
        final Rect r1 = rectOf(tester, 'r1');
        final Rect r2 = rectOf(tester, 'r2');
        if (width >= 1024) {
          expect(r2.top, r1.top);
          expect(r2.left, moreOrLessEquals(r1.right + 8)); // gap=sm
        } else {
          expect(r2.left, r1.left);
          expect(r2.top, moreOrLessEquals(r1.bottom + 8));
          expect(r1.width, rectOf(tester, 'resp').width); // align defaults to stretch
        }
      });
    }

    testWidgets('wrap moves buttons to new lines on a phone only', (WidgetTester tester) async {
      await pumpCase(tester, '005-flex-layout', 390);
      expect(rectOf(tester, 'w7').top, greaterThan(rectOf(tester, 'w1').bottom));
      await pumpCase(tester, '005-flex-layout', 1280);
      expect(rectOf(tester, 'w7').top, rectOf(tester, 'w1').top);
    });

    testWidgets('JotlView.width overrides the viewport for breakpoints', (WidgetTester tester) async {
      await pumpCase(tester, '005-flex-layout', 390, viewWidth: 1280);
      expect(rectOf(tester, 'r2').top, rectOf(tester, 'r1').top);
    });

    testWidgets('a row inside a justify=between row keeps its natural width', (WidgetTester tester) async {
      // The cart line of examples/server: name on the left, price and button on the right.
      Map<String, Object?> node(String tag, String id, {Map<String, Object?> attrs = const <String, Object?>{}, List<Object?>? content, List<Object?>? children}) =>
          <String, Object?>{
            'tag': tag,
            'attrs': attrs,
            'data': <String, Object?>{'testid': id},
            'content': ?content,
            'children': ?children,
          };
      final JotlDocument document = JotlDocument.parse(jsonEncode(<String, Object?>{
        'jotl': '0.5',
        'children': <Object?>[
          node('flex', 'line', attrs: <String, Object?>{'dir': 'row', 'justify': 'between', 'align': 'center'}, children: <Object?>[
            node('text', 'name', content: <Object?>['Canvas tote × 1']),
            node('flex', 'end', attrs: <String, Object?>{'dir': 'row', 'align': 'center', 'gap': 'sm'}, children: <Object?>[
              node('text', 'price', content: <Object?>[r'$48']),
              node('button', 'remove', content: <Object?>['Remove']),
            ]),
          ]),
        ],
      }));
      await setWidth(tester, 1280);
      await tester.pumpWidget(app(JotlView(document: document)));
      await tester.pump();
      expect(tester.takeException(), isNull);
      expect(rectOf(tester, 'name').left, rectOf(tester, 'line').left);
      expect(rectOf(tester, 'remove').right, moreOrLessEquals(rectOf(tester, 'line').right));
      expect(rectOf(tester, 'end').width, lessThan(rectOf(tester, 'line').width / 4));
    });
  });

  group('stack (006)', () {
    for (final double width in testWidths) {
      testWidgets('size, pin and align at ${width.toInt()}px', (WidgetTester tester) async {
        await pumpCase(tester, '006-stack-layout', width);
        final Rect stack = rectOf(tester, 'stack');
        final Rect img = rectOf(tester, 'img');

        // The unpinned image sets the size: full width, ratio=2.
        expect(stack.width, width - 32);
        expect(img.width, stack.width);
        expect(img.height, moreOrLessEquals(stack.width / 2));
        expect(stack.height, moreOrLessEquals(img.height));

        // pin=fill covers the stack; corner pins sit in their corners.
        expect(rectOf(tester, 'scrim'), rectMoreOrLessEquals(stack));
        final Rect tr = rectOf(tester, 'tr');
        expect(tr.top, moreOrLessEquals(stack.top));
        expect(tr.right, moreOrLessEquals(stack.right));
        final Rect bl = rectOf(tester, 'bl');
        expect(bl.left, moreOrLessEquals(stack.left));
        expect(bl.bottom, moreOrLessEquals(stack.bottom));

        // align=center places unpinned children in the middle.
        final Rect centered = rectOf(tester, 'centered');
        final Rect mid = rectOf(tester, 'mid');
        expect(mid.center.dx, moreOrLessEquals(centered.center.dx, epsilon: 1));
        expect(mid.center.dy, moreOrLessEquals(centered.center.dy, epsilon: 1));
      });
    }
  });

  group('carousel (007)', () {
    for (final double width in testWidths) {
      testWidgets('item width, gap and equal heights at ${width.toInt()}px', (WidgetTester tester) async {
        await pumpCase(tester, '007-carousel-layout', width);
        final Rect snap = rectOf(tester, 'snap');
        final Rect s1 = rectOf(tester, 's1');
        final Rect s2 = rectOf(tester, 's2');
        expect(s1.left, snap.left);
        expect(s1.width, 200); // item-width=200px
        expect(s2.left, s1.right + 16); // gap=md
        expect(s2.top, s1.top);
        expect(s2.height, s1.height);

        // Free scroll: items size to content, capped at 85% of the carousel, with equal heights.
        final Rect free = rectOf(tester, 'free');
        final Rect f1 = rectOf(tester, 'f1');
        final Rect f2 = rectOf(tester, 'f2');
        expect(f1.width, lessThan(f2.width));
        expect(f2.width, lessThanOrEqualTo(free.width * 0.85 + 0.5));
        expect(f1.height, f2.height);

        // A slideshow shows one item at the full width, as tall as the tallest item.
        final Rect show = rectOf(tester, 'show');
        final Rect slide1 = rectOf(tester, 'slide1');
        expect(slide1.width, show.width);
        expect(rectOf(tester, 'slide2').height, slide1.height);
        expect(byId('slide1').hitTestable(), findsOneWidget);
        expect(byId('slide2').hitTestable(), findsNothing);
        await tester.tap(find.byTooltip('Next'));
        await tester.pumpAndSettle();
        expect(byId('slide1').hitTestable(), findsNothing);
        expect(byId('slide2').hitTestable(), findsOneWidget);
      });
    }

    testWidgets('snap settles on an item start', (WidgetTester tester) async {
      await pumpCase(tester, '007-carousel-layout', 390);
      final Rect snap = rectOf(tester, 'snap');
      await tester.timedDrag(byId('s1'), const Offset(-150, 0), const Duration(milliseconds: 600));
      await tester.pumpAndSettle();
      final List<double> lefts = <double>[for (int i = 1; i <= 7; i += 1) rectOf(tester, 's$i').left];
      expect(lefts.first, lessThan(snap.left));
      expect(lefts.any((double l) => (l - snap.left).abs() < 0.5), isTrue, reason: 'lefts: $lefts, carousel: ${snap.left}');
    });
  });

  group('events (008)', () {
    testWidgets('press, links, form submit, semantics and icon resolver', (WidgetTester tester) async {
      final List<JotlEvent> events = <JotlEvent>[];
      final List<String> links = <String>[];
      final SemanticsHandle semantics = tester.ensureSemantics();
      await setWidth(tester, 820, height: 1600);
      await tester.pumpWidget(app(JotlView(
        document: load('008-events'),
        onEvent: events.add,
        onLink: (String url, JotlNode node) => links.add(url),
        iconResolver: (String name) => name == 'sparkle' ? Icons.auto_awesome : null,
      )));

      await tester.tap(byId('add'));
      expect(events.single.event, 'press');
      expect(events.single.action.name, 'addToCart');
      expect(events.single.action.args, <Object?>[42, 'tote']);
      // aria.label names the button itself, replacing its text (no wrapper node).
      expect(
        tester.getSemantics(find.descendant(of: byId('add'), matching: find.byType(FilledButton))),
        isSemantics(label: 'Add tote', isButton: true, hasTapAction: true, isEnabled: true, hasEnabledState: true),
      );

      await tester.tapOnText(find.textRange.ofSubstring('docs'));
      expect(links, <String>['https://example.com/docs']);

      await tester.tap(byId('blocklink'));
      expect(links.last, '/products/tote');

      await tester.tap(byId('pressable'));
      expect(events.last.action.name, 'openCard');

      expect(find.byIcon(Icons.auto_awesome), findsOneWidget);

      await tester.enterText(find.descendant(of: byId('email'), matching: find.byType(TextField)), 'ada@example.com');
      await tester.tap(byId('terms'));
      await tester.pump();
      await tester.tap(byId('submit'));
      expect(events.last.event, 'submit');
      expect(events.last.action.name, 'subscribe');
      expect(events.last.value, <String, Object?>{'email': 'ada@example.com', 'terms': true});

      semantics.dispose();
    });
  });
}
