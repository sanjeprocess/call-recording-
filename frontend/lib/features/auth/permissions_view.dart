import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../app/services.dart';
import '../../core/platform/native_platform.dart';

enum PermissionStep { checking, needed, done }

/// CONTROLLER: phone permissions, asked once right after the first sign-in.
class PermissionsController extends Notifier<PermissionStep> {
  // Bumped when new permissions are added, so phones that answered an older version are
  // asked once more (v2: overlay + call recordings; v3: notifications + background use).
  static const _askedKey = 'permissions_asked_v3';

  AppServices get _s => ref.read(servicesProvider);

  @override
  PermissionStep build() {
    unawaited(_check());
    return PermissionStep.checking;
  }

  Future<void> _check() async {
    final asked = await _s.vault.read(_askedKey) != null;
    final now = await _s.platform.permissions();
    if (!ref.mounted) return;
    state = (now == PermissionState.denied && !asked) ? PermissionStep.needed : PermissionStep.done;
  }

  /// "Allow": shows Android's permission prompts.
  Future<void> allow() async {
    await _s.platform.requestPermissions();
    await _finish();
  }

  /// "Not now": the app still works; calls just can't be followed until allowed in Settings.
  Future<void> later() => _finish();

  Future<void> _finish() async {
    await _s.vault.write(_askedKey, '1');
    if (ref.mounted) state = PermissionStep.done;
  }
}

final permissionsControllerProvider = NotifierProvider<PermissionsController, PermissionStep>(
  PermissionsController.new,
);

/// VIEW: explains and requests the phone permissions on first sign-in.
class PermissionsView extends ConsumerWidget {
  const PermissionsView({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final theme = Theme.of(context);
    final controller = ref.read(permissionsControllerProvider.notifier);
    Widget reason(IconData icon, String title, String text) => Padding(
      padding: const EdgeInsets.symmetric(vertical: 8),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(icon, color: theme.colorScheme.primary),
          const SizedBox(width: 14),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(title, style: theme.textTheme.titleSmall),
                Text(text, style: theme.textTheme.bodyMedium),
              ],
            ),
          ),
        ],
      ),
    );

    return Scaffold(
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(24),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 420),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Icon(Icons.phone_in_talk_outlined, size: 64, color: theme.colorScheme.primary),
                  const SizedBox(height: 16),
                  Text(
                    'Allow phone access',
                    textAlign: TextAlign.center,
                    style: theme.textTheme.headlineSmall,
                  ),
                  const SizedBox(height: 16),
                  reason(
                    Icons.dialpad,
                    'Agency calls',
                    'Call customers straight from the app\'s dialer.',
                  ),
                  reason(
                    Icons.call_received,
                    'Customer calls',
                    'The app follows your calls, even when it is closed, and shows a small '
                        '"Recording" badge on the call screen. Next, allow "Display over other apps" and running in the background.',
                  ),
                  reason(
                    Icons.contact_phone_outlined,
                    'Customer number',
                    "The call log gives the caller's number, so each recording shows who called.",
                  ),
                  reason(
                    Icons.graphic_eq,
                    'Call recordings',
                    "Your phone's call recorder makes the audio file; the app picks up every "
                        'call it records and uploads it.',
                  ),
                  reason(
                    Icons.lock_outline,
                    'Private',
                    'Recordings are encrypted on this phone and only you can play yours back.',
                  ),
                  const SizedBox(height: 24),
                  FilledButton(
                    key: const Key('allowPermissions'),
                    onPressed: controller.allow,
                    child: const Text('Allow'),
                  ),
                  const SizedBox(height: 8),
                  TextButton(onPressed: controller.later, child: const Text('Not now')),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
