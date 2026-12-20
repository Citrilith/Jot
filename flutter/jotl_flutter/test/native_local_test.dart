// Optional integration tests. Enable after compiling the JotKit examples.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:jotl_flutter/local.dart';
import 'package:jotl_flutter/native.dart';
import 'package:material_ui/material_ui.dart';

import 'helpers.dart';

JotNative open(String name) {
  final lib = Platform.isWindows ? 'jot_$name.dll' : 'libjot_$name.${Platform.isMacOS ? 'dylib' : 'so'}';
  return JotNative.open(File('../../jotkit/build/$name/$lib').absolute.path);
}

void main() {
  const enabled = bool.fromEnvironment('JOTKIT_INTEGRATION');
  group('compiled local models', () {
    for (final width in testWidths) {
      testWidgets('select, save, reopen and undo using Rust at $width', (tester) async {
        await setWidth(tester, width);
        final source = open('pairs');
        final target = open('pairs');
        final original = JotKitController(source.send, onClose: source.close);
        final fresh = JotKitController(target.send, onClose: target.close);
        addTearDown(original.dispose);
        addTearDown(fresh.dispose);
        await tester.pumpWidget(app(JotKitView(controller: original)));
        final count = find.textContaining(RegExp(r'Pairs left\s*6'), findRichText: true);
        expect(count, findsOneWidget);
        await tester.tap(find.text('6', findRichText: true));
        await tester.pump();
        await tester.tap(find.text('4', findRichText: true));
        await tester.pump();
        expect(count, findsNothing);
        expect(find.textContaining(RegExp(r'Pairs left\s*5'), findRichText: true), findsOneWidget);
        expect(fresh.restore(original.save()), true);
        await tester.pumpWidget(app(JotKitView(controller: fresh)));
        expect(count, findsNothing);
        await tester.tap(find.text('Undo', findRichText: true));
        await tester.pump();
        expect(count, findsOneWidget);
        expect(find.text('4', findRichText: true), findsOneWidget);
        expect(tester.takeException(), isNull);
      });
    }

    testWidgets('form focus, retained steps, custom validation and recovery work through FFI', (tester) async {
      await setWidth(tester, 390, height: 1100);
      final native = open('registration');
      final controller = JotKitController(native.send, onClose: native.close);
      addTearDown(controller.dispose);
      await tester.pumpWidget(app(JotKitView(controller: controller)));
      final first = find.byType(TextField).first;
      Future<void> tap(String name) async {
        await tester.tap(find.text(name, findRichText: true).first);
        await tester.pumpAndSettle();
      }

      Future<void> enter(String value) async {
        await tester.enterText(first, value);
        await tester.pumpAndSettle();
      }

      await tap('Continue');
      expect(find.text('This field is required.'), findsOneWidget);
      expect(tester.widget<EditableText>(find.byType(EditableText).first).focusNode.hasFocus, true);
      await enter('Ada@EXAMPLE.com');
      expect(find.text('This field is required.'), findsNothing);
      await tester.testTextInput.receiveAction(TextInputAction.done);
      await tester.pumpAndSettle();
      expect(find.text('Step 2 of 2', findRichText: true), findsOneWidget);
      await enter('A B');
      expect(find.text('Use a name without spaces.'), findsNothing);
      FocusManager.instance.primaryFocus?.unfocus();
      await tester.pumpAndSettle();
      expect(find.text('Use a name without spaces.'), findsOneWidget);
      await tap('Back');
      await tap('Continue');
      expect(tester.widget<TextField>(first).controller!.text, 'A B');
      await tap('Join');
      expect(find.text('Use a name without spaces.'), findsOneWidget);
      await enter('reserved');
      expect(find.text('Use a name without spaces.'), findsNothing);
      await tap('Join');
      expect(find.text('That name is taken.'), findsOneWidget);
      await tap('Back');
      expect(tester.widget<TextField>(first).controller!.text, 'Ada@EXAMPLE.com');
      await tap('Continue');
      expect(tester.widget<TextField>(first).controller!.text, 'reserved');
      await enter('Ada');
      await tester.tap(find.byType(CheckboxListTile));
      await tester.pumpAndSettle();
      await tap('Join');
      expect(find.text('Welcome, Ada', findRichText: true), findsOneWidget);
      expect(find.text('Updates enabled', findRichText: true), findsOneWidget);
      expect(controller.error, isNull);
      expect(tester.takeException(), isNull);
    });

    testWidgets('compiled guest rows preserve identity and distinguish absence from an empty list', (
      tester,
    ) async {
      await setWidth(tester, 390);
      final native = open('guests');
      final controller = JotKitController(native.send, onClose: native.close);
      addTearDown(controller.dispose);
      await tester.pumpWidget(app(JotKitView(controller: controller)));
      Future<void> tap(String name) async {
        await tester.tap(find.text(name, findRichText: true));
        await tester.pumpAndSettle();
      }

      final fields = find.byType(TextField);
      final editor = tester.widget<TextField>(fields.first).controller!;
      await tester.enterText(fields.first, 'Cleo');
      await tester.pumpAndSettle();
      await tap('Reverse');
      expect(tester.widget<TextField>(fields.last).controller, same(editor));
      await tap('Save list');
      expect(find.text('Ben, Cleo', findRichText: true), findsOneWidget);
      await tap('Clear');
      await tap('Save list');
      expect(find.text('Empty guest list', findRichText: true), findsOneWidget);
      await tap('Hide');
      await tap('Save list');
      expect(find.text('Guest list absent', findRichText: true), findsOneWidget);
      expect(tester.takeException(), isNull);
    });

    testWidgets('radio and number edits are typed and submit validation focuses the invalid editor', (
      tester,
    ) async {
      await setWidth(tester, 390, height: 1400);
      final native = open('preferences');
      final controller = JotKitController(native.send, onClose: native.close);
      addTearDown(controller.dispose);
      await tester.pumpWidget(app(JotKitView(controller: controller)));
      final code = find.byType(TextField).first;
      final seats = find.byType(TextField).last;
      await tester.enterText(code, 'a');
      await tester.pumpAndSettle();
      expect(find.text('Use the requested format.'), findsOneWidget);
      await tester.enterText(code, 'AB');
      await tester.pumpAndSettle();
      await tester.tap(find.text('Ben'));
      await tester.pumpAndSettle();
      await tester.enterText(seats, '9');
      await tester.pumpAndSettle();
      expect(find.text('Enter at most 6.'), findsNothing);
      final save = find.text('Save', findRichText: true);
      await tester.tap(save);
      await tester.pumpAndSettle();
      expect(find.text('Enter at most 6.'), findsOneWidget);
      expect(tester.widget<EditableText>(find.byType(EditableText).last).focusNode.hasFocus, true);
      await tester.enterText(seats, '4');
      await tester.pumpAndSettle();
      await tester.tap(save);
      await tester.pumpAndSettle();
      expect(find.text('AB / Medium / 10 / 4', findRichText: true), findsOneWidget);
      await tester.tap(find.text('Reset', findRichText: true));
      await tester.pumpAndSettle();
      expect(tester.widget<TextField>(code).controller!.text, '');
      expect(tester.widget<TextField>(seats).controller!.text, '2');
      expect(tester.takeException(), isNull);
    });

    testWidgets('nested components capture the right immutable row and update the shared total', (
      tester,
    ) async {
      await setWidth(tester, 390);
      final native = open('basket');
      final controller = JotKitController(native.send, onClose: native.close);
      addTearDown(controller.dispose);
      await tester.pumpWidget(app(JotKitView(controller: controller)));
      expect(find.text(r'Total $8.60', findRichText: true), findsOneWidget);
      await tester.tap(find.text('+', findRichText: true).at(1));
      await tester.pumpAndSettle();
      expect(find.text(r'Total $9.65', findRichText: true), findsOneWidget);
      await tester.tap(find.text('−', findRichText: true).at(1));
      await tester.pumpAndSettle();
      expect(find.text(r'Total $8.60', findRichText: true), findsOneWidget);
      expect(tester.takeException(), isNull);
    });

    testWidgets('a failed store action preserves the editor and success updates the other views', (
      tester,
    ) async {
      await setWidth(tester, 390);
      final native = open('studio');
      final controller = JotKitController(native.send, onClose: native.close);
      addTearDown(controller.dispose);
      await tester.pumpWidget(app(JotKitView(controller: controller)));
      await tester.tap(find.text('Edit', findRichText: true));
      await tester.pumpAndSettle();
      final input = find.byType(TextField);
      final save = find.text('Save name', findRichText: true);
      expect(tester.widget<TextField>(input).controller!.text, 'Northstar');
      await tester.enterText(input, 'X');
      await tester.pump();
      await tester.tap(save);
      await tester.pumpAndSettle();
      expect(find.text('Enter at least two characters.'), findsOneWidget);
      expect(find.text('Northstar', findRichText: true), findsOneWidget);
      expect(tester.widget<TextField>(input).controller!.text, 'X');
      await tester.enterText(input, ' Ocean ');
      await tester.pump();
      await tester.tap(save);
      await tester.pumpAndSettle();
      expect(find.text('Welcome to Ocean', findRichText: true), findsOneWidget);
      expect(find.text('Ocean', findRichText: true), findsOneWidget);
      await tester.tap(find.text('Settings', findRichText: true));
      await tester.pumpAndSettle();
      expect(find.text('Banner · OCEAN', findRichText: true), findsOneWidget);
      expect(find.text('Saved changes · 1', findRichText: true), findsOneWidget);
      expect(tester.takeException(), isNull);
    });

    testWidgets('invalid names retain the draft and valid edits change the heading', (tester) async {
      final native = open('profile');
      final controller = JotKitController(native.send, onClose: native.close);
      addTearDown(controller.dispose);
      await tester.pumpWidget(app(JotKitView(controller: controller)));
      final field = find.byType(TextField);
      final save = find.text('Save', findRichText: true);
      await tester.enterText(field, 'A');
      await tester.pump();
      await tester.tap(save);
      await tester.pump();
      expect(find.text('Enter at least two characters.'), findsOneWidget);
      expect(find.text('Hello, Jacob', findRichText: true), findsOneWidget);
      expect(tester.widget<TextField>(field).controller!.text, 'A');
      await tester.enterText(field, 'Ava');
      await tester.pump();
      await tester.tap(save);
      await tester.pump();
      expect(find.text('Hello, Ava', findRichText: true), findsOneWidget);
      expect(controller.error, isNull);
    });
  }, skip: !enabled);
}
