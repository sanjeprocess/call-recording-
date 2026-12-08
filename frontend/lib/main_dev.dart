import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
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

/// DEV entry point: Android (dev flavor), the Windows test mode and the browser test mode.
///
///   Windows:  frontend\run-windows.bat
///   Chrome:   frontend\build-web.bat, then https://localhost/app/
///   Android:  `flutter run -d ANDROID_ID --flavor dev -t lib/main_dev.dart`
///             `    --dart-define=API_BASE_URL=https://LAPTOP_LAN_IP`
///
/// Talks to the local backend (docker compose). Native builds trust ONLY its dev
/// certificate; the browser build is served by that backend at /app/ (same origin).
Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  const definedUrl = String.fromEnvironment('API_BASE_URL');
  final config = AppConfig(
    flavor: Flavor.dev,
    // Browser: the page's own origin (the app is served by the backend's nginx).
    baseUrl: definedUrl.isNotEmpty ? definedUrl : (kIsWeb ? Uri.base.origin : 'https://localhost'),
    trustedCertPem: kIsWeb ? null : await rootBundle.loadString('assets/dev/dev_server_cert.pem'),
  );
  if (!kIsWeb && defaultTargetPlatform == TargetPlatform.android) {
    await bootstrap(config, AndroidNativePlatform());
    return;
  }
  final tmp = kIsWeb ? '/sim' : p.join((await getTemporaryDirectory()).path, 'callsync-sim');
  final desktop = DesktopTestPlatform(tempDir: tmp, loadSample: _loadSample);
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

/// The sample call used by simulated calls. Windows: a dev-flavor asset. Browser: web builds
/// have no flavors, so build-web.bat places it next to the app (dev/sample_call.m4a).
Future<Uint8List> _loadSample() async {
  if (!kIsWeb) return (await rootBundle.load('assets/dev/sample_call.m4a')).buffer.asUint8List();
  final res = await Dio().get<List<int>>(
    Uri.base.resolve('dev/sample_call.m4a').toString(),
    options: Options(responseType: ResponseType.bytes),
  );
  return Uint8List.fromList(res.data!);
}
