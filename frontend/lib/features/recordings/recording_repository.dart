import 'recording.dart';

export 'open_repository_memory.dart'
    if (dart.library.io) 'open_repository_io.dart'
    show openRecordingRepository;

/// MODEL (data access): recordings in the local cache.
///  - phone / Windows: SqlRecordingRepository (SQLCipher-encrypted database)
///  - browser:         MemoryRecordingRepository (in memory, web test mode)
/// Both emit on [changes] after every write so controllers can refresh.
abstract interface class RecordingRepository {
  Stream<void> get changes;
  void insert(LocalRecording r);

  /// Newest first.
  List<LocalRecording> all();
  LocalRecording? get(String id);

  /// Not-yet-uploaded recordings whose retry time has come, oldest first.
  List<LocalRecording> due(DateTime now);
  int pendingCount();
  void markUploading(String id);
  void setProgress(String id, int uploadedChunks);

  /// Uploaded: the local copy is gone (encPath cleared).
  void markUploaded(String id);

  /// Keep it queued, but not before [nextAttemptAt]; counts as an attempt.
  void markRetry(String id, String error, DateTime nextAttemptAt);

  /// Waiting (no network / server full): back to queued, start no earlier than [until].
  void deferAll(DateTime until, String reason);
  void markFailed(String id, String error);

  /// User tapped Retry on a failed recording.
  void requeue(String id);

  /// "Sync now": make everything due immediately.
  void makeAllDue();
  void deleteAll();

  /// Remote wipe: delete everything and purge it from storage.
  void wipe();
  Future<void> dispose();
}
