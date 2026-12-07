/// Must equal the backend's CHUNK_SIZE (src/shared/constants.ts): exactly 5 MiB.
const int kChunkSize = 5 * 1024 * 1024;

/// Backend limit for one recording.
const int kMaxFileSize = 200 * 1024 * 1024;

/// Mime types the backend accepts.
const Set<String> kAllowedMimeTypes = {
  'audio/mp4',
  'audio/m4a',
  'audio/amr',
  'audio/mpeg',
  'audio/aac',
  'audio/ogg',
};

/// The awaiting-approval screen retries the login this often.
const Duration kApprovalRetryInterval = Duration(seconds: 30);

/// "Check again" is disabled this long after each tap (login rate limit is 5/min).
const Duration kCheckAgainCooldown = Duration(seconds: 5);

/// Background sync tick (Windows test mode; Android also uses WorkManager).
const Duration kSyncInterval = Duration(seconds: 30);

/// After a 507 (server storage full) the queue pauses this long.
const Duration kStorageFullPause = Duration(minutes: 15);

/// Upper bound for retry backoff.
const Duration kMaxBackoff = Duration(minutes: 15);
