import 'dart:typed_data';

import 'local_files.dart';

/// Browser: files kept in memory (lost on page reload). Paths are just keys.
final MemoryFiles localFiles = MemoryFiles();

class MemoryFiles implements LocalFiles {
  final Map<String, Uint8List> files = {};

  String _norm(String p) => p.replaceAll('\\', '/');

  @override
  Future<void> createDir(String path) async {}

  @override
  Future<void> deleteDir(String path) async {
    final prefix = '${_norm(path)}/';
    files.removeWhere((k, _) => k.startsWith(prefix));
  }

  @override
  Future<bool> exists(String path) async => files.containsKey(_norm(path));

  Uint8List _get(String path) =>
      files[_norm(path)] ?? (throw LocalFileException('file not found: $path'));

  @override
  Future<int> length(String path) async => _get(path).length;

  @override
  Future<Uint8List> readAll(String path) async => _get(path);

  @override
  Future<void> writeBytes(String path, Uint8List bytes) async =>
      files[_norm(path)] = Uint8List.fromList(bytes);

  @override
  Future<void> copy(String from, String to) async => files[_norm(to)] = _get(from);

  @override
  Future<void> delete(String path) async => files.remove(_norm(path));
}
