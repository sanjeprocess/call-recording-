import 'dart:async';

import '../../core/storage/local_database.dart';
import 'recording.dart';

/// MODEL (data access): recordings in the encrypted local cache.
/// Emits on [changes] after every write so controllers can refresh.
class RecordingRepository {
  RecordingRepository(this._ldb);

  final LocalDatabase _ldb;
  final StreamController<void> _changes = StreamController<void>.broadcast();

  Stream<void> get changes => _changes.stream;

  void _changed() => _changes.add(null);

  void insert(LocalRecording r) {
    _ldb.db.execute(
      '''INSERT INTO recordings (id, phone_number, contact_name, direction, start_time,
         duration_sec, mime_type, size, sha256, enc_path, status, total_chunks,
         uploaded_chunks, attempts, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''',
      [
        r.id,
        r.phoneNumber,
        r.contactName,
        r.direction.name,
        r.startTime.millisecondsSinceEpoch,
        r.durationSec,
        r.mimeType,
        r.size,
        r.sha256,
        r.encPath,
        r.status.name,
        r.totalChunks,
        r.uploadedChunks,
        r.attempts,
        r.createdAt.millisecondsSinceEpoch,
      ],
    );
    _changed();
  }

  List<LocalRecording> all() => _ldb.db
      .select('SELECT * FROM recordings ORDER BY start_time DESC')
      .map(LocalRecording.fromRow)
      .toList();

  LocalRecording? get(String id) {
    final rows = _ldb.db.select('SELECT * FROM recordings WHERE id = ?', [id]);
    return rows.isEmpty ? null : LocalRecording.fromRow(rows.first);
  }

  /// Not-yet-uploaded recordings whose retry time has come, oldest first.
  List<LocalRecording> due(DateTime now) => _ldb.db
      .select(
        '''SELECT * FROM recordings
           WHERE status IN ('queued', 'uploading')
             AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
           ORDER BY start_time ASC''',
        [now.millisecondsSinceEpoch],
      )
      .map(LocalRecording.fromRow)
      .toList();

  int pendingCount() =>
      _ldb.db
              .select("SELECT count(*) AS n FROM recordings WHERE status IN ('queued','uploading')")
              .first['n']
          as int;

  void markUploading(String id) {
    _ldb.db.execute("UPDATE recordings SET status = 'uploading' WHERE id = ?", [id]);
    _changed();
  }

  void setProgress(String id, int uploadedChunks) {
    _ldb.db.execute('UPDATE recordings SET uploaded_chunks = ? WHERE id = ?', [uploadedChunks, id]);
    _changed();
  }

  void markUploaded(String id) {
    _ldb.db.execute(
      '''UPDATE recordings SET status = 'uploaded', uploaded_chunks = total_chunks,
         enc_path = NULL, last_error = NULL, next_attempt_at = NULL WHERE id = ?''',
      [id],
    );
    _changed();
  }

  /// Keep it queued, but not before [nextAttemptAt].
  void markRetry(String id, String error, DateTime nextAttemptAt) {
    _ldb.db.execute(
      '''UPDATE recordings SET status = 'queued', attempts = attempts + 1, last_error = ?,
         next_attempt_at = ? WHERE id = ?''',
      [error, nextAttemptAt.millisecondsSinceEpoch, id],
    );
    _changed();
  }

  /// Waiting (no network / server full): not an attempt, just a later start.
  void deferAll(DateTime until, String reason) {
    _ldb.db.execute(
      '''UPDATE recordings SET status = 'queued', last_error = ?, next_attempt_at = ?
         WHERE status IN ('queued', 'uploading')''',
      [reason, until.millisecondsSinceEpoch],
    );
    _changed();
  }

  void markFailed(String id, String error) {
    _ldb.db.execute("UPDATE recordings SET status = 'failed', last_error = ? WHERE id = ?", [
      error,
      id,
    ]);
    _changed();
  }

  /// User tapped Retry on a failed recording.
  void requeue(String id) {
    _ldb.db.execute(
      '''UPDATE recordings SET status = 'queued', attempts = 0, last_error = NULL,
         next_attempt_at = NULL WHERE id = ? AND status = 'failed' ''',
      [id],
    );
    _changed();
  }

  /// "Sync now": make everything due immediately.
  void makeAllDue() {
    _ldb.db.execute(
      "UPDATE recordings SET next_attempt_at = NULL WHERE status IN ('queued','uploading')",
    );
    _changed();
  }

  void deleteAll() {
    _ldb.db.execute('DELETE FROM recordings');
    _changed();
  }

  Future<void> dispose() => _changes.close();
}
