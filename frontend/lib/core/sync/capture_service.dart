import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:path/path.dart' as p;

import '../../features/recordings/recording.dart';
import '../../features/recordings/recording_repository.dart';
import '../constants.dart';
import '../crypto/file_cipher.dart';
import '../platform/native_platform.dart';
import '../storage/local_files.dart';
import '../util/ids.dart';

/// Watcher -> Encrypt -> Local cache.
///
/// Every recording the platform finds is encrypted into the cache immediately and the
/// plaintext source is deleted, so no unencrypted audio stays on the device.
class CaptureService {
  CaptureService({
    required this.platform,
    required this.repo,
    required this.cipher,
    required this.cacheDir,
    this.onCaptured,
  });

  final NativePlatform platform;
  final RecordingRepository repo;
  final FileCipher cipher;
  final String cacheDir;
  final void Function()? onCaptured;
  StreamSubscription<CapturedRecording>? _sub;

  /// Recordings being encrypted right now (the UI shows "Saving recording…").
  int get saving => _saving;
  int _saving = 0;
  final StreamController<int> _savingChanges = StreamController<int>.broadcast();
  Stream<int> get savingChanges => _savingChanges.stream;

  void _setSaving(int v) {
    _saving = v;
    _savingChanges.add(v);
  }

  void start() {
    _sub ??= platform.recordings.listen(
      (c) => unawaited(
        import(c).then(
          (_) => debugPrint('CallSync: recording saved'),
          // Diagnostics only: the error type/message (mime or size), never paths or numbers.
          onError: (Object e) => debugPrint(
            'CallSync: recording not saved: ${e is ArgumentError ? e.message : e.runtimeType}',
          ),
        ),
      ),
    );
  }

  Future<void> stop() async {
    await _sub?.cancel();
    _sub = null;
  }

  Future<LocalRecording> import(CapturedRecording c) async {
    _setSaving(_saving + 1);
    try {
      return await _import(c);
    } catch (_) {
      // Never leave an unencrypted copy behind when the import fails.
      if (c.deleteSourceAfterImport) {
        try {
          await localFiles.delete(c.path);
        } catch (_) {}
      }
      rethrow;
    } finally {
      _setSaving(_saving - 1);
    }
  }

  Future<LocalRecording> _import(CapturedRecording c) async {
    if (!kAllowedMimeTypes.contains(c.mimeType)) {
      throw ArgumentError('unsupported audio type ${c.mimeType}');
    }
    final length = await localFiles.length(c.path);
    if (length == 0 || length > kMaxFileSize) {
      throw ArgumentError('recording size $length is out of range');
    }
    await localFiles.createDir(cacheDir);
    final id = uuidV4();
    final dst = p.join(cacheDir, '$id.enc');
    final enc = await cipher.encryptFile(src: c.path, dst: dst, recordingId: id);
    final rec = LocalRecording(
      id: id,
      phoneNumber: c.phoneNumber,
      contactName: c.contactName,
      direction: c.direction,
      startTime: c.startTime,
      durationSec: c.durationSec,
      mimeType: c.mimeType,
      size: enc.size,
      sha256: enc.sha256,
      encPath: dst,
      status: SyncStatus.queued,
      totalChunks: (enc.size + kChunkSize - 1) ~/ kChunkSize,
      createdAt: DateTime.now(),
    );
    // Plaintext goes first: once a recording is listed, no unencrypted copy exists.
    if (c.deleteSourceAfterImport) await localFiles.delete(c.path);
    repo.insert(rec);
    onCaptured?.call();
    return rec;
  }
}
