import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../app/services.dart';
import '../../core/platform/native_platform.dart';
import '../../core/util/ids.dart';
import 'recordings_view.dart' show formatDuration, formatWhen;

/// VIEW: the phone recorder's recent call recordings that the app has not picked up
/// (e.g. Record was not pressed). Tapping "Add" encrypts and uploads one, like any other.
class PhoneRecordingsView extends ConsumerStatefulWidget {
  const PhoneRecordingsView({super.key});

  @override
  ConsumerState<PhoneRecordingsView> createState() => _PhoneRecordingsViewState();
}

class _PhoneRecordingsViewState extends ConsumerState<PhoneRecordingsView> {
  late Future<List<PhoneRecording>> _list = _load();
  final Set<int> _busy = {};

  Future<List<PhoneRecording>> _load() => ref.read(servicesProvider).platform.phoneRecordings();

  Future<void> _add(PhoneRecording r) async {
    setState(() => _busy.add(r.id));
    final messenger = ScaffoldMessenger.of(context);
    var ok = false;
    try {
      ok = await ref.read(servicesProvider).platform.importPhoneRecording(r.id);
    } catch (_) {
      ok = false;
    }
    if (!mounted) return;
    messenger.showSnackBar(
      SnackBar(content: Text(ok ? 'Added. It uploads automatically.' : 'Could not add this one.')),
    );
    setState(() {
      _busy.remove(r.id);
      _list = _load();
    });
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Phone recordings')),
      body: FutureBuilder<List<PhoneRecording>>(
        future: _list,
        builder: (context, snap) {
          if (snap.connectionState != ConnectionState.done) {
            return const Center(child: CircularProgressIndicator());
          }
          final items = snap.data ?? const <PhoneRecording>[];
          if (items.isEmpty) {
            return const Padding(
              padding: EdgeInsets.all(32),
              child: Text(
                "No new call recordings from the last 7 days.\n\n"
                "Check that your phone's own call recorder is on: Phone app > Settings > "
                'Call recording > record calls automatically.',
                textAlign: TextAlign.center,
              ),
            );
          }
          return RefreshIndicator(
            onRefresh: () async => setState(() => _list = _load()),
            child: ListView.separated(
              itemCount: items.length,
              separatorBuilder: (_, _) => const Divider(height: 1, indent: 72),
              itemBuilder: (context, i) {
                final r = items[i];
                final busy = _busy.contains(r.id);
                return ListTile(
                  key: Key('phoneRecording${r.id}'),
                  leading: const CircleAvatar(child: Icon(Icons.graphic_eq)),
                  title: Text(r.phoneNumber == null ? 'Unknown number' : maskPhone(r.phoneNumber)),
                  subtitle: Text('${formatWhen(r.savedAt)} · ${formatDuration(r.durationSec)}'),
                  trailing: busy
                      ? const SizedBox.square(
                          dimension: 24,
                          child: CircularProgressIndicator(strokeWidth: 2.5),
                        )
                      : FilledButton.tonal(onPressed: () => _add(r), child: const Text('Add')),
                );
              },
            ),
          );
        },
      ),
    );
  }
}

/// VIEW: why a call was or was not recorded: permissions and the app's recent call
/// events (no numbers). Meant for support: a screenshot shows where it stops.
class RecordingCheckView extends ConsumerStatefulWidget {
  const RecordingCheckView({super.key});

  @override
  ConsumerState<RecordingCheckView> createState() => _RecordingCheckViewState();
}

class _RecordingCheckViewState extends ConsumerState<RecordingCheckView> {
  late Future<RecordingCheck?> _check = ref.read(servicesProvider).platform.recordingCheck();

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    Widget row(bool ok, String title, String fix) => ListTile(
      leading: Icon(
        ok ? Icons.check_circle : Icons.error,
        color: ok ? Colors.green : theme.colorScheme.error,
      ),
      title: Text(title),
      subtitle: ok ? null : Text(fix),
    );

    return Scaffold(
      appBar: AppBar(
        title: const Text('Recording check'),
        actions: [
          IconButton(
            tooltip: 'Refresh',
            icon: const Icon(Icons.refresh),
            onPressed: () =>
                setState(() => _check = ref.read(servicesProvider).platform.recordingCheck()),
          ),
        ],
      ),
      body: FutureBuilder<RecordingCheck?>(
        future: _check,
        builder: (context, snap) {
          if (snap.connectionState != ConnectionState.done) {
            return const Center(child: CircularProgressIndicator());
          }
          final c = snap.data;
          if (c == null) {
            return const Center(child: Text('Nothing to check on this device.'));
          }
          const settings = 'Settings > Apps > Call Recorder > Permissions';
          return ListView(
            children: [
              row(c.phoneState, 'Phone calls', 'Allow "Phone" in $settings.'),
              row(c.callLog, 'Call log (caller number)', 'Allow "Call logs" in $settings.'),
              row(
                c.audioFiles,
                'Call recordings (audio files)',
                'Allow "Music and audio" in $settings.',
              ),
              row(
                c.overlay,
                'Record button over the call screen',
                'Allow "Display over other apps" for Call Recorder.',
              ),
              row(
                c.notifications,
                'Call pop-ups (notifications)',
                'Allow "Notifications" in Settings > Apps > Call Recorder.',
              ),
              row(
                c.battery,
                'Runs in the background (battery)',
                'Settings > Apps > Call Recorder > Battery > No restrictions '
                    '(and allow Auto-start if your phone has it).',
              ),
              row(
                c.recorderFiles > 0,
                "Phone's call recorder (${c.recorderFiles} recordings in 7 days)",
                "Turn on your phone's automatic call recording: Phone app > Settings > Call recording.",
              ),
              if (c.waiting > 0)
                ListTile(
                  leading: const Icon(Icons.hourglass_top),
                  title: Text('${c.waiting} recorded call(s) waiting for the file'),
                ),
              const Divider(),
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 8, 16, 4),
                child: Text('Last call events', style: theme.textTheme.titleSmall),
              ),
              if (c.events.isEmpty)
                const Padding(
                  padding: EdgeInsets.all(16),
                  child: Text(
                    'No calls seen yet. If you made calls, the phone may be blocking the app '
                    'in the background: allow Auto-start / no battery restriction for Call Recorder.',
                  ),
                ),
              for (final e in c.events.reversed)
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 2),
                  child: Text(e, style: theme.textTheme.bodySmall),
                ),
              const SizedBox(height: 24),
            ],
          );
        },
      ),
    );
  }
}
