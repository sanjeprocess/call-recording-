import 'dart:io';
import 'dart:typed_data';

import 'package:call_sync_app/app/services.dart';
import 'package:call_sync_app/core/api/api_exception.dart';
import 'package:call_sync_app/core/api/backend_api.dart';
import 'package:call_sync_app/core/api/session.dart';
import 'package:call_sync_app/core/config/app_config.dart';
import 'package:call_sync_app/core/constants.dart';
import 'package:call_sync_app/core/crypto/file_cipher.dart';
import 'package:call_sync_app/core/storage/vault.dart';
import 'package:call_sync_app/dev/desktop_test_platform.dart';
import 'package:cryptography/cryptography.dart';

const devConfig = AppConfig(flavor: Flavor.dev, baseUrl: 'https://localhost');

Future<Directory> tempDir() => Directory.systemTemp.createTemp('callsync-test-');

/// In-memory stand-in for the backend auth API.
class FakeAuthApi implements AuthApi {
  /// What the next login returns: 'ok', 'pending', 'revoked', 'wrong', 'network'.
  String next = 'ok';
  int logins = 0;
  final List<String> deviceIds = [];

  @override
  Future<LoginResult> login({
    required String email,
    required String password,
    required String deviceId,
    required String deviceModel,
  }) async {
    logins++;
    deviceIds.add(deviceId);
    return switch (next) {
      'ok' => const LoginResult(
        tokens: TokenPair('access-1', 'refresh-1'),
        displayName: 'Agent A',
        role: 'AGENT',
      ),
      'pending' => throw const ApiException(
        kind: ApiErrorKind.server,
        status: 403,
        code: 'DEVICE_PENDING_APPROVAL',
      ),
      'revoked' => throw const ApiException(
        kind: ApiErrorKind.server,
        status: 403,
        code: 'DEVICE_REVOKED',
        wipe: true,
      ),
      'wrong' => throw const ApiException(
        kind: ApiErrorKind.server,
        status: 401,
        code: 'INVALID_CREDENTIALS',
      ),
      _ => throw const ApiException(kind: ApiErrorKind.network),
    };
  }

  @override
  Future<void> logout() async {}

  /// Accounts created through [signup] (email -> phone numbers).
  final Map<String, List<String>> signups = {};

  @override
  Future<LoginResult> signup({
    required String name,
    required String email,
    required String password,
    required List<String> phoneNumbers,
    required String deviceId,
    required String deviceModel,
  }) async {
    if (signups.containsKey(email)) {
      throw const ApiException(kind: ApiErrorKind.server, status: 409, code: 'EMAIL_TAKEN');
    }
    signups[email] = phoneNumbers;
    deviceIds.add(deviceId);
    if (next == 'pending') {
      throw const ApiException(
        kind: ApiErrorKind.server,
        status: 403,
        code: 'DEVICE_PENDING_APPROVAL',
      );
    }
    return LoginResult(
      tokens: const TokenPair('access-1', 'refresh-1'),
      displayName: name,
      role: 'AGENT',
    );
  }
}

/// In-memory profile API.
class FakeProfileApi implements ProfileApi {
  Uint8List? avatarPng;
  Profile profile = const Profile(
    name: 'Agent A',
    email: 'a@b.com',
    phoneNumbers: ['0771234551'],
    hasAvatar: false,
  );

  @override
  Future<Profile> get() async => profile;

  @override
  Future<Profile> update({String? name, List<String>? phoneNumbers}) async => profile = Profile(
    name: name ?? profile.name,
    email: profile.email,
    phoneNumbers: phoneNumbers ?? profile.phoneNumbers,
    hasAvatar: profile.hasAvatar,
  );

  @override
  Future<void> uploadAvatar(Uint8List png) async => avatarPng = png;

  @override
  Future<Uint8List?> avatar() async => avatarPng;
}

class ServerRecording {
  ServerRecording(this.req);
  final InitRequest req;
  final Map<int, Uint8List> chunks = {};
  String status = 'INIT';
}

/// Behaves like the real upload API: verifies chunk hashes, reports missing chunks and
/// checks the whole-file hash on complete.
class FakeUploadApi implements UploadApi {
  final Map<String, ServerRecording> server = {};
  bool networkDown = false;
  bool storageFull = false;
  int failPutsWith500 = 0;
  int puts = 0;

  /// Simulate the connection dropping once this many chunks have been stored.
  int? networkDropsAfterPuts;

  void _guard() {
    if (networkDown) throw const ApiException(kind: ApiErrorKind.network);
  }

  @override
  Future<InitResult> init(InitRequest r) async {
    _guard();
    if (storageFull) {
      throw const ApiException(
        kind: ApiErrorKind.server,
        status: 507,
        code: 'INSUFFICIENT_STORAGE',
      );
    }
    expect(r.totalChunks == (r.fileSize + kChunkSize - 1) ~/ kChunkSize, 'totalChunks');
    final s = server.putIfAbsent(r.recordingId, () => ServerRecording(r));
    final all = List<int>.generate(r.totalChunks, (i) => i);
    final have = s.status == 'INIT' ? (s.chunks.keys.toList()..sort()) : all;
    return InitResult(
      status: s.status,
      received: have,
      missing: all.where((i) => !have.contains(i)).toList(),
    );
  }

  @override
  Future<void> putChunk(String id, int index, Uint8List bytes, String sha256) async {
    _guard();
    final drop = networkDropsAfterPuts;
    if (drop != null && puts >= drop) throw const ApiException(kind: ApiErrorKind.network);
    puts++;
    if (failPutsWith500 > 0) {
      failPutsWith500--;
      throw const ApiException(kind: ApiErrorKind.server, status: 503);
    }
    expect(await sha256Hex(bytes) == sha256, 'chunk hash');
    server[id]!.chunks[index] = bytes;
  }

  @override
  Future<String> complete(String id) async {
    _guard();
    final s = server[id]!;
    final missing = [
      for (var i = 0; i < s.req.totalChunks; i++)
        if (!s.chunks.containsKey(i)) i,
    ];
    if (missing.isNotEmpty) {
      throw ApiException(
        kind: ApiErrorKind.server,
        status: 409,
        code: 'CHUNKS_MISSING',
        missing: missing,
      );
    }
    final whole = BytesBuilder(copy: false);
    for (var i = 0; i < s.req.totalChunks; i++) {
      whole.add(s.chunks[i]!);
    }
    final bytes = whole.toBytes();
    expect(bytes.length == s.req.fileSize, 'file size');
    expect(await sha256Hex(bytes) == s.req.sha256, 'file hash');
    s.status = 'UPLOADED';
    return s.status;
  }

  Uint8List assembled(String id) {
    final s = server[id]!;
    final b = BytesBuilder(copy: false);
    for (var i = 0; i < s.req.totalChunks; i++) {
      b.add(s.chunks[i]!);
    }
    return b.toBytes();
  }

  static void expect(bool ok, String what) {
    if (!ok) throw StateError('fake server rejected: $what');
  }
}

DesktopTestPlatform testPlatform(String dir) => DesktopTestPlatform(
  tempDir: '$dir/sim',
  loadSample: () => File('assets/dev/sample_call.m4a').readAsBytes(),
);

Future<AppServices> testServices(
  String dir, {
  FakeAuthApi? auth,
  FakeUploadApi? upload,
  FakeProfileApi? profile,
  Vault? vault,
  DesktopTestPlatform? platform,
}) => AppServices.create(
  config: devConfig,
  platform: platform ?? testPlatform(dir),
  vault: vault ?? MemoryVault(),
  baseDir: dir,
  authApi: auth ?? FakeAuthApi(),
  uploadApi: upload ?? FakeUploadApi(),
  profileApi: profile ?? FakeProfileApi(),
  watchConnectivity: false,
);

Future<String> sha256Of(List<int> bytes) async =>
    (await Sha256().hash(bytes)).bytes.map((b) => b.toRadixString(16).padLeft(2, '0')).join();

DesktopTestPlatform testPlatformOf(AppServices s) => s.platform as DesktopTestPlatform;
