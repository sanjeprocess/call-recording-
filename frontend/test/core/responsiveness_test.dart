import 'dart:async';
import 'dart:io';
import 'dart:math';
import 'dart:typed_data';

import 'package:call_sync_app/core/crypto/file_cipher.dart';
import 'package:flutter_test/flutter_test.dart';

/// The UI must stay responsive while a finished call is encrypted and uploaded.
/// Before crypto moved to a background isolate, an 8 MB call froze the UI thread for
/// ~2-3 s (measured 3.7 MB/s on the UI isolate in debug mode).
void main() {
  test('encrypting and reading a large recording never blocks the UI thread', () async {
    final dir = await Directory.systemTemp.createTemp('resp');
    addTearDown(() => dir.delete(recursive: true));
    final r = Random(3);
    final n = 8 * 1024 * 1024;
    final src = File('${dir.path}/call.m4a')
      ..writeAsBytesSync(Uint8List.fromList(List.generate(n, (_) => r.nextInt(256))));
    final cipher = FileCipher(List.filled(32, 5));

    // Measure the longest gap between 10 ms ticks on this (the "UI") isolate.
    var last = DateTime.now();
    var worst = Duration.zero;
    final ticker = Timer.periodic(const Duration(milliseconds: 10), (_) {
      final now = DateTime.now();
      final gap = now.difference(last);
      if (gap > worst) worst = gap;
      last = now;
    });

    final total = Stopwatch()..start();
    final enc = await cipher.encryptFile(
      src: src.path,
      dst: '${dir.path}/c.enc',
      recordingId: 'id-1',
    );
    final chunk = await cipher.readChunk(
      '${dir.path}/c.enc',
      'id-1',
      0,
      5 * 1024 * 1024,
      expectedSize: n,
    );
    total.stop();
    ticker.cancel();

    expect(enc.size, n);
    expect(chunk.bytes.length, 5 * 1024 * 1024);
    expect(chunk.sha256, await sha256Hex(chunk.bytes));
    // ignore: avoid_print
    print(
      'work took ${total.elapsedMilliseconds} ms; longest UI-thread pause ${worst.inMilliseconds} ms',
    );
    expect(worst, lessThan(const Duration(milliseconds: 300)));
  }, timeout: const Timeout(Duration(minutes: 3)));
}
