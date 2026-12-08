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

  /// Self sign-up (always an agent). Same result as [login]; may also throw
  /// DEVICE_PENDING_APPROVAL, EMAIL_TAKEN or SIGNUP_DISABLED.
  Future<LoginResult> signup({
    required String name,
    required String email,
    required String password,
    required List<String> phoneNumbers,
    required String deviceId,
    required String deviceModel,
  });
}

/// The signed-in user's profile.
class Profile {
  const Profile({
    required this.name,
    required this.email,
    required this.phoneNumbers,
    required this.hasAvatar,
  });
  final String name;
  final String email;
  final List<String> phoneNumbers;
  final bool hasAvatar;

  static Profile fromJson(Map<String, dynamic> j) => Profile(
    name: j['name'] as String,
    email: j['email'] as String,
    phoneNumbers: (j['phoneNumbers'] as List).cast<String>(),
    hasAvatar: j['hasAvatar'] as bool,
  );
}

/// Profile endpoints: name, phone numbers and photo.
abstract interface class ProfileApi {
  Future<Profile> get();
  Future<Profile> update({String? name, List<String>? phoneNumbers});

  /// A small PNG (the app resizes photos to 256 px first).
  Future<void> uploadAvatar(Uint8List png);
  Future<Uint8List?> avatar();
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

  @override
  Future<LoginResult> signup({
    required String name,
    required String email,
    required String password,
    required List<String> phoneNumbers,
    required String deviceId,
    required String deviceModel,
  }) => _c.call((dio) async {
    final res = await dio.post<Map<String, dynamic>>(
      '/auth/signup',
      data: {
        'name': name,
        'email': email,
        'password': password,
        'phoneNumbers': phoneNumbers,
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
}

class HttpProfileApi implements ProfileApi {
  HttpProfileApi(this._c);
  final ApiClient _c;

  @override
  Future<Profile> get() => _c.call((dio) async {
    final res = await dio.get<Map<String, dynamic>>('/me/profile');
    return Profile.fromJson(res.data!);
  });

  @override
  Future<Profile> update({String? name, List<String>? phoneNumbers}) => _c.call((dio) async {
    final res = await dio.patch<Map<String, dynamic>>(
      '/me/profile',
      data: {'name': ?name, 'phoneNumbers': ?phoneNumbers},
    );
    return Profile.fromJson(res.data!);
  });

  @override
  Future<void> uploadAvatar(Uint8List png) => _c.call(
    (dio) => dio.put<void>(
      '/me/avatar',
      data: Stream.fromIterable([png]),
      options: Options(
        contentType: 'image/png',
        headers: {Headers.contentLengthHeader: png.length},
      ),
    ),
  );

  @override
  Future<Uint8List?> avatar() async {
    try {
      final res = await _c.dio.get<List<int>>(
        '/me/avatar',
        options: Options(responseType: ResponseType.bytes),
      );
      return Uint8List.fromList(res.data!);
    } on DioException catch (e) {
      if (e.response?.statusCode == 404) return null;
      rethrow;
    }
  }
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

/// One of my recordings stored on the server.
class ServerRecording {
  const ServerRecording({
    required this.id,
    required this.direction,
    required this.durationSec,
    required this.mimeType,
    required this.fileSize,
    this.phoneMasked,
    this.contactName,
    this.startTime,
    this.uploadedAt,
  });

  final String id;
  final CallDirection direction;
  final String? phoneMasked;
  final String? contactName;
  final DateTime? startTime;
  final int durationSec;
  final String mimeType;
  final int fileSize;
  final DateTime? uploadedAt;

  static ServerRecording fromJson(Map<String, dynamic> j) => ServerRecording(
    id: j['id'] as String,
    direction: j['direction'] == 'INCOMING' ? CallDirection.incoming : CallDirection.outgoing,
    phoneMasked: j['phoneMasked'] as String?,
    contactName: j['contactName'] as String?,
    startTime: j['startTime'] == null ? null : DateTime.parse(j['startTime'] as String).toLocal(),
    durationSec: (j['durationSec'] as int?) ?? 0,
    mimeType: j['mimeType'] as String,
    fileSize: j['fileSize'] as int,
    uploadedAt: j['uploadedAt'] == null
        ? null
        : DateTime.parse(j['uploadedAt'] as String).toLocal(),
  );
}

/// My recordings on the server (only ever the signed-in user's own).
abstract interface class MyRecordingsApi {
  Future<List<ServerRecording>> list();

  /// The decrypted audio, in memory only (never written to the phone).
  Future<Uint8List> audio(String id);
}

class HttpMyRecordingsApi implements MyRecordingsApi {
  HttpMyRecordingsApi(this._c);
  final ApiClient _c;

  @override
  Future<List<ServerRecording>> list() => _c.call((dio) async {
    final res = await dio.get<Map<String, dynamic>>('/me/recordings?pageSize=100');
    return (res.data!['items'] as List)
        .cast<Map<String, dynamic>>()
        .map(ServerRecording.fromJson)
        .toList();
  });

  @override
  Future<Uint8List> audio(String id) => _c.call((dio) async {
    final res = await dio.get<List<int>>(
      '/me/recordings/$id/audio',
      options: Options(responseType: ResponseType.bytes),
    );
    return Uint8List.fromList(res.data!);
  });
}
