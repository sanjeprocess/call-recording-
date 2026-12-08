import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';

import 'package:cryptography/cryptography.dart';

import 'cipher_platform.dart';

/// Encryption at rest for recordings in the local cache: AES-256-GCM in 1 MiB segments.
///
/// Layout:  "CSL1" | noncePrefix(8) | [ciphertext(<=1 MiB) | tag(16)] ...
/// nonce(i) = noncePrefix | u32 BE i
/// AAD(i)   = recordingId (ascii) | u32 BE i | final flag | header
///
/// Segments let [readChunk] decrypt just the bytes of one 5 MiB upload chunk in memory,
/// without ever writing plaintext back to disk. The AAD stops segments being reordered,
/// truncated or moved to another recording.
///
/// Speed: on phone/Windows all crypto runs in a background isolate ([runOffMain]), so the UI
/// never freezes while a call is saved or uploaded. In the browser it uses WebCrypto.
class FileCipher {
  FileCipher(List<int> key)
    : _keyBytes = List<int>.unmodifiable(key),
      _key = SecretKey(List<int>.unmodifiable(key)) {
    if (key.length != 32) throw ArgumentError('key must be 32 bytes');
  }

  static const int segmentSize = 1024 * 1024;
  static const int tagBytes = 16;
  static const int headerBytes = 12;
  static final List<int> _magic = ascii.encode('CSL1');

  final List<int> _keyBytes;
  final SecretKey _key;
  final AesGcm _aes = AesGcm.with256bits();
  final Random _rng = Random.secure();

  List<int> _nonce(List<int> prefix, int index) {
    final n = Uint8List(12)..setRange(0, 8, prefix);
    ByteData.sublistView(n).setUint32(8, index);
    return n;
  }

  List<int> _aad(String id, int index, bool last, List<int> header) {
    final b = BytesBuilder(copy: false)
      ..add(ascii.encode(id))
      ..add((ByteData(4)..setUint32(0, index)).buffer.asUint8List())
      ..addByte(last ? 1 : 0)
      ..add(header);
    return b.toBytes();
  }

  static int _segments(int plainLength) =>
      plainLength == 0 ? 1 : (plainLength + segmentSize - 1) ~/ segmentSize;

  /// Plaintext size of an encrypted file, from its length.
  static int plainSizeOf(int encryptedLength) {
    final body = encryptedLength - headerBytes;
    final n = (body + segmentSize + tagBytes - 1) ~/ (segmentSize + tagBytes);
    return body - n * tagBytes;
  }

  /// Encrypt [src] into [dst] (written atomically). Returns the plaintext size and SHA-256,
  /// which the backend verifies after upload.
  Future<({int size, String sha256})> encryptFile({
    required String src,
    required String dst,
    required String recordingId,
  }) {
    final key = _keyBytes; // only plain values cross into the isolate
    return runOffMain(
      () => FileCipher(key)._encryptHere(src: src, dst: dst, recordingId: recordingId),
    );
  }

  /// One upload chunk: decrypted in memory and hashed, off the UI thread.
  Future<({Uint8List bytes, String sha256})> readChunk(
    String path,
    String recordingId,
    int start,
    int length, {
    int? expectedSize,
  }) {
    final key = _keyBytes;
    return runOffMain(() async {
      final bytes = await FileCipher(key)
          ._readHere(path, recordingId, start, length, expectedSize: expectedSize);
      return (bytes: bytes, sha256: await sha256Hex(bytes));
    });
  }

  /// Decrypt plaintext bytes [start, start+length) in memory. Every segment touched is
  /// authenticated; tampering throws [SecretBoxAuthenticationError]. Pass [expectedSize]
  /// (from the database) to reject a truncated or padded file up front.
  Future<Uint8List> readPlainRange(
    String path,
    String recordingId,
    int start,
    int length, {
    int? expectedSize,
  }) {
    final key = _keyBytes;
    return runOffMain(
      () => FileCipher(key)._readHere(path, recordingId, start, length, expectedSize: expectedSize),
    );
  }

  Future<({int size, String sha256})> _encryptHere({
    required String src,
    required String dst,
    required String recordingId,
  }) async {
    final input = await openReader(src);
    final out = await openWriter(dst);
    final hasher = Sha256().newHashSink();
    try {
      final length = await input.length();
      final prefix = List<int>.generate(8, (_) => _rng.nextInt(256));
      final header = [..._magic, ...prefix];
      await out.add(header);
      final count = _segments(length);
      for (var i = 0; i < count; i++) {
        final plain = await input.read(i * segmentSize, segmentSize);
        hasher.add(plain);
        final box = await _aes.encrypt(
          plain,
          secretKey: _key,
          nonce: _nonce(prefix, i),
          aad: _aad(recordingId, i, i == count - 1, header),
        );
        await out.add(box.cipherText);
        await out.add(box.mac.bytes);
      }
      hasher.close();
      await out.commit();
      final digest = (await hasher.hash()).bytes;
      return (size: length, sha256: digest.map((b) => b.toRadixString(16).padLeft(2, '0')).join());
    } catch (_) {
      await out.abort();
      rethrow;
    } finally {
      await input.close();
    }
  }

  Future<Uint8List> _readHere(
    String path,
    String recordingId,
    int start,
    int length, {
    int? expectedSize,
  }) async {
    final f = await openReader(path);
    try {
      final total = await f.length();
      final header = await f.read(0, headerBytes);
      if (header.length != headerBytes || !_startsWithMagic(header)) {
        throw const FormatException('not an encrypted recording');
      }
      final prefix = header.sublist(4, 12);
      final plainSize = plainSizeOf(total);
      if (expectedSize != null && plainSize != expectedSize) {
        throw const FormatException('recording size does not match');
      }
      final count = _segments(plainSize);
      if (start < 0 || length < 0 || start + length > plainSize) {
        throw RangeError('range outside the recording');
      }
      final out = BytesBuilder(copy: false);
      if (length == 0) return Uint8List(0);
      final first = start ~/ segmentSize;
      final last = (start + length - 1) ~/ segmentSize;
      for (var i = first; i <= last; i++) {
        final isLast = i == count - 1;
        final plainLen = isLast ? plainSize - i * segmentSize : segmentSize;
        final sealed = await f.read(
          headerBytes + i * (segmentSize + tagBytes),
          plainLen + tagBytes,
        );
        if (sealed.length != plainLen + tagBytes) {
          throw const FormatException('truncated recording');
        }
        final plain = await _aes.decrypt(
          SecretBox(
            sealed.sublist(0, plainLen),
            nonce: _nonce(prefix, i),
            mac: Mac(sealed.sublist(plainLen)),
          ),
          secretKey: _key,
          aad: _aad(recordingId, i, isLast, header),
        );
        final from = i == first ? start - i * segmentSize : 0;
        final to = i == last ? start + length - i * segmentSize : plain.length;
        out.add(plain.sublist(from, to));
      }
      return out.toBytes();
    } finally {
      await f.close();
    }
  }

  bool _startsWithMagic(List<int> h) {
    for (var i = 0; i < _magic.length; i++) {
      if (h[i] != _magic[i]) return false;
    }
    return true;
  }
}

/// SHA-256 of bytes in memory, as lowercase hex (the X-Chunk-SHA256 header).
Future<String> sha256Hex(List<int> bytes) async {
  final h = await Sha256().hash(bytes);
  return h.bytes.map((b) => b.toRadixString(16).padLeft(2, '0')).join();
}
