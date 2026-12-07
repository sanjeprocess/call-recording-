import 'package:sqlite3/sqlite3.dart';

/// The local cache database, encrypted with SQLCipher (see pubspec `hooks:`).
/// The 256-bit key comes from the vault and never touches disk in plaintext.
class LocalDatabase {
  LocalDatabase._(this.db);

  final Database db;

  /// Open (or create) the encrypted database. Use ':memory:' in tests.
  static LocalDatabase open(String path, List<int> key) {
    if (key.length != 32) throw ArgumentError('database key must be 32 bytes');
    final db = sqlite3.open(path);
    try {
      final hex = key.map((b) => b.toRadixString(16).padLeft(2, '0')).join();
      db.execute("PRAGMA key = \"x'$hex'\";");
      // Refuse to run unencrypted: plain SQLite ignores PRAGMA key silently.
      final cipher = db.select('PRAGMA cipher_version;');
      if (cipher.isEmpty || '${cipher.first.values.first}'.isEmpty) {
        throw StateError('SQLCipher is not available; refusing to store data unencrypted');
      }
      // Fails here with a wrong key ("file is not a database").
      db.select('SELECT count(*) FROM sqlite_master;');
      _migrate(db);
      return LocalDatabase._(db);
    } catch (_) {
      db.close();
      rethrow;
    }
  }

  static void _migrate(Database db) {
    final version = db.select('PRAGMA user_version;').first.values.first as int;
    if (version < 1) {
      db.execute('''
        CREATE TABLE recordings (
          id              TEXT PRIMARY KEY,
          phone_number    TEXT,
          contact_name    TEXT,
          direction       TEXT NOT NULL,
          start_time      INTEGER NOT NULL,
          duration_sec    INTEGER NOT NULL,
          mime_type       TEXT NOT NULL,
          size            INTEGER NOT NULL,
          sha256          TEXT NOT NULL,
          enc_path        TEXT,
          status          TEXT NOT NULL,
          total_chunks    INTEGER NOT NULL,
          uploaded_chunks INTEGER NOT NULL DEFAULT 0,
          attempts        INTEGER NOT NULL DEFAULT 0,
          next_attempt_at INTEGER,
          last_error      TEXT,
          created_at      INTEGER NOT NULL
        );
        CREATE INDEX recordings_status ON recordings(status, next_attempt_at);
        PRAGMA user_version = 1;
      ''');
    }
  }

  void close() => db.close();
}
