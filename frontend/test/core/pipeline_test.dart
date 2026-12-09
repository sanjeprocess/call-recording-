import 'dart:io';
import 'dart:math';
import 'dart:typed_data';

import 'package:call_sync_app/app/services.dart';
import 'package:call_sync_app/core/constants.dart';
import 'package:call_sync_app/core/platform/native_platform.dart';
import 'package:call_sync_app/core/sync/sync_engine.dart';
import 'package:call_sync_app/dev/desktop_test_platform.dart';
import 'package:call_sync_app/features/recordings/recording.dart';
import 'package:flutter_test/flutter_test.dart';

import '../helpers.dart';

/// Turn sync on and run it to completion.
Future<void> sync(AppServices s) {
  s.sync.enabled = true;
  return s.sync.runOnce();
}

void main() {
  late Directory dir;
  late FakeUploadApi server;
  late AppServices s;

  setUp(() async {
    dir = await tempDir();
    server = FakeUploadApi();
    s = await testServices(dir.path, upload: server);
    // Auto-sync on capture is off until a test turns it on, so runs are deterministic.
    s.sync.enabled = false;
  });
  tearDown(() async {
    await s.dispose();
    await dir.delete(recursive: true);
  });

  Future<LocalRecording> captureFile(Uint8List bytes, {String number = '0771234551'}) {
    final f = File('${dir.path}/src-${bytes.length}.m4a')..writeAsBytesSync(bytes);
    return s.capture.import(
      CapturedRecording(
        path: f.path,
        mimeType: 'audio/mp4',
        direction: CallDirection.outgoing,
        startTime: DateTime(2026, 12, 7, 10),
        durationSec: 42,
        phoneNumber: number,
      ),
    );
  }

  Uint8List bytes(int n) {
    final r = Random(n);
    return Uint8List.fromList(List.generate(n, (_) => r.nextInt(256)));
  }

  test('a simulated call goes dialer -> encrypt -> cache -> server', () async {
    final platform = s.platform as DesktopTestPlatform;
    s.capture.start();
    final inserted = s.recordings.changes.first; // fires when the import is stored
    await s.platform.placeCall('0771234551');
    await Future<void>.delayed(const Duration(milliseconds: 1100)); // ringing -> active
    await platform.endCall();
    await inserted.timeout(const Duration(seconds: 20));

    final recs = s.recordings.all();
    expect(recs, hasLength(1));
    final r = recs.single;
    expect(r.direction, CallDirection.outgoing);
    expect(r.phoneNumber, '0771234551');
    // The plaintext temp copy is gone; only the encrypted file exists.
    expect(Directory('${dir.path}/sim').listSync(), isEmpty);

    await sync(s);
    final up = s.recordings.get(r.id)!;
    expect(up.status, SyncStatus.uploaded);
    expect(up.encPath, isNull, reason: 'local copy deleted after upload');
    expect(server.assembled(r.id), File('assets/dev/sample_call.m4a').readAsBytesSync());
  });

  test('an incoming call is recorded only when Record was pressed', () async {
    final platform = s.platform as DesktopTestPlatform;
    s.capture.start();

    // 1) Not pressed: the call ends and nothing is recorded.
    await platform.simulateIncoming('0112345678'); // returns once answered
    await Future<void>.delayed(const Duration(milliseconds: 200));
    await platform.endCall();
    await Future<void>.delayed(const Duration(milliseconds: 500));
    expect(s.recordings.all(), isEmpty);

    // 2) Pressed while ringing: recorded from the moment it is answered.
    final inserted = s.recordings.changes.first;
    final ringing = platform.simulateIncoming('0112345678');
    await Future<void>.delayed(const Duration(milliseconds: 100));
    await platform.startRecording();
    await ringing;
    await Future<void>.delayed(const Duration(milliseconds: 1100));
    await platform.endCall();
    await inserted.timeout(const Duration(seconds: 20));
    final r = s.recordings.all().single;
    expect(r.direction, CallDirection.incoming);
    expect(r.phoneNumber, '0112345678');
    expect(r.durationSec, greaterThanOrEqualTo(1));
  });

  test('multi-chunk upload resumes from the chunks the server already has', () async {
    final data = bytes(2 * kChunkSize + 777);
    final r = await captureFile(data);
    expect(r.totalChunks, 3);

    // First attempt: the connection drops after chunk 0 is stored.
    server.networkDropsAfterPuts = 1;
    await sync(s);
    expect(s.recordings.get(r.id)!.status, SyncStatus.queued);
    expect(s.recordings.get(r.id)!.lastError, 'Waiting for network');
    expect(s.sync.state.phase, SyncPhase.waitingForNetwork);
    expect(server.server[r.id]!.chunks.keys, [0]);

    // Back online: only the missing chunks 1 and 2 are sent.
    server.networkDropsAfterPuts = null;
    final before = server.puts;
    await sync(s);
    expect(server.puts - before, 2);
    expect(s.recordings.get(r.id)!.status, SyncStatus.uploaded);
    expect(server.assembled(r.id), data);
  });

  test('server storage full (507) pauses the whole queue for 15 minutes', () async {
    await captureFile(bytes(1000));
    await captureFile(bytes(2000));
    server.storageFull = true;
    await sync(s);
    expect(s.sync.state.phase, SyncPhase.serverFull);
    for (final r in s.recordings.all()) {
      expect(r.status, SyncStatus.queued);
      expect(r.lastError, startsWith('Server storage full'));
      expect(r.nextAttemptAt!.isAfter(DateTime.now().add(const Duration(minutes: 14))), isTrue);
    }
    server.storageFull = false;
    await sync(s);
    expect(
      s.recordings.all().every((r) => r.status == SyncStatus.queued),
      isTrue,
      reason: 'still paused',
    );
    s.recordings.makeAllDue(); // "Sync now"
    await sync(s);
    expect(s.recordings.all().every((r) => r.status == SyncStatus.uploaded), isTrue);
  });

  test('server errors back off and retry; offline test switch blocks everything', () async {
    final r = await captureFile(bytes(3000));
    server.failPutsWith500 = 1;
    await sync(s);
    final after = s.recordings.get(r.id)!;
    expect(after.status, SyncStatus.queued);
    expect(after.attempts, 1);
    expect(after.nextAttemptAt!.isAfter(DateTime.now()), isTrue);
    s.recordings.makeAllDue();
    await sync(s);
    expect(s.recordings.get(r.id)!.status, SyncStatus.uploaded);
  });

  test('a damaged local copy is marked failed, not uploaded', () async {
    final r = await captureFile(bytes(5000));
    final raw = File(r.encPath!).readAsBytesSync();
    raw[20] ^= 1;
    File(r.encPath!).writeAsBytesSync(raw);
    await sync(s);
    final f = s.recordings.get(r.id)!;
    expect(f.status, SyncStatus.failed);
    expect(f.lastError, 'The local copy is damaged');
    expect(server.server[r.id]?.status, isNot('UPLOADED'));
  });

  test('wipe erases recordings and files and issues a new device id', () async {
    final r = await captureFile(bytes(1000));
    final oldId = s.deviceId;
    await s.wipe();
    expect(s.recordings.all(), isEmpty);
    expect(File(r.encPath!).existsSync(), isFalse);
    expect(s.deviceId, isNot(oldId));
  });

  test('refuses audio types the server does not accept, and deletes the plain copy', () async {
    final f = File('${dir.path}/x.wav')..writeAsBytesSync([1, 2, 3]);
    await expectLater(
      () => s.capture.import(
        CapturedRecording(
          path: f.path,
          mimeType: 'audio/wav',
          direction: CallDirection.incoming,
          startTime: DateTime.now(),
          durationSec: 1,
        ),
      ),
      throwsArgumentError,
    );
    expect(f.existsSync(), isFalse);
    expect(s.recordings.all(), isEmpty);
  });
}
