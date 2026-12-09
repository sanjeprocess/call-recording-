import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../app/theme.dart';
import '../../core/api/backend_api.dart';
import '../../core/platform/native_platform.dart';
import '../../core/util/ids.dart';
import 'phone_recordings_view.dart';
import 'recording.dart';
import 'recording_player.dart';
import 'recordings_controller.dart';

/// VIEW: recorded calls with their upload status. Pull down to sync now.
class RecordingsView extends ConsumerWidget {
  const RecordingsView({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final local = ref.watch(recordingsControllerProvider);
    // Recordings already on the server that are no longer in this phone's list
    // (e.g. after reinstalling or signing in on a new phone).
    final localIds = {for (final r in local) r.id};
    final server = (ref.watch(serverRecordingsProvider).value ?? const <ServerRecording>[]).where(
      (r) => !localIds.contains(r.id),
    );
    final items = <Object>[...local, ...server]..sort((a, b) => _startOf(b).compareTo(_startOf(a)));
    final saving = ref.watch(savingCountProvider).value ?? 0;
    final controller = ref.read(recordingsControllerProvider.notifier);
    final list = RefreshIndicator(
      onRefresh: controller.syncNow,
      child: items.isEmpty && saving == 0
          ? ListView(
              physics: const AlwaysScrollableScrollPhysics(),
              children: const [SizedBox(height: 120), _Empty()],
            )
          : ListView.separated(
              physics: const AlwaysScrollableScrollPhysics(),
              padding: const EdgeInsets.symmetric(vertical: 8),
              itemCount: items.length,
              separatorBuilder: (_, _) => const Divider(height: 1, indent: 72),
              itemBuilder: (context, i) => switch (items[i]) {
                final LocalRecording r => _RecordingTile(r),
                final ServerRecording r => _ServerTile(r),
                _ => const SizedBox.shrink(),
              },
            ),
    );
    if (saving == 0) return list;
    // Shown the moment a call ends, while the recording is encrypted in the background.
    return Column(
      children: [
        const ListTile(
          key: Key('savingRecording'),
          leading: SizedBox.square(
            dimension: 24,
            child: CircularProgressIndicator(strokeWidth: 2.5),
          ),
          title: Text('Saving recording…'),
          subtitle: Text('Encrypting on this phone'),
        ),
        const Divider(height: 1),
        Expanded(child: list),
      ],
    );
  }
}

DateTime _startOf(Object r) => switch (r) {
  final LocalRecording x => x.startTime,
  final ServerRecording x => x.startTime ?? x.uploadedAt ?? DateTime(2000),
  _ => DateTime(2000),
};

class _Empty extends StatelessWidget {
  const _Empty();
  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 32),
      child: Column(
        children: [
          Icon(Icons.mic_none_rounded, size: 64, color: theme.colorScheme.outline),
          const SizedBox(height: 12),
          Text('No recorded calls yet', style: theme.textTheme.titleMedium),
          const SizedBox(height: 8),
          const Text(
            'Calls you make from the Dialer tab, and incoming calls you choose to record, appear here and upload automatically.',
            textAlign: TextAlign.center,
          ),
          const SizedBox(height: 16),
          FilledButton.tonalIcon(
            key: const Key('emptyAddPhoneRecordings'),
            icon: const Icon(Icons.library_add_outlined),
            label: const Text('Add from phone recordings'),
            onPressed: () =>
                Navigator.of(context)
                    .push(MaterialPageRoute<void>(builder: (_) => const PhoneRecordingsView())),
          ),
          TextButton(
            onPressed: () =>
                Navigator.of(context)
                    .push(MaterialPageRoute<void>(builder: (_) => const RecordingCheckView())),
            child: const Text('Recording check'),
          ),
        ],
      ),
    );
  }
}

String formatDuration(int sec) {
  final m = sec ~/ 60;
  final s = sec % 60;
  return '$m:${s.toString().padLeft(2, '0')}';
}

String formatWhen(DateTime t) {
  final now = DateTime.now();
  final hh = t.hour.toString().padLeft(2, '0');
  final mm = t.minute.toString().padLeft(2, '0');
  if (t.year == now.year && t.month == now.month && t.day == now.day) return 'Today $hh:$mm';
  return '${t.day}/${t.month}/${t.year} $hh:$mm';
}

class _RecordingTile extends ConsumerWidget {
  const _RecordingTile(this.r);
  final LocalRecording r;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final incoming = r.direction == CallDirection.incoming;
    return ListTile(
      key: Key('rec_${r.id}'),
      leading: CircleAvatar(child: Icon(incoming ? Icons.call_received : Icons.call_made)),
      title: Text(r.contactName ?? maskPhone(r.phoneNumber)),
      subtitle: Text(
        '${r.direction.label}  •  ${formatWhen(r.startTime)}  •  ${formatDuration(r.durationSec)}',
      ),
      trailing: StatusChip(r),
      onTap: () => showModalBottomSheet<void>(
        context: context,
        showDragHandle: true,
        builder: (_) => _Details(r),
      ),
    );
  }
}

/// Upload status in plain words.
class StatusChip extends StatelessWidget {
  const StatusChip(this.r, {super.key});
  final LocalRecording r;

  @override
  Widget build(BuildContext context) {
    final (text, color, icon) = switch (r.status) {
      SyncStatus.uploaded => ('Uploaded', AcornColors.success, Icons.cloud_done_outlined),
      SyncStatus.failed => ('Failed', Theme.of(context).colorScheme.error, Icons.error_outline),
      SyncStatus.uploading => (
        'Uploading ${(r.progress * 100).round()}%',
        AcornColors.primary,
        Icons.cloud_upload_outlined,
      ),
      SyncStatus.queued when r.lastError == 'Waiting for network' => (
        'Waiting for network',
        AcornColors.warning,
        Icons.wifi_off,
      ),
      SyncStatus.queued when r.lastError?.startsWith('Server storage full') ?? false => (
        'Server full, retrying',
        AcornColors.warning,
        Icons.storage,
      ),
      SyncStatus.queued => ('Queued', Theme.of(context).colorScheme.outline, Icons.schedule),
    };
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Icon(icon, size: 16, color: color),
        const SizedBox(width: 4),
        Text(
          text,
          style: TextStyle(color: color, fontWeight: FontWeight.w600, fontSize: 13),
        ),
      ],
    );
  }
}

class _Details extends ConsumerWidget {
  const _Details(this.r);
  final LocalRecording r;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    // Re-read so progress updates live while the sheet is open.
    final live =
        ref.watch(recordingsControllerProvider).where((x) => x.id == r.id).firstOrNull ?? r;
    final theme = Theme.of(context);
    Widget row(String k, String v) => Padding(
      padding: const EdgeInsets.symmetric(vertical: 6),
      child: Row(
        children: [
          SizedBox(
            width: 110,
            child: Text(k, style: TextStyle(color: theme.colorScheme.onSurfaceVariant)),
          ),
          Expanded(child: Text(v)),
        ],
      ),
    );
    return Padding(
      padding: const EdgeInsets.fromLTRB(24, 0, 24, 32),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(live.contactName ?? maskPhone(live.phoneNumber), style: theme.textTheme.titleLarge),
          const SizedBox(height: 12),
          row('Type', live.direction.label),
          row('When', formatWhen(live.startTime)),
          row('Duration', formatDuration(live.durationSec)),
          row('Size', '${(live.size / 1024 / 1024).toStringAsFixed(2)} MB'),
          row('Status', ''),
          Align(alignment: Alignment.centerLeft, child: StatusChip(live)),
          if (live.status == SyncStatus.uploading || live.status == SyncStatus.queued) ...[
            const SizedBox(height: 12),
            LinearProgressIndicator(value: live.progress),
            const SizedBox(height: 4),
            Text(
              '${live.uploadedChunks} of ${live.totalChunks} parts uploaded',
              style: theme.textTheme.bodySmall,
            ),
          ],
          if (live.lastError != null && live.status != SyncStatus.uploaded) ...[
            const SizedBox(height: 12),
            Text(live.lastError!, style: TextStyle(color: theme.colorScheme.error)),
          ],
          if (live.status == SyncStatus.failed) ...[
            const SizedBox(height: 16),
            FilledButton.icon(
              onPressed: () {
                ref.read(recordingsControllerProvider.notifier).retry(live.id);
                Navigator.of(context).pop();
              },
              icon: const Icon(Icons.refresh),
              label: const Text('Retry upload'),
            ),
          ],
          if (live.status == SyncStatus.uploaded) ...[
            const SizedBox(height: 16),
            RecordingPlayer(id: live.id, mimeType: live.mimeType),
          ],
          const SizedBox(height: 8),
          Text(
            live.status == SyncStatus.uploaded
                ? 'Stored securely on the server. The copy on this device was deleted.'
                : 'Encrypted on this device until it is uploaded.',
            style: theme.textTheme.bodySmall,
          ),
        ],
      ),
    );
  }
}

/// A recording that exists only on the server (not in this phone's list).
class _ServerTile extends StatelessWidget {
  const _ServerTile(this.r);
  final ServerRecording r;

  @override
  Widget build(BuildContext context) {
    final incoming = r.direction == CallDirection.incoming;
    final when = r.startTime ?? r.uploadedAt;
    return ListTile(
      key: Key('srv_${r.id}'),
      leading: CircleAvatar(child: Icon(incoming ? Icons.call_received : Icons.call_made)),
      title: Text(r.contactName ?? r.phoneMasked ?? 'Unknown number'),
      subtitle: Text(
        [
          r.direction.label,
          if (when != null) formatWhen(when),
          formatDuration(r.durationSec),
        ].join('  •  '),
      ),
      trailing: const Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(Icons.cloud_done_outlined, size: 16, color: AcornColors.success),
          SizedBox(width: 4),
          Text(
            'Uploaded',
            style: TextStyle(color: AcornColors.success, fontWeight: FontWeight.w600, fontSize: 13),
          ),
        ],
      ),
      onTap: () => showModalBottomSheet<void>(
        context: context,
        showDragHandle: true,
        builder: (_) => _ServerDetails(r),
      ),
    );
  }
}

class _ServerDetails extends StatelessWidget {
  const _ServerDetails(this.r);
  final ServerRecording r;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final when = r.startTime ?? r.uploadedAt;
    Widget row(String k, String v) => Padding(
      padding: const EdgeInsets.symmetric(vertical: 6),
      child: Row(
        children: [
          SizedBox(
            width: 110,
            child: Text(k, style: TextStyle(color: theme.colorScheme.onSurfaceVariant)),
          ),
          Expanded(child: Text(v)),
        ],
      ),
    );
    return Padding(
      padding: const EdgeInsets.fromLTRB(24, 0, 24, 32),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            r.contactName ?? r.phoneMasked ?? 'Unknown number',
            style: theme.textTheme.titleLarge,
          ),
          const SizedBox(height: 12),
          row('Type', r.direction.label),
          if (when != null) row('When', formatWhen(when)),
          row('Duration', formatDuration(r.durationSec)),
          row('Size', '${(r.fileSize / 1024 / 1024).toStringAsFixed(2)} MB'),
          const SizedBox(height: 16),
          RecordingPlayer(id: r.id, mimeType: r.mimeType),
          const SizedBox(height: 8),
          Text(
            'Stored securely on the server. Only you can play your recordings.',
            style: theme.textTheme.bodySmall,
          ),
        ],
      ),
    );
  }
}
