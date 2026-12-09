import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../app/services.dart';
import '../auth/auth_controller.dart';
import '../recordings/phone_recordings_view.dart';
import '../recordings/recordings_controller.dart';

/// Dev builds inject the developer section here; null in prod.
final devToolsProvider = Provider<Widget Function(BuildContext)?>((ref) => null);

/// VIEW: account, sync and (dev builds only) developer tools.
class SettingsView extends ConsumerWidget {
  const SettingsView({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final services = ref.watch(servicesProvider);
    final auth = ref.watch(authControllerProvider);
    final sync = ref.watch(syncStateProvider).value;
    final name = auth is SignedIn ? auth.displayName : '';

    return ListView(
      children: [
        ListTile(
          leading: const CircleAvatar(child: Icon(Icons.person)),
          title: Text(name.isEmpty ? 'Signed in' : name),
          subtitle: Text(services.deviceModel),
        ),
        const Divider(),
        ListTile(
          leading: const Icon(Icons.cloud_sync_outlined),
          title: const Text('Upload status'),
          subtitle: Text(sync?.label ?? 'Up to date'),
          trailing: TextButton(
            onPressed: () => ref.read(recordingsControllerProvider.notifier).syncNow(),
            child: const Text('Sync now'),
          ),
        ),
        ListTile(
          key: const Key('addPhoneRecordings'),
          leading: const Icon(Icons.library_add_outlined),
          title: const Text('Add from phone recordings'),
          subtitle: const Text("Calls your phone recorded that aren't in the app yet"),
          onTap: () =>
              Navigator.of(context)
                  .push(MaterialPageRoute<void>(builder: (_) => const PhoneRecordingsView())),
        ),
        ListTile(
          key: const Key('recordingCheck'),
          leading: const Icon(Icons.fact_check_outlined),
          title: const Text('Recording check'),
          subtitle: const Text('Why a call was or was not recorded'),
          onTap: () =>
              Navigator.of(context)
                  .push(MaterialPageRoute<void>(builder: (_) => const RecordingCheckView())),
        ),
        const ListTile(
          leading: Icon(Icons.lock_outline),
          title: Text('Privacy'),
          subtitle: Text('Recordings are encrypted on this phone and deleted after upload.'),
        ),
        // Developer tools exist only in dev builds (injected by main_dev.dart).
        ?ref.watch(devToolsProvider)?.call(context),
        const Divider(),
        ListTile(
          leading: const Icon(Icons.logout),
          title: const Text('Sign out'),
          onTap: () => ref.read(authControllerProvider.notifier).logout(),
        ),
      ],
    );
  }
}
