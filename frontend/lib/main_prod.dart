import 'package:flutter/foundation.dart';
import 'package:material_ui/material_ui.dart';

import 'app/bootstrap.dart';
import 'core/config/app_config.dart';
import 'platform_android/android_native_platform.dart';

/// PROD entry point: Android only. Must not import anything under lib/dev/ or use the
/// dev certificate (tool/check_prod_build.dart fails the build if it does).
///
///   flutter build apk --flavor prod -t lib/main_prod.dart
///       --dart-define=API_BASE_URL=https://calls.example.com
const String _baseUrl = String.fromEnvironment('API_BASE_URL');

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  if (kIsWeb || defaultTargetPlatform != TargetPlatform.android) {
    throw UnsupportedError('The production app runs on Android only');
  }
  if (!_baseUrl.startsWith('https://')) {
    throw StateError('Build with --dart-define=API_BASE_URL=https://<server>');
  }
  await bootstrap(const AppConfig(flavor: Flavor.prod, baseUrl: _baseUrl), AndroidNativePlatform());
}
