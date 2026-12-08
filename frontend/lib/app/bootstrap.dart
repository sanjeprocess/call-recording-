import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../core/config/app_config.dart';
import '../core/platform/native_platform.dart';
import '../features/settings/settings_view.dart';
import 'app.dart';
import 'services.dart';

/// Shared start-up for both entry points. [devTools] (dev builds only) adds the
/// developer section to Settings; prod passes nothing.
Future<void> bootstrap(
  AppConfig config,
  NativePlatform platform, {
  Widget Function(BuildContext)? devTools,
  Widget Function(Widget)? wrapApp,
}) async {
  final services = await AppServices.create(config: config, platform: platform);
  runApp(
    ProviderScope(
      overrides: [
        servicesProvider.overrideWithValue(services),
        if (devTools != null) devToolsProvider.overrideWithValue(devTools),
        if (wrapApp != null) appWrapperProvider.overrideWithValue(wrapApp),
      ],
      child: const CallSyncApp(),
    ),
  );
}
