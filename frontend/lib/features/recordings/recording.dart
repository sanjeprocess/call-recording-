import '../../core/platform/native_platform.dart';

/// Upload state of a recording in the local cache.
enum SyncStatus { queued, uploading, uploaded, failed }

/// MODEL: one call recording stored (encrypted) on this device.
class LocalRecording {
  const LocalRecording({
    required this.id,
    required this.direction,
    required this.startTime,
    required this.durationSec,
    required this.mimeType,
    required this.size,
    required this.sha256,
    required this.status,
    required this.totalChunks,
    required this.createdAt,
    this.phoneNumber,
    this.contactName,
    this.encPath,
    this.uploadedChunks = 0,
    this.attempts = 0,
    this.nextAttemptAt,
    this.lastError,
  });

  final String id;
  final String? phoneNumber;
  final String? contactName;
  final CallDirection direction;
  final DateTime startTime;
  final int durationSec;
  final String mimeType;
  final int size;
  final String sha256;

  /// Encrypted file in the cache; null once uploaded (the local copy is deleted).
  final String? encPath;
  final SyncStatus status;
  final int totalChunks;
  final int uploadedChunks;
  final int attempts;
  final DateTime? nextAttemptAt;
  final String? lastError;
  final DateTime createdAt;

  double get progress => totalChunks == 0 ? 0 : uploadedChunks / totalChunks;

  static const Object _keep = Object();

  /// Copy with changes. Nullable fields can be cleared by passing null explicitly.
  LocalRecording copyWith({
    SyncStatus? status,
    int? uploadedChunks,
    int? attempts,
    Object? encPath = _keep,
    Object? lastError = _keep,
    Object? nextAttemptAt = _keep,
  }) => LocalRecording(
    id: id,
    phoneNumber: phoneNumber,
    contactName: contactName,
    direction: direction,
    startTime: startTime,
    durationSec: durationSec,
    mimeType: mimeType,
    size: size,
    sha256: sha256,
    status: status ?? this.status,
    totalChunks: totalChunks,
    createdAt: createdAt,
    uploadedChunks: uploadedChunks ?? this.uploadedChunks,
    attempts: attempts ?? this.attempts,
    encPath: identical(encPath, _keep) ? this.encPath : encPath as String?,
    lastError: identical(lastError, _keep) ? this.lastError : lastError as String?,
    nextAttemptAt: identical(nextAttemptAt, _keep)
        ? this.nextAttemptAt
        : nextAttemptAt as DateTime?,
  );

  static LocalRecording fromRow(Map<String, Object?> r) => LocalRecording(
    id: r['id']! as String,
    phoneNumber: r['phone_number'] as String?,
    contactName: r['contact_name'] as String?,
    direction: CallDirection.values.byName(r['direction']! as String),
    startTime: DateTime.fromMillisecondsSinceEpoch(r['start_time']! as int),
    durationSec: r['duration_sec']! as int,
    mimeType: r['mime_type']! as String,
    size: r['size']! as int,
    sha256: r['sha256']! as String,
    encPath: r['enc_path'] as String?,
    status: SyncStatus.values.byName(r['status']! as String),
    totalChunks: r['total_chunks']! as int,
    uploadedChunks: r['uploaded_chunks']! as int,
    attempts: r['attempts']! as int,
    nextAttemptAt: r['next_attempt_at'] == null
        ? null
        : DateTime.fromMillisecondsSinceEpoch(r['next_attempt_at']! as int),
    lastError: r['last_error'] as String?,
    createdAt: DateTime.fromMillisecondsSinceEpoch(r['created_at']! as int),
  );
}
