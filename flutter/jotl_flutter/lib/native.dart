/// Optional native JotKit transport. Import only from native entry points.
library;

import 'dart:convert';
import 'dart:ffi';

typedef _Handle = Uint32;
typedef _Bytes = Pointer<Uint8>;

class _Bindings {
  _Bindings(this.library);

  final DynamicLibrary library;
  late final abi = library.lookupFunction<Uint32 Function(), int Function()>('jot_abi');
  late final open = library.lookupFunction<_Handle Function(), int Function()>('jot_open');
  late final close = library.lookupFunction<Void Function(_Handle), void Function(int)>('jot_close');
  late final prepare = library.lookupFunction<_Bytes Function(_Handle, Uint32), _Bytes Function(int, int)>(
    'jot_prepare',
  );
  late final send = library.lookupFunction<_Bytes Function(_Handle), _Bytes Function(int)>('jot_send');
  late final size = library.lookupFunction<Uint32 Function(_Handle), int Function(int)>('jot_size');
}

typedef _Token = (_Bindings, int);

/// One local model. Every instance owns its own revision, draft and history.
///
/// Keep this instance for the lifetime of the screen and call [close] on disposal.
/// The native code owns the byte buffers. No native allocator package is needed.
final class JotNative implements Finalizable {
  /// Load a trusted library built by `jotl build --target library`.
  factory JotNative.open(String path) => JotNative.fromLibrary(DynamicLibrary.open(path));

  /// Use a model linked into the application and exported by its executable.
  factory JotNative.linked() => JotNative.fromLibrary(DynamicLibrary.process());

  factory JotNative.fromLibrary(DynamicLibrary library) {
    final bindings = _Bindings(library);
    if (bindings.abi() != 1) throw StateError('Incompatible JotKit ABI.');
    final handle = bindings.open();
    if (handle == 0) throw StateError('JotKit could not open the screen.');
    return JotNative._(bindings, handle);
  }

  JotNative._(this._bindings, this._handle) {
    _finalizer.attach(this, (_bindings, _handle), detach: this);
  }

  static final _finalizer = Finalizer<_Token>((_Token token) => token.$1.close(token.$2));
  final _Bindings _bindings;
  int _handle;

  bool get isClosed => _handle == 0;

  /// A protocol error from a running model is returned as a structured response.
  /// Transport errors throw [StateError]. Use the revision on the rendered frame.
  Map<String, Object?> send(Map<String, Object?> request) {
    if (isClosed) throw StateError('This JotKit screen is closed.');
    final input = utf8.encode(jsonEncode(request));
    if (input.length > 8 * 1024 * 1024) throw ArgumentError('JotKit requests are limited to 8 MiB.');
    final buffer = _bindings.prepare(_handle, input.length);
    if (buffer == nullptr) throw StateError('JotKit could not prepare the request.');
    buffer.asTypedList(input.length).setAll(0, input);
    final output = _bindings.send(_handle);
    final size = _bindings.size(_handle);
    if (output == nullptr || size == 0) throw StateError('JotKit returned no response.');
    final result = jsonDecode(utf8.decode(output.asTypedList(size)));
    if (result is! Map<String, Object?>) throw const FormatException('Invalid JotKit response.');
    return result;
  }

  void close() {
    if (isClosed) return;
    _finalizer.detach(this);
    _bindings.close(_handle);
    _handle = 0;
  }
}
