import 'dart:async';

import 'recording.dart';
import 'recording_repository.dart';

/// MODEL (data access), browser test mode: recordings kept in memory.
/// Same behaviour as SqlRecordingRepository (checked by a shared contract test).
class MemoryRecordingRepository implements RecordingRepository {
  final Map<String, LocalRecording> _rows = {};
  final StreamController<void> _changes = StreamController<void>.broadcast();

  @override
  Stream<void> get changes => _changes.stream;

  void _changed() => _changes.add(null);

  void _update(String id, LocalRecording Function(LocalRecording r) fn) {
    final r = _rows[id];
    if (r == null) return;
    _rows[id] = fn(r);
    _changed();
  }

  static bool _pending(LocalRecording r) =>
      r.status == SyncStatus.queued || r.status == SyncStatus.uploading;

  @override
  void insert(LocalRecording r) {
    if (_rows.containsKey(r.id)) throw StateError('duplicate recording ${r.id}');
    _rows[r.id] = r;
    _changed();
  }

  @override
  List<LocalRecording> all() =>
      _rows.values.toList()..sort((a, b) => b.startTime.compareTo(a.startTime));

  @override
  LocalRecording? get(String id) => _rows[id];

  @override
  List<LocalRecording> due(DateTime now) =>
      _rows.values
          .where((r) => _pending(r) && (r.nextAttemptAt == null || !r.nextAttemptAt!.isAfter(now)))
          .toList()
        ..sort((a, b) => a.startTime.compareTo(b.startTime));

  @override
  int pendingCount() => _rows.values.where(_pending).length;

  @override
  void markUploading(String id) => _update(id, (r) => r.copyWith(status: SyncStatus.uploading));

  @override
  void setProgress(String id, int uploadedChunks) =>
      _update(id, (r) => r.copyWith(uploadedChunks: uploadedChunks));

  @override
  void markUploaded(String id) => _update(
    id,
    (r) => r.copyWith(
      status: SyncStatus.uploaded,
      uploadedChunks: r.totalChunks,
      encPath: null,
      lastError: null,
      nextAttemptAt: null,
    ),
  );

  @override
  void markRetry(String id, String error, DateTime nextAttemptAt) => _update(
    id,
    (r) => r.copyWith(
      status: SyncStatus.queued,
      attempts: r.attempts + 1,
      lastError: error,
      nextAttemptAt: nextAttemptAt,
    ),
  );

  @override
  void deferAll(DateTime until, String reason) {
    for (final r in _rows.values.where(_pending).toList()) {
      _rows[r.id] = r.copyWith(status: SyncStatus.queued, lastError: reason, nextAttemptAt: until);
    }
    _changed();
  }

  @override
  void markFailed(String id, String error) =>
      _update(id, (r) => r.copyWith(status: SyncStatus.failed, lastError: error));

  @override
  void requeue(String id) {
    if (_rows[id]?.status != SyncStatus.failed) return;
    _update(
      id,
      (r) =>
          r.copyWith(status: SyncStatus.queued, attempts: 0, lastError: null, nextAttemptAt: null),
    );
  }

  @override
  void makeAllDue() {
    for (final r in _rows.values.where(_pending).toList()) {
      _rows[r.id] = r.copyWith(nextAttemptAt: null);
    }
    _changed();
  }

  @override
  void deleteAll() {
    _rows.clear();
    _changed();
  }

  @override
  void wipe() => deleteAll();

  @override
  Future<void> dispose() => _changes.close();
}
