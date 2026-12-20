// Run with the standalone Dart SDK after building the pairs and profile examples.
import 'dart:convert';
import 'dart:io';

import '../../flutter/jotl_flutter/lib/native.dart';

typedef Json = Map<String, Object?>;

void check(bool result, String name) {
  if (!result) throw StateError(name);
}

String library(String name) {
  final file = Platform.isWindows ? 'jot_$name.dll' : 'libjot_$name.${Platform.isMacOS ? 'dylib' : 'so'}';
  return File.fromUri(Platform.script.resolve('../build/$name/$file')).path;
}

Json press(JotNative model, int revision, int event) =>
    model.send({'op': 'press', 'revision': revision, 'event': event});

String text(Json out, int row) {
  final view = out['view'] as Json;
  final node = (view['children'] as List)[row] as Json;
  return (node['content'] as List).join('');
}

void main() {
  final board = JotNative.open(library('pairs'));
  final second = JotNative.open(library('pairs'));
  final editor = JotNative.open(library('profile'));
  try {
    check(press(board, 0, 0)['revision'] == 1, 'first move');
    check(text(press(board, 1, 6), 1).endsWith('5'), 'match');
    check(text(second.send({'op': 'view'}), 1).endsWith('6'), 'independent handles');
    final saved = jsonDecode(jsonEncode(board.send({'op': 'save'})['saved']));
    board.close();
    board.close();
    var rejected = false;
    try {
      board.send({'op': 'view'});
    } on StateError {
      rejected = true;
    }
    check(rejected, 'closed screen');
    check(text(second.send({'op': 'restore', 'saved': saved}), 1).endsWith('5'), 'restore');
    check(press(second, 0, 12)['ok'] == false, 'stale action');
    check(text(press(second, 1, 12), 1).endsWith('6'), 'undo');
    final value = 'A🌊 "Hi"';
    check(editor.send({'op': 'edit', 'revision': 0, 'field': 0, 'value': value})['ok'] == true, 'edit');
    check(text(press(editor, 1, 0), 0) == 'Hello, $value', 'UTF-8');
    stdout.writeln('PASS Dart FFI, independent sessions, stale handles, restore, undo and UTF-8 edits');
  } finally {
    board.close();
    second.close();
    editor.close();
  }
}
