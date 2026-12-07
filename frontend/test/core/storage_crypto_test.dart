import 'dart:io';
import 'dart:math';
import 'dart:typed_data';

import 'package:call_sync_app/core/crypto/file_cipher.dart';
import 'package:call_sync_app/core/storage/local_database.dart';
import 'package:call_sync_app/core/util/ids.dart';
import 'package:cryptography/cryptography.dart';
import 'package:flutter_test/flutter_test.dart';

import '../helpers.dart';

Uint8List randomBytes(int n, [int seed = 1]) {
  final r = Random(seed);
  return Uint8List.fromList(List.generate(n, (_) => r.nextInt(256)));
}

void main() {
  late Directory dir;
  setUp(() async => dir = await tempDir());
  tearDown(() => dir.delete(recursive: true));

  final key = List<int>.generate(32, (i) => i);

  group('FileCipher (AES-256-GCM, 1 MiB segments)', () {
    Future<(String, Uint8List, String)> seal(int size) async {
      final plain = randomBytes(size, size);
      final src = File('${dir.path}/in.bin')..writeAsBytesSync(plain);
      final id = uuidV4();
      final dst = '${dir.path}/$id.enc';
      final r = await FileCipher(key).encryptFile(src: src.path, dst: dst, recordingId: id);
      expect(r.size, size);
      expect(r.sha256, await sha256Of(plain));
      return (dst, plain, id);
    }

    for (final size in [
      1,
      1000,
      FileCipher.segmentSize,
      FileCipher.segmentSize + 1,
      3 * FileCipher.segmentSize + 7,
    ]) {
      test('round-trips $size bytes and reads arbitrary ranges', () async {
        final (path, plain, id) = await seal(size);
        final c = FileCipher(key);
        expect(await c.readPlainRange(path, id, 0, size), plain);
        if (size > 10) {
          final a = size ~/ 3;
          final len = min(size - a, FileCipher.segmentSize + 5);
          expect(await c.readPlainRange(path, id, a, len), plain.sublist(a, a + len));
        }
        expect(FileCipher.plainSizeOf(File(path).lengthSync()), size);
        // Never stored in the clear.
        final raw = File(path).readAsBytesSync();
        if (size >= 16) expect(_contains(raw, plain.sublist(0, min(64, size))), isFalse);
      });
    }

    test('detects tampering, a wrong key and a swapped recording id', () async {
      final (path, _, id) = await seal(2 * FileCipher.segmentSize);
      final raw = File(path).readAsBytesSync();
      raw[FileCipher.headerBytes + 10] ^= 1;
      File(path).writeAsBytesSync(raw);
      await expectLater(
        FileCipher(key).readPlainRange(path, id, 0, 100),
        throwsA(isA<SecretBoxAuthenticationError>()),
      );

      final (p2, _, id2) = await seal(5000);
      await expectLater(
        FileCipher(List.filled(32, 9)).readPlainRange(p2, id2, 0, 10),
        throwsA(isA<SecretBoxAuthenticationError>()),
      );
      await expectLater(
        FileCipher(key).readPlainRange(p2, uuidV4(), 0, 10),
        throwsA(isA<SecretBoxAuthenticationError>()),
      );
    });

    test('detects truncation', () async {
      final (path, plain, id) = await seal(2 * FileCipher.segmentSize + 100);
      final raw = File(path).readAsBytesSync();
      File(path).writeAsBytesSync(raw.sublist(0, raw.length - 100 - FileCipher.tagBytes));
      final c = FileCipher(key);
      // The size recorded in the database catches it before any read...
      await expectLater(
        c.readPlainRange(path, id, 0, 10, expectedSize: plain.length),
        throwsA(isA<FormatException>()),
      );
      // ...and reading the (new) last segment fails authentication (wrong final flag).
      final size = FileCipher.plainSizeOf(File(path).lengthSync());
      await expectLater(
        c.readPlainRange(path, id, size - 10, 10),
        throwsA(isA<SecretBoxAuthenticationError>()),
      );
    });
  });

  group('LocalDatabase (SQLCipher)', () {
    test('is really encrypted and refuses a wrong key', () {
      final path = '${dir.path}/cache.db';
      final db = LocalDatabase.open(path, key);
      final version = db.db.select('PRAGMA cipher_version;').first.values.first;
      expect('$version', isNotEmpty);
      db.db.execute(
        "INSERT INTO recordings (id, direction, start_time, duration_sec, mime_type, size, sha256, status, total_chunks, created_at, phone_number) VALUES ('x', 'incoming', 0, 1, 'audio/mp4', 1, 'a', 'queued', 1, 0, '0771234551')",
      );
      db.close();

      final bytes = File(path).readAsBytesSync();
      expect(String.fromCharCodes(bytes.sublist(0, 15)), isNot('SQLite format 3'));
      expect(_contains(bytes, '0771234551'.codeUnits), isFalse);
      expect(() => LocalDatabase.open(path, List.filled(32, 7)), throwsA(anything));
      final again = LocalDatabase.open(path, key);
      expect(
        again.db.select('SELECT phone_number FROM recordings').first['phone_number'],
        '0771234551',
      );
      again.close();
    });
  });

  group('ids', () {
    test('uuid v4 and phone helpers', () {
      final ids = {for (var i = 0; i < 500; i++) uuidV4()};
      expect(ids.length, 500);
      expect(ids.every(isUuid), isTrue);
      expect(maskPhone('0771234551'), '07******51');
      expect(normalizePhone(' 077-123 4551 '), '0771234551');
      expect(normalizePhone('+94771234551'), '+94771234551');
      expect(normalizePhone('12'), isNull);
      expect(normalizePhone('077;DROP'), isNull);
    });
  });
}

bool _contains(List<int> hay, List<int> needle) {
  outer:
  for (var i = 0; i + needle.length <= hay.length; i++) {
    for (var j = 0; j < needle.length; j++) {
      if (hay[i + j] != needle[j]) continue outer;
    }
    return true;
  }
  return false;
}
