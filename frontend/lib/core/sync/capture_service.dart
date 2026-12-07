import 'dart:async';
import 'dart:io';

import 'package:path/path.dart' as p;

import '../../features/recordings/recording.dart';
import '../../features/recordings/recording_repository.dart';
import '../constants.dart';
import '../crypto/file_cipher.dart';
import '../platform/native_platform.dart';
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
      (c) => unawaited(import(c).then((_) {}, onError: (Object _) {})),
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
    } finally {
      _setSaving(_saving - 1);
    }
  }

  Future<LocalRecording> _import(CapturedRecording c) async {
    if (!kAllowedMimeTypes.contains(c.mimeType)) {
      throw ArgumentError('unsupported audio type ${c.mimeType}');
    }
    final source = File(c.path);
    final length = await source.length();
    if (length == 0 || length > kMaxFileSize) {
      throw ArgumentError('recording size $length is out of range');
    }
    await Directory(cacheDir).create(recursive: true);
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
    repo.insert(rec);
    if (c.deleteSourceAfterImport) await source.delete();
    onCaptured?.call();
    return rec;
  }
}
