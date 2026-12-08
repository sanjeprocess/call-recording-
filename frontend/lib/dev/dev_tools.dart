// DEV ONLY: developer tools for Settings (offline switch, simulated calls).
// Injected through devToolsProvider by lib/main_dev.dart; never reachable from main_prod.
import 'package:file_picker/file_picker.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../app/services.dart';
import '../core/storage/local_files.dart';
import '../core/util/ids.dart';
import 'desktop_test_platform.dart';

/// DEV ONLY: Offline test switch (blocks every network call).
class OfflineController extends Notifier<bool> {
  @override
  bool build() => ref.read(servicesProvider).offline.offline;

  void set(bool v) {
    final s = ref.read(servicesProvider);
    s.offline.offline = v;
    state = v;
    if (!v) s.sync.runOnce();
  }
}

final offlineControllerProvider = NotifierProvider<OfflineController, bool>(OfflineController.new);

class DeveloperSection extends ConsumerStatefulWidget {
  const DeveloperSection(this.platform, {super.key});
  final DesktopTestPlatform platform;

  @override
  ConsumerState<DeveloperSection> createState() => _DeveloperSectionState();
}

class _DeveloperSectionState extends ConsumerState<DeveloperSection> {
  final _number = TextEditingController(text: '0771234551');

  @override
  void dispose() {
    _number.dispose();
    super.dispose();
  }

  Future<void> _incoming() async {
    final n = normalizePhone(_number.text);
    if (n == null) {
      ScaffoldMessenger.of(context)
          .showSnackBar(const SnackBar(content: Text('Enter a valid number')));
      return;
    }
    await widget.platform.simulateIncoming(n);
  }

  Future<void> _pickAudio() async {
    final files = await FilePicker.pickFiles(
      type: FileType.custom,
      allowedExtensions: DesktopTestPlatform.audioExtensions,
    );
    if (files.isEmpty) return;
    final f = files.single;
    var path = f.path;
    // Browser: no file path, only the bytes. Keep them in the in-memory file store.
    if (path == null) {
      path = '/picked/${f.name}';
      await localFiles.writeBytes(path, await f.readAsBytes());
    }
    final picked = path;
    setState(() => widget.platform.customAudioPath = picked);
  }

  @override
  Widget build(BuildContext context) {
    final offline = ref.watch(offlineControllerProvider);
    final custom = widget.platform.customAudioPath;
    final base = ref.read(servicesProvider).config.baseUrl;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const Divider(),
        const Padding(
          padding: EdgeInsets.fromLTRB(16, 8, 16, 0),
          child: Text('Developer (test mode only)', style: TextStyle(fontWeight: FontWeight.w700)),
        ),
        ListTile(
          leading: const Icon(Icons.dns_outlined),
          title: const Text('Server'),
          subtitle: Text(base),
        ),
        SwitchListTile(
          key: const Key('offlineSwitch'),
          secondary: const Icon(Icons.wifi_off),
          title: const Text('Offline test'),
          subtitle: const Text('Block all network calls to test queue → reconnect → resume'),
          value: offline,
          onChanged: (v) => ref.read(offlineControllerProvider.notifier).set(v),
        ),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
          child: Row(
            children: [
              Expanded(
                child: TextField(
                  controller: _number,
                  keyboardType: TextInputType.phone,
                  decoration: const InputDecoration(labelText: 'Caller number', isDense: true),
                ),
              ),
              const SizedBox(width: 12),
              FilledButton.tonalIcon(
                key: const Key('simulateIncoming'),
                style: FilledButton.styleFrom(minimumSize: const Size(0, 48)),
                onPressed: _incoming,
                icon: const Icon(Icons.call_received),
                label: const Text('Simulate incoming'),
              ),
            ],
          ),
        ),
        ListTile(
          leading: const Icon(Icons.audio_file_outlined),
          title: const Text('Audio used for simulated calls'),
          subtitle: Text(custom ?? 'Built-in sample call'),
          trailing: custom == null
              ? TextButton(onPressed: _pickAudio, child: const Text('Choose file'))
              : TextButton(
                  onPressed: () => setState(() => widget.platform.customAudioPath = null),
                  child: const Text('Use sample'),
                ),
        ),
      ],
    );
  }
}
