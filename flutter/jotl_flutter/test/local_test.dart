import 'package:flutter_test/flutter_test.dart';
import 'package:jotl_flutter/jotl_flutter.dart';
import 'package:jotl_flutter/local.dart';
import 'package:material_ui/material_ui.dart';

import 'helpers.dart';

JotMessage frame(List<JotMessage> nodes, [int revision = 0]) => {
  'ok': true,
  'revision': revision,
  'view': {'jotl': '0.6', 'children': nodes},
};

void main() {
  test('remote reader still enforces 0.5, while local models require 0.6', () {
    expect(() => JotlDocument.fromJson({'jotl': '0.6', 'children': []}), throwsA(isA<JotlFormatException>()));
    var closed = false;
    expect(
      () => JotKitController(
        (_) => {
          'ok': true,
          'view': {'jotl': '0.5'},
          'revision': 0,
        },
        onClose: () => closed = true,
      ),
      throwsA(isA<JotlFormatException>()),
    );
    expect(closed, true);
  });

  testWidgets('a named local progress view exposes its completed fraction', (tester) async {
    final model = JotKitController((message) => frame([
      {
        'tag': 'progress',
        'attrs': {'value': 2.5, 'max': 10},
        'aria': {'label': 'Launch tasks'},
      },
    ]));
    addTearDown(model.dispose);
    await tester.pumpWidget(app(JotKitView(controller: model)));
    expect(tester.widget<LinearProgressIndicator>(find.byType(LinearProgressIndicator)).value, .25);
    expect(find.bySemanticsLabel(RegExp('Launch tasks')), findsOneWidget);
  });

  testWidgets('a disabled nested button consumes taps without activating its parent', (tester) async {
    final sent = <JotMessage>[];
    final model = JotKitController((message) {
      sent.add(message);
      return frame([
        {
          'tag': 'section',
          'on': {
            'press': {'action': 'other', 'event': 0},
          },
          'children': [
            {
              'tag': 'text',
              'content': ['Parent'],
            },
            {
              'tag': 'button',
              'attrs': {'disabled': true},
              'on': {
                'press': {'action': 'disabled', 'event': 1},
              },
              'content': ['Disabled'],
            },
          ],
        },
      ], 7);
    });
    addTearDown(model.dispose);
    await tester.pumpWidget(app(JotKitView(controller: model)));
    await tester.tap(find.text('Disabled', findRichText: true), warnIfMissed: false);
    await tester.pump();
    expect(sent, [
      {'op': 'view'},
    ]);
    await tester.tap(find.text('Parent', findRichText: true));
    await tester.pump();
    expect(sent.last, {'op': 'press', 'event': 0, 'revision': 7});
  });

  testWidgets('edits retain selection on echo and a reset updates the same field', (tester) async {
    final sent = <JotMessage>[];
    final model = JotKitController((message) {
      sent.add(message);
      return frame([
        {
          'tag': 'field',
          'field': 4,
          'attrs': {'value': message['value'] ?? 'Start', 'label': 'Name'},
        },
      ], sent.length);
    });
    addTearDown(model.dispose);
    await tester.pumpWidget(app(JotKitView(controller: model)));
    final field = find.byType(TextField);
    final editor = tester.widget<TextField>(field).controller!;
    await tester.enterText(field, 'Jane');
    await tester.pump();
    expect(sent.last, {'op': 'edit', 'revision': 1, 'field': 4, 'value': 'Jane'});
    expect(editor.selection.extentOffset, 4);
    model.reset();
    await tester.pump();
    expect(tester.widget<TextField>(field).controller, same(editor));
    expect(editor.text, 'Start');
  });

  testWidgets('typed options send a value separately from the visible label', (tester) async {
    final sent = <JotMessage>[];
    final model = JotKitController((message) {
      sent.add(message);
      return frame([
        {
          'tag': 'field',
          'field': 0,
          'attrs': {
            'type': 'radio',
            'label': 'Seat',
            'value': message['value'] ?? '1',
            'options': [
              {'label': 'Row', 'value': 1},
              {'label': 'Balcony', 'value': '1'},
            ],
          },
        },
      ]);
    });
    addTearDown(model.dispose);
    await tester.pumpWidget(app(JotKitView(controller: model)));
    await tester.tap(find.text('Row'));
    await tester.pump();
    expect(sent.last['value'], 1);
    await tester.tap(find.text('Balcony'));
    await tester.pump();
    expect(sent.last['value'], '1');
  });

  testWidgets('reordering keyed rows moves the existing editor and focus with its model', (tester) async {
    final model = JotKitController((message) {
      final ids = message['op'] == 'view' ? [0, 1] : [1, 0];
      return frame([
        for (final id in ids)
          {
            'tag': 'field',
            'field': id,
            'attrs': {'key': id, 'value': 'Row $id', 'label': 'Row'},
          },
      ]);
    });
    addTearDown(model.dispose);
    await tester.pumpWidget(app(JotKitView(controller: model)));
    final fields = find.byType(TextField);
    final editor = tester.widget<TextField>(fields.first).controller!;
    await tester.tap(fields.first);
    await tester.pump();
    model.reset();
    await tester.pump();
    expect(tester.widget<TextField>(fields.last).controller, same(editor));
    expect(tester.widget<EditableText>(find.byType(EditableText).last).focusNode.hasFocus, isTrue);
  });

  testWidgets('action errors preserve the document and a subsequent success clears them', (tester) async {
    final effects = <JotMessage>[];
    var attempts = 0;
    final model = JotKitController((message) {
      if (message['op'] == 'press' && ++attempts == 1) {
        return {
          'ok': false,
          'error': {'code': 'action-failed', 'detail': 'Try again'},
        };
      }
      return {
        ...frame([
          {
            'tag': 'button',
            'content': ['Go'],
            'on': {
              'press': {'action': 'nav.back', 'event': 0},
            },
          },
        ]),
        if (message['op'] == 'press') 'effect': {'action': 'nav.back', 'args': []},
      };
    }, onEffect: effects.add);
    addTearDown(model.dispose);
    await tester.pumpWidget(app(JotKitView(controller: model)));
    final before = model.document;
    await tester.tap(find.text('Go', findRichText: true));
    await tester.pump();
    expect(find.text('Try again'), findsOneWidget);
    expect(model.document, same(before));
    await tester.tap(find.text('Go', findRichText: true));
    await tester.pump();
    expect(find.text('Try again'), findsNothing);
    expect(effects.single['action'], 'nav.back');
  });
}
