import 'dart:async';
import 'dart:typed_data';

import '../storage/local_files_memory.dart';
import 'cipher_platform.dart';

/// Browser: no isolates; package:cryptography uses the browser's async WebCrypto.
Future<T> runOffMain<T>(FutureOr<T> Function() work) async => work();

Future<RandomReader> openReader(String path) async => _MemReader(await localFiles.readAll(path));

Future<AtomicWriter> openWriter(String path) async => _MemWriter(path);

class _MemReader implements RandomReader {
  _MemReader(this._data);
  final Uint8List _data;

  @override
  Future<int> length() async => _data.length;

  @override
  Future<Uint8List> read(int position, int count) async {
    final end = (position + count).clamp(0, _data.length);
    return Uint8List.sublistView(_data, position.clamp(0, _data.length), end);
  }

  @override
  Future<void> close() async {}
}

class _MemWriter implements AtomicWriter {
  _MemWriter(this._path);
  final String _path;
  final BytesBuilder _buf = BytesBuilder(copy: true);

  @override
  Future<void> add(List<int> bytes) async => _buf.add(bytes);

  @override
  Future<void> commit() => localFiles.writeBytes(_path, _buf.takeBytes());

  @override
  Future<void> abort() async => _buf.clear();
}
