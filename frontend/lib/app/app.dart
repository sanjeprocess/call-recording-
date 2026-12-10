import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../features/auth/auth_controller.dart';
import 'router.dart';
import 'services.dart';
import 'theme.dart';

/// Dev builds may wrap the whole app (the laptop "phone view"); null in prod.
final appWrapperProvider = Provider<Widget Function(Widget)?>((ref) => null);

class CallSyncApp extends ConsumerWidget {
  const CallSyncApp({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final wrap = ref.watch(appWrapperProvider);
    // Tell the phone whether anyone is signed in: signed out, calls are ignored entirely.
    ref.listen<bool?>(
      authControllerProvider.select(
        (a) => switch (a) {
          SignedIn() => true,
          AuthRestoring() => null,
          _ => false,
        },
      ),
      (_, on) {
        if (on != null) unawaited(ref.read(servicesProvider).platform.setSignedIn(on));
      },
    );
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
