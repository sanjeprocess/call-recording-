import 'dart:typed_data';

import 'package:dio/dio.dart';

import '../platform/native_platform.dart';
import 'api_client.dart';
import 'session.dart';

class LoginResult {
  const LoginResult({required this.tokens, required this.displayName, required this.role});
  final TokenPair tokens;
  final String displayName;
  final String role;
}

class InitResult {
  const InitResult({required this.status, required this.received, required this.missing});
  final String status;
  final List<int> received;
  final List<int> missing;
}

/// What the app sends to POST /recordings/init.
class InitRequest {
  const InitRequest({
    required this.recordingId,
    required this.mimeType,
    required this.fileSize,
    required this.totalChunks,
    required this.sha256,
    required this.direction,
    required this.startTime,
    required this.durationSec,
    this.phoneNumber,
    this.contactName,
  });

  final String recordingId;
  final String mimeType;
  final int fileSize;
  final int totalChunks;
  final String sha256;
  final CallDirection direction;
  final DateTime startTime;
  final int durationSec;
  final String? phoneNumber;
  final String? contactName;

  Map<String, Object> toJson() => {
    'recordingId': recordingId,
    'mimeType': mimeType,
    'fileSize': fileSize,
    'totalChunks': totalChunks,
    'sha256': sha256,
    'direction': direction == CallDirection.incoming ? 'INCOMING' : 'OUTGOING',
    'startTime': startTime.toUtc().toIso8601String(),
    'durationSec': durationSec,
    'phoneNumber': ?phoneNumber,
    'contactName': ?contactName,
  };
}

/// Auth endpoints (backend Phase 2).
abstract interface class AuthApi {
  Future<LoginResult> login({
    required String email,
    required String password,
    required String deviceId,
    required String deviceModel,
  });
  Future<void> logout();
}

/// Upload endpoints (backend Phase 3).
abstract interface class UploadApi {
  Future<InitResult> init(InitRequest r);
  Future<void> putChunk(String id, int index, Uint8List bytes, String sha256);
  Future<String> complete(String id);
}

class HttpAuthApi implements AuthApi {
  HttpAuthApi(this._c);
  final ApiClient _c;

  @override
  Future<LoginResult> login({
    required String email,
    required String password,
    required String deviceId,
    required String deviceModel,
  }) => _c.call((dio) async {
    final res = await dio.post<Map<String, dynamic>>(
      '/auth/login',
      data: {
        'email': email,
        'password': password,
        'deviceId': deviceId,
        'deviceModel': deviceModel,
      },
    );
    final j = res.data!;
    final agent = j['agent'] as Map<String, dynamic>;
    return LoginResult(
      tokens: TokenPair.fromJson(j),
      displayName: agent['displayName'] as String,
      role: agent['role'] as String,
    );
  });

  @override
  Future<void> logout() => _c.call((dio) => dio.post<void>('/auth/logout'));
}

class HttpUploadApi implements UploadApi {
  HttpUploadApi(this._c);
  final ApiClient _c;

  @override
  Future<InitResult> init(InitRequest r) => _c.call((dio) async {
    final res = await dio.post<Map<String, dynamic>>('/recordings/init', data: r.toJson());
    final j = res.data!;
    return InitResult(
      status: j['status'] as String,
      received: (j['receivedChunks'] as List).cast<int>(),
      missing: (j['missingChunks'] as List).cast<int>(),
    );
  });

  @override
  Future<void> putChunk(String id, int index, Uint8List bytes, String sha256) => _c.call(
    (dio) => dio.put<void>(
      '/recordings/$id/chunks/$index',
      data: Stream.fromIterable([bytes]),
      options: Options(
        contentType: 'application/octet-stream',
        headers: {'X-Chunk-SHA256': sha256, Headers.contentLengthHeader: bytes.length},
      ),
    ),
  );

  @override
  Future<String> complete(String id) => _c.call((dio) async {
    final res = await dio.post<Map<String, dynamic>>(
      '/recordings/$id/complete',
      data: <String, Object>{},
    );
    return res.data!['status'] as String;
  });
}
