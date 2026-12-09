import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import 'router.dart';
import 'theme.dart';

/// Dev builds may wrap the whole app (the laptop "phone view"); null in prod.
final appWrapperProvider = Provider<Widget Function(Widget)?>((ref) => null);

class CallSyncApp extends ConsumerWidget {
  const CallSyncApp({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final wrap = ref.watch(appWrapperProvider);
    return MaterialApp.router(
      builder: wrap == null ? null : (context, child) => wrap(child ?? const SizedBox.shrink()),
      title: 'Call Recorder',
      debugShowCheckedModeBanner: false,
      theme: buildTheme(Brightness.light),
      darkTheme: buildTheme(Brightness.dark),
      routerConfig: ref.watch(routerProvider),
    );
  }
}
