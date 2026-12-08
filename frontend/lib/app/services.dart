import 'dart:async';

import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:flutter/foundation.dart' show kIsWeb;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:path/path.dart' as p;
import 'package:path_provider/path_provider.dart';

import '../core/api/api_client.dart';
import '../core/api/backend_api.dart';
import '../core/api/session.dart';
import '../core/audio/playback.dart';
import '../core/config/app_config.dart';
import '../core/constants.dart';
import '../core/crypto/file_cipher.dart';
import '../core/platform/native_platform.dart';
import '../core/storage/local_files.dart';
import '../core/storage/vault.dart';
import '../core/sync/capture_service.dart';
import '../core/sync/sync_engine.dart';
import '../core/util/ids.dart';
import '../features/recordings/recording_repository.dart';

/// Everything the app needs, created once at startup (see bootstrap.dart).
/// Tests build it with fakes via [AppServices.create]'s optional parameters.
class AppServices {
  AppServices._({
    required this.config,
    required this.platform,
    required this.vault,
    required this.session,
    required this.offline,
    required this.authApi,
    required this.uploadApi,
    required this.profileApi,
    required this.myRecordingsApi,
    required this.newPlayback,
    required this.recordings,
    required this.cipher,
    required this.capture,
    required this.sync,
    required this.cacheDir,
    required this.deviceId,
    required this.deviceModel,
    this.apiClient,
    this.watchConnectivity = true,
  });

  final AppConfig config;
  final NativePlatform platform;
  final Vault vault;
  final Session session;
  final OfflineSwitch offline;
  final ApiClient? apiClient;
  final AuthApi authApi;
  final UploadApi uploadApi;
  final ProfileApi profileApi;
  final MyRecordingsApi myRecordingsApi;

  /// Creates an audio player (tests pass a fake: no audio plugin there).
  final Playback Function() newPlayback;
  final RecordingRepository recordings;
  final FileCipher cipher;
  final CaptureService capture;
  final SyncEngine sync;
  final String cacheDir;
  String deviceId;
  final String deviceModel;

  /// Off in unit tests (no platform plugins there).
  final bool watchConnectivity;

  Timer? _timer;
  StreamSubscription<List<ConnectivityResult>>? _connectivity;

  static Future<AppServices> create({
    required AppConfig config,
    required NativePlatform platform,
    Vault? vault,
    String? baseDir,
    AuthApi? authApi,
    UploadApi? uploadApi,
    ProfileApi? profileApi,
    MyRecordingsApi? myRecordingsApi,
    Playback Function()? newPlayback,
    bool watchConnectivity = true,
  }) async {
    final v = vault ?? const SecureVault();
    // Browser test mode: an in-memory folder (no file system in the browser).
    final root =
        baseDir ??
        (kIsWeb ? '/callsync' : p.join((await getApplicationSupportDirectory()).path, 'callsync'));
    await localFiles.createDir(root);
    final cacheDir = p.join(root, 'recordings');

    var deviceId = await v.read(VaultKeys.deviceId);
    if (deviceId == null) {
      deviceId = uuidV4();
      await v.write(VaultKeys.deviceId, deviceId);
    }
    final repo = await openRecordingRepository(root, await secretBytes(v, VaultKeys.dbKey));
    final cipher = FileCipher(await secretBytes(v, VaultKeys.fileKey));
    final session = Session(v);
    final offline = OfflineSwitch();
    ApiClient? client;
    if (authApi == null || uploadApi == null || profileApi == null || myRecordingsApi == null) {
      client = ApiClient(config: config, session: session, offline: offline);
    }
    final up = uploadApi ?? HttpUploadApi(client!);
    final sync = SyncEngine(repo: repo, api: up, cipher: cipher);
    final capture = CaptureService(
      platform: platform,
      repo: repo,
      cipher: cipher,
      cacheDir: cacheDir,
      onCaptured: () => unawaited(sync.runOnce()),
    );
    return AppServices._(
      config: config,
      platform: platform,
      vault: v,
      session: session,
      offline: offline,
      apiClient: client,
      authApi: authApi ?? HttpAuthApi(client!),
      uploadApi: up,
      profileApi: profileApi ?? HttpProfileApi(client!),
      myRecordingsApi: myRecordingsApi ?? HttpMyRecordingsApi(client!),
      newPlayback: newPlayback ?? AudioPlayersPlayback.new,
      recordings: repo,
      cipher: cipher,
      capture: capture,
      sync: sync,
      cacheDir: cacheDir,
      deviceId: deviceId,
      deviceModel: await platform.deviceModel(),
      watchConnectivity: watchConnectivity,
    );
  }

  /// Capture new recordings and sync every 30 s and whenever connectivity changes.
  void startBackground() {
    capture.start();
    _timer ??= Timer.periodic(kSyncInterval, (_) => unawaited(sync.runOnce()));
    if (!watchConnectivity) return;
    _connectivity ??= Connectivity().onConnectivityChanged.listen((r) {
      if (!r.contains(ConnectivityResult.none)) unawaited(sync.runOnce());
    });
  }

  /// Try to get a fresh access token from the stored refresh token.
  /// Returns true when signed in (also when offline with a stored session).
  Future<bool> restoreSession() async {
    if (await session.refreshToken() == null) return false;
    final client = apiClient;
    if (client == null) return true;
    await client.refresh();
    return await session.refreshToken() != null;
  }

  /// DEVICE_REVOKED: erase every recording (rows + encrypted files), the session and the
  /// device identity. The database stays (empty, still encrypted) so the app keeps
  /// working; a fresh device id means the phone must be approved again.
  Future<void> wipe() async {
    sync.enabled = false;
    recordings.wipe();
    await localFiles.deleteDir(cacheDir);
    await session.clear();
    deviceId = uuidV4();
    await vault.write(VaultKeys.deviceId, deviceId);
  }

  /// Stop the timer, connectivity listener and capture (sign-out keeps services alive).
  Future<void> stopBackground() async {
    _timer?.cancel();
    _timer = null;
    await _connectivity?.cancel();
    _connectivity = null;
    await capture.stop();
  }

  bool _disposed = false;

  Future<void> dispose() async {
    if (_disposed) return;
    _disposed = true;
    await stopBackground();
    await recordings.dispose();
  }
}

/// Provided by bootstrap.dart (and by tests).
final servicesProvider = Provider<AppServices>(
  (ref) => throw UnimplementedError('servicesProvider must be overridden'),
);
