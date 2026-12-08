import 'dart:io';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';
import 'package:path/path.dart' as p;
import 'package:path_provider/path_provider.dart';

import 'app/bootstrap.dart';
import 'core/config/app_config.dart';
import 'dev/desktop_test_platform.dart';
import 'dev/dev_tools.dart';
import 'dev/phone_frame.dart';
import 'platform_android/android_native_platform.dart';

/// DEV entry point: Android (dev flavor) and the Windows test mode.
///
///   flutter run -d windows -t lib/main_dev.dart
///   `flutter run -d ANDROID_ID --flavor dev -t lib/main_dev.dart`
///   `    --dart-define=API_BASE_URL=https://LAPTOP_LAN_IP`
///
/// Talks to the local backend (docker compose) and trusts ONLY its dev certificate.
Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final config = AppConfig(
    flavor: Flavor.dev,
    baseUrl: const String.fromEnvironment('API_BASE_URL', defaultValue: 'https://localhost'),
    trustedCertPem: await rootBundle.loadString('assets/dev/dev_server_cert.pem'),
  );
  if (Platform.isAndroid) {
    await bootstrap(config, AndroidNativePlatform());
    return;
  }
  final tmp = p.join((await getTemporaryDirectory()).path, 'callsync-sim');
  final desktop = DesktopTestPlatform(
    tempDir: tmp,
    loadSample: () async =>
        (await rootBundle.load('assets/dev/sample_call.m4a')).buffer.asUint8List(),
  );
  await bootstrap(
    config,
    desktop,
    devTools: (_) => DeveloperSection(desktop),
    // Laptop "phone view": the app at a real phone size. Off: --dart-define=PHONE_VIEW=false
    wrapApp: const bool.fromEnvironment('PHONE_VIEW', defaultValue: true)
        ? (child) => PhoneFrame(child: child)
        : null,
  );
}
