// End-to-end against the REAL local backend (docker compose, https://localhost).
// Skipped unless CALLSYNC_E2E=1. Needs CALLSYNC_AGENT_EMAIL / _PASSWORD for an AGENT and
// CALLSYNC_ADMIN_EMAIL / _PASSWORD for an ADMIN (created with createUser.js).
//
//   CALLSYNC_E2E=1 ... flutter test test/e2e
import 'dart:io';

import 'package:call_sync_app/app/services.dart';
import 'package:call_sync_app/core/api/api_exception.dart';
import 'package:call_sync_app/core/config/app_config.dart';
import 'package:call_sync_app/core/storage/vault.dart';
import 'package:call_sync_app/features/recordings/recording.dart';
import 'package:dio/dio.dart';
import 'package:dio/io.dart';
import 'package:flutter_test/flutter_test.dart';

import '../helpers.dart';

void main() {
  final env = Platform.environment;
  final enabled = env['CALLSYNC_E2E'] == '1';

  test(
    'login -> pending -> admin approves -> simulated call -> encrypted -> uploaded',
    () async {
      final pem = File('assets/dev/dev_server_cert.pem').readAsStringSync();
      final config = AppConfig(
        flavor: Flavor.dev,
        baseUrl: 'https://localhost',
        trustedCertPem: pem,
      );
      final dir = await tempDir();
      final s = await AppServices.create(
        config: config,
        platform: testPlatform(dir.path),
        vault: MemoryVault(),
        baseDir: dir.path,
        watchConnectivity: false,
      );
      addTearDown(() async {
        await s.dispose();
        await dir.delete(recursive: true);
      });
      final agent = env['CALLSYNC_AGENT_EMAIL']!;
      final agentPw = env['CALLSYNC_AGENT_PASSWORD']!;

      // 1. New device -> pending, no tokens.
      await expectLater(
        s.authApi.login(
          email: agent,
          password: agentPw,
          deviceId: s.deviceId,
          deviceModel: s.deviceModel,
        ),
        throwsA(isA<ApiException>().having((e) => e.code, 'code', 'DEVICE_PENDING_APPROVAL')),
      );

      // 2. Admin approves it through the admin API (same trust: only the dev certificate).
      final admin = Dio(BaseOptions(baseUrl: 'https://localhost'))
        ..httpClientAdapter = IOHttpClientAdapter(
          createHttpClient: () => HttpClient(
            context: SecurityContext(withTrustedRoots: false)
              ..setTrustedCertificatesBytes(pem.codeUnits),
          ),
        );
      final adminLogin = await admin.post<Map<String, dynamic>>(
        '/auth/web/login',
        data: {
          'email': env['CALLSYNC_ADMIN_EMAIL'],
          'password': env['CALLSYNC_ADMIN_PASSWORD'],
          'deviceId': 'e2e-admin-tool',
          'deviceModel': 'E2E test',
        },
      );
      final auth = Options(headers: {'Authorization': 'Bearer ${adminLogin.data!['accessToken']}'});
      final devices = await admin.get<Map<String, dynamic>>(
        '/admin/devices?status=PENDING_APPROVAL&kind=MOBILE&pageSize=100',
        options: auth,
      );
      final row = (devices.data!['items'] as List).cast<Map<String, dynamic>>().firstWhere(
        (d) => d['deviceId'] == s.deviceId,
      );
      await admin.post<void>(
        '/admin/devices/${row['id']}/approve',
        data: <String, Object>{},
        options: auth,
      );

      // 3. Approved -> tokens.
      final login = await s.authApi.login(
        email: agent,
        password: agentPw,
        deviceId: s.deviceId,
        deviceModel: s.deviceModel,
      );
      await s.session.save(login.tokens);

      // 4. A simulated call produces a recording, encrypted into the cache.
      final platform = testPlatformOf(s);
      s.capture.start();
      final inserted = s.recordings.changes.first;
      await platform.placeCall('0771234551');
      await Future<void>.delayed(const Duration(milliseconds: 1200));
      await platform.endCall();
      await inserted.timeout(const Duration(seconds: 20));
      final rec = s.recordings.all().single;
      expect(rec.status, SyncStatus.queued);

      // 5. Offline test switch: nothing leaves the device; the item waits for network.
      s.offline.offline = true;
      s.sync.enabled = true;
      await s.sync.runOnce();
      expect(s.recordings.get(rec.id)!.lastError, 'Waiting for network');

      // 6. Back online -> uploaded; the server has it.
      s.offline.offline = false;
      await s.sync.runOnce();
      final done = s.recordings.get(rec.id)!;
      expect(done.status, SyncStatus.uploaded, reason: done.lastError);
      expect(done.encPath, isNull);

      final listed = await admin.get<Map<String, dynamic>>(
        '/admin/recordings?pageSize=100',
        options: auth,
      );
      final server = (listed.data!['items'] as List).cast<Map<String, dynamic>>().firstWhere(
        (r) => r['id'] == rec.id,
      );
      expect(['UPLOADED', 'SENT_TO_WH24', 'DONE'], contains(server['status']));
      expect(server['phoneMasked'], '07******51');
      expect(server['fileSize'], File('assets/dev/sample_call.m4a').lengthSync());
      // ignore: avoid_print
      print('E2E OK: recording ${rec.id} -> server status ${server['status']}');
    },
    skip: enabled ? false : 'set CALLSYNC_E2E=1 (needs the local backend)',
    timeout: const Timeout(Duration(minutes: 3)),
  );
}
