/// Local file access used by shared code, so it never imports dart:io directly.
///
///  - phone / Windows: real files (local_files_io.dart)
///  - browser:         an in-memory store (local_files_memory.dart); the web test mode
///                     keeps recordings only until they are uploaded or the page reloads
library;

import 'dart:typed_data';

export 'local_files_memory.dart' if (dart.library.io) 'local_files_io.dart' show localFiles;

/// A local file could not be read or written.
class LocalFileException implements Exception {
  const LocalFileException(this.message);
  final String message;
  @override
  String toString() => 'LocalFileException: $message';
}

abstract interface class LocalFiles {
  Future<void> createDir(String path);
  Future<void> deleteDir(String path);
  Future<bool> exists(String path);
  Future<int> length(String path);
  Future<Uint8List> readAll(String path);
  Future<void> writeBytes(String path, Uint8List bytes);
  Future<void> copy(String from, String to);
  Future<void> delete(String path);
}
