import 'dart:async';
import 'dart:io';
import 'dart:isolate';
import 'dart:typed_data';

import '../storage/local_files.dart';
import 'cipher_platform.dart';

/// Phone / Windows: run in a background isolate so the UI never freezes.
Future<T> runOffMain<T>(FutureOr<T> Function() work) => Isolate.run(work);

Future<RandomReader> openReader(String path) async {
  try {
    return _FileReader(await File(path).open());
  } on FileSystemException catch (e) {
    throw LocalFileException(e.message);
  }
}

Future<AtomicWriter> openWriter(String path) async {
  final tmp = File('$path.tmp');
  try {
    return _FileWriter(tmp, path, await tmp.open(mode: FileMode.write));
  } on FileSystemException catch (e) {
    throw LocalFileException(e.message);
  }
}

class _FileReader implements RandomReader {
  _FileReader(this._f);
  final RandomAccessFile _f;

  @override
  Future<int> length() => _f.length();

  @override
  Future<Uint8List> read(int position, int count) async {
    await _f.setPosition(position);
    return _f.read(count);
  }

  @override
  Future<void> close() => _f.close();
}

class _FileWriter implements AtomicWriter {
  _FileWriter(this._tmp, this._dst, this._out);
  final File _tmp;
  final String _dst;
  final RandomAccessFile _out;

  @override
  Future<void> add(List<int> bytes) => _out.writeFrom(bytes);

  @override
  Future<void> commit() async {
    await _out.flush();
    await _out.close();
    await _tmp.rename(_dst);
  }

  @override
  Future<void> abort() async {
    await _out.close().catchError((_) => _out);
    if (await _tmp.exists()) await _tmp.delete();
  }
}
