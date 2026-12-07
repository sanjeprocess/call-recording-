import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../core/sync/sync_engine.dart';
import '../features/dialer/dialer_view.dart';
import '../features/recordings/recordings_controller.dart';
import '../features/recordings/recordings_view.dart';
import '../features/settings/settings_view.dart';
import 'theme.dart';

/// Signed-in home: Calls | Dialer | Settings, with the live sync status in the app bar.
class HomeShell extends ConsumerStatefulWidget {
  const HomeShell({super.key});

  @override
  ConsumerState<HomeShell> createState() => _HomeShellState();
}

class _HomeShellState extends ConsumerState<HomeShell> {
  int _tab = 0;
  static const _titles = ['Recorded calls', 'Dialer', 'Settings'];

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: Text(_titles[_tab]), actions: const [_SyncChip(), SizedBox(width: 12)]),
      body: IndexedStack(
        index: _tab,
        children: const [RecordingsView(), DialerView(), SettingsView()],
      ),
      bottomNavigationBar: NavigationBar(
        selectedIndex: _tab,
        onDestinationSelected: (i) => setState(() => _tab = i),
        destinations: const [
          NavigationDestination(icon: Icon(Icons.history), label: 'Calls'),
          NavigationDestination(key: Key('tabDialer'), icon: Icon(Icons.dialpad), label: 'Dialer'),
          NavigationDestination(
            key: Key('tabSettings'),
            icon: Icon(Icons.settings_outlined),
            label: 'Settings',
          ),
        ],
      ),
    );
  }
}

class _SyncChip extends ConsumerWidget {
  const _SyncChip();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = ref.watch(syncStateProvider).value ?? const SyncState(SyncPhase.idle);
    final (icon, color) = switch (s.phase) {
      SyncPhase.idle => (Icons.cloud_done_outlined, AcornColors.success),
      SyncPhase.syncing => (Icons.cloud_upload_outlined, AcornColors.primary),
      SyncPhase.waitingForNetwork => (Icons.cloud_off_outlined, AcornColors.warning),
      SyncPhase.serverFull => (Icons.storage, AcornColors.warning),
      SyncPhase.needsLogin => (Icons.lock_outline, AcornColors.warning),
    };
    return Tooltip(
      message: s.label,
      child: Chip(
        key: const Key('syncChip'),
        avatar: Icon(icon, size: 18, color: color),
        label: Text(s.label, style: const TextStyle(fontSize: 12)),
        visualDensity: VisualDensity.compact,
      ),
    );
  }
}
