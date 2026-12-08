/// What FileCipher needs from the platform: random-access reads, atomic writes, and a
/// way to run heavy work off the UI thread.
///  - phone / Windows: files + a background isolate (cipher_platform_io.dart)
///  - browser: in-memory files; WebCrypto is already async (cipher_platform_memory.dart)
library;

import 'dart:async';
import 'dart:typed_data';

export 'cipher_platform_memory.dart'
    if (dart.library.io) 'cipher_platform_io.dart'
    show openReader, openWriter, runOffMain;

abstract interface class RandomReader {
  Future<int> length();
  Future<Uint8List> read(int position, int count);
  Future<void> close();
}

/// Writes to a temporary place; [commit] makes the file appear atomically.
abstract interface class AtomicWriter {
  Future<void> add(List<int> bytes);
  Future<void> commit();
  Future<void> abort();
}
