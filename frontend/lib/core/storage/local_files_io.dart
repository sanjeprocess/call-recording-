import 'dart:io';
import 'dart:typed_data';

import 'local_files.dart';

/// Phone / Windows: real files.
final LocalFiles localFiles = _IoFiles();

class _IoFiles implements LocalFiles {
  Future<T> _wrap<T>(Future<T> Function() fn) async {
    try {
      return await fn();
    } on FileSystemException catch (e) {
      throw LocalFileException(e.message);
    }
  }

  @override
  Future<void> createDir(String path) => _wrap(() => Directory(path).create(recursive: true));

  @override
  Future<void> deleteDir(String path) => _wrap(() async {
    final d = Directory(path);
    if (await d.exists()) await d.delete(recursive: true);
  });

  @override
  Future<bool> exists(String path) => File(path).exists();

  @override
  Future<int> length(String path) => _wrap(() => File(path).length());

  @override
  Future<Uint8List> readAll(String path) => _wrap(() => File(path).readAsBytes());

  @override
  Future<void> writeBytes(String path, Uint8List bytes) =>
      _wrap(() => File(path).writeAsBytes(bytes, flush: true));

  @override
  Future<void> copy(String from, String to) => _wrap(() => File(from).copy(to));

  @override
  Future<void> delete(String path) => _wrap(() async {
    final f = File(path);
    if (await f.exists()) await f.delete();
  });
}
