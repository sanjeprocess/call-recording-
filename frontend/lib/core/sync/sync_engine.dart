import 'dart:async';
import 'dart:io';
import 'dart:math';

import 'package:cryptography/cryptography.dart' show SecretBoxAuthenticationError;

import '../../features/recordings/recording.dart';
import '../../features/recordings/recording_repository.dart';
import '../api/api_exception.dart';
import '../api/backend_api.dart';
import '../constants.dart';
import '../crypto/file_cipher.dart';

enum SyncPhase { idle, syncing, waitingForNetwork, serverFull, needsLogin }

class SyncState {
  const SyncState(this.phase, {this.resumeAt});
  final SyncPhase phase;
  final DateTime? resumeAt;

  String get label => switch (phase) {
    SyncPhase.idle => 'Up to date',
    SyncPhase.syncing => 'Uploading…',
    SyncPhase.waitingForNetwork => 'Waiting for network',
    SyncPhase.serverFull => 'Server storage full, will retry',
    SyncPhase.needsLogin => 'Sign in to continue uploading',
  };
}

enum _Next { continueQueue, stopQueue }

/// Sync engine: uploads queued recordings oldest first, one at a time.
///
///   init -> (server says which chunks it has) -> PUT each missing chunk -> complete
///
/// Chunks are decrypted in memory, 5 MiB at a time. Resume after a crash or lost
/// connection is free: init with the same id returns the chunks already stored.
class SyncEngine {
  SyncEngine({
    required this.repo,
    required this.api,
    required this.cipher,
    DateTime Function()? now,
    Random? random,
  }) : _now = now ?? DateTime.now,
       _random = random ?? Random();

  final RecordingRepository repo;
  final UploadApi api;
  final FileCipher cipher;
  final DateTime Function() _now;
  final Random _random;

  /// Only uploads while signed in.
  bool enabled = false;
  Future<void>? _current;
  bool _again = false;
  SyncState _state = const SyncState(SyncPhase.idle);
  final StreamController<SyncState> _states = StreamController.broadcast();

  SyncState get state => _state;
  Stream<SyncState> get states => _states.stream;

  void _set(SyncState s) {
    _state = s;
    _states.add(s);
  }

  /// Upload everything that is due. Safe to call often; never runs twice at once.
  /// If a run is already going, this waits for it plus one more pass (so "Sync now"
  /// always covers recordings captured a moment ago).
  Future<void> runOnce() {
    if (!enabled) return Future.value();
    final current = _current;
    if (current != null) {
      _again = true;
      return current;
    }
    return _current = _loop().whenComplete(() => _current = null);
  }

  Future<void> _loop() async {
    do {
      _again = false;
      await _pass();
    } while (_again && enabled);
  }

  Future<void> _pass() async {
    var finalState = const SyncState(SyncPhase.idle);
    try {
      final tried = <String>{};
      for (;;) {
        final due = repo.due(_now()).where((r) => !tried.contains(r.id)).toList();
        if (due.isEmpty) break;
        final rec = due.first;
        tried.add(rec.id);
        _set(const SyncState(SyncPhase.syncing));
        final (next, state) = await _upload(rec);
        if (state != null) finalState = state;
        if (next == _Next.stopQueue) break;
      }
    } finally {
      _set(finalState);
    }
  }

  Duration _backoff(int attempts) {
    final base = const Duration(seconds: 5) * pow(2, min(attempts, 10)).toInt();
    final capped = base > kMaxBackoff ? kMaxBackoff : base;
    return capped * (0.5 + _random.nextDouble() * 0.5);
  }

  Future<(_Next, SyncState?)> _upload(LocalRecording r) async {
    final path = r.encPath;
    if (path == null || !File(path).existsSync()) {
      repo.markFailed(r.id, 'The local copy is missing');
      return (_Next.continueQueue, null);
    }
    repo.markUploading(r.id);
    try {
      final init = await api.init(
        InitRequest(
          recordingId: r.id,
          mimeType: r.mimeType,
          fileSize: r.size,
          totalChunks: r.totalChunks,
          sha256: r.sha256,
          direction: r.direction,
          startTime: r.startTime,
          durationSec: r.durationSec,
          phoneNumber: r.phoneNumber,
          contactName: r.contactName,
        ),
      );
      if (init.status != 'INIT') return await _finish(r, path); // already completed earlier
      var missing = init.missing;
      var done = init.received.length;
      repo.setProgress(r.id, done);
      for (var round = 0; ; round++) {
        for (final i in missing) {
          final start = i * kChunkSize;
          // Decrypt + hash in a background isolate: the UI stays smooth while uploading.
          final chunk = await cipher.readChunk(
            path,
            r.id,
            start,
            min(kChunkSize, r.size - start),
            expectedSize: r.size,
          );
          await api.putChunk(r.id, i, chunk.bytes, chunk.sha256);
          repo.setProgress(r.id, ++done);
        }
        try {
          await api.complete(r.id);
          break;
        } on ApiException catch (e) {
          if (e.code == 'CHUNKS_MISSING' && round == 0) {
            missing = e.missing;
            done = r.totalChunks - missing.length;
            continue;
          }
          rethrow;
        }
      }
      return await _finish(r, path);
    } on ApiException catch (e) {
      return _onApiError(r, e);
    } on SecretBoxAuthenticationError {
      repo.markFailed(r.id, 'The local copy is damaged');
      return (_Next.continueQueue, null);
    } on FormatException {
      repo.markFailed(r.id, 'The local copy is damaged');
      return (_Next.continueQueue, null);
    } on FileSystemException {
      repo.markFailed(r.id, 'The local copy could not be read');
      return (_Next.continueQueue, null);
    }
  }

  Future<(_Next, SyncState?)> _finish(LocalRecording r, String path) async {
    repo.markUploaded(r.id);
    final f = File(path);
    if (await f.exists()) await f.delete();
    return (_Next.continueQueue, null);
  }

  (_Next, SyncState?) _onApiError(LocalRecording r, ApiException e) {
    final now = _now();
    if (e.isNetwork) {
      repo.deferAll(now, 'Waiting for network');
      return (_Next.stopQueue, const SyncState(SyncPhase.waitingForNetwork));
    }
    if (e.code == 'INSUFFICIENT_STORAGE') {
      final until = now.add(kStorageFullPause);
      repo.deferAll(until, 'Server storage full, will retry');
      return (_Next.stopQueue, SyncState(SyncPhase.serverFull, resumeAt: until));
    }
    if (e.status == 401 || (e.status == 403 && (e.code?.startsWith('DEVICE_') ?? false))) {
      repo.deferAll(now, 'Sign in to continue uploading');
      return (_Next.stopQueue, const SyncState(SyncPhase.needsLogin));
    }
    final status = e.status ?? 0;
    if (status == 429 || status >= 500 || (status == 422 && r.attempts < 3)) {
      repo.markRetry(r.id, _friendly(e), now.add(_backoff(r.attempts)));
      return (_Next.continueQueue, null);
    }
    repo.markFailed(r.id, _friendly(e));
    return (_Next.continueQueue, null);
  }

  String _friendly(ApiException e) => switch (e.code) {
    'CONFLICT' => 'The server refused this recording (id already used)',
    'UNPROCESSABLE' => 'The upload did not match the recording; will retry',
    'RATE_LIMITED' => 'Too many uploads right now; will retry',
    _ when (e.status ?? 0) >= 500 => 'Server problem; will retry',
    _ => e.message,
  };

  Future<void> dispose() => _states.close();
}
