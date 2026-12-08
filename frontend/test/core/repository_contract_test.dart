import 'dart:io';

import 'package:call_sync_app/core/platform/native_platform.dart';
import 'package:call_sync_app/core/storage/local_database.dart';
import 'package:call_sync_app/features/recordings/recording.dart';
import 'package:call_sync_app/features/recordings/recording_repository.dart';
import 'package:call_sync_app/features/recordings/recording_repository_memory.dart';
import 'package:call_sync_app/features/recordings/recording_repository_sql.dart';
import 'package:flutter_test/flutter_test.dart';

import '../helpers.dart';

/// The browser (in-memory) and phone/Windows (SQLCipher) repositories must behave the same.
void main() {
  final impls = <String, Future<RecordingRepository> Function(Directory)>{
    'SQLCipher': (d) async =>
        SqlRecordingRepository(LocalDatabase.open('${d.path}/c.db', List.filled(32, 3))),
    'memory': (d) async => MemoryRecordingRepository(),
  };

  LocalRecording rec(String id, int minute) => LocalRecording(
    id: id,
    direction: CallDirection.outgoing,
    startTime: DateTime(2026, 12, 8, 10, minute),
    durationSec: 30,
    mimeType: 'audio/mp4',
    size: 11 * 1024 * 1024,
    sha256: 'a' * 64,
    status: SyncStatus.queued,
    totalChunks: 3,
    createdAt: DateTime(2026, 12, 8),
    phoneNumber: '0771234551',
    encPath: '/cache/$id.enc',
  );

  for (final MapEntry(key: name, value: open) in impls.entries) {
    group('$name repository', () {
      late Directory dir;
      late RecordingRepository repo;
      setUp(() async {
        dir = await tempDir();
        repo = await open(dir);
      });
      tearDown(() async {
        await repo.dispose();
        await dir.delete(recursive: true);
      });

      test('ordering, due list and the whole status lifecycle', () async {
        var changes = 0;
        final sub = repo.changes.listen((_) => changes++);
        repo.insert(rec('a', 1));
        repo.insert(rec('b', 2));
        expect(repo.all().map((r) => r.id), ['b', 'a']); // newest first
        final now = DateTime(2026, 12, 8, 12);
        expect(repo.due(now).map((r) => r.id), ['a', 'b']); // oldest first
        expect(repo.pendingCount(), 2);

        repo.markUploading('a');
        repo.setProgress('a', 2);
        expect(repo.get('a')!.status, SyncStatus.uploading);
        expect(repo.get('a')!.uploadedChunks, 2);

        repo.deferAll(now.add(const Duration(minutes: 15)), 'Waiting for network');
        expect(repo.get('a')!.status, SyncStatus.queued);
        expect(repo.get('a')!.lastError, 'Waiting for network');
        expect(repo.due(now), isEmpty);
        repo.makeAllDue();
        expect(repo.due(now), hasLength(2));

        repo.markRetry('b', 'Server problem', now.add(const Duration(seconds: 30)));
        expect(repo.get('b')!.attempts, 1);
        expect(repo.due(now).map((r) => r.id), ['a']);

        repo.markUploaded('a');
        final up = repo.get('a')!;
        expect(up.status, SyncStatus.uploaded);
        expect(up.encPath, isNull);
        expect(up.lastError, isNull);
        expect(up.uploadedChunks, up.totalChunks);

        repo.markFailed('b', 'The local copy is damaged');
        expect(repo.pendingCount(), 0);
        repo.requeue('b');
        expect(repo.get('b')!.status, SyncStatus.queued);
        expect(repo.get('b')!.attempts, 0);
        repo.requeue('a'); // not failed: unchanged
        expect(repo.get('a')!.status, SyncStatus.uploaded);

        repo.wipe();
        expect(repo.all(), isEmpty);
        await Future<void>.delayed(Duration.zero);
        expect(changes, greaterThan(8));
        await sub.cancel();
      });
    });
  }
}
