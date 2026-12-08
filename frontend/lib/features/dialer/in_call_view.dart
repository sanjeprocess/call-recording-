import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../app/theme.dart';
import '../../core/platform/native_platform.dart';
import 'call_controller.dart';
import 'waveform.dart';

/// VIEW: the live call. Shown automatically for incoming and outgoing calls.
/// Ringing -> "Connecting…"; active -> red REC badge, sound-wave animation and timer.
class InCallView extends ConsumerStatefulWidget {
  const InCallView({super.key});

  @override
  ConsumerState<InCallView> createState() => _InCallViewState();
}

class _InCallViewState extends ConsumerState<InCallView> {
  Timer? _tick;

  @override
  void initState() {
    super.initState();
    _tick = Timer.periodic(const Duration(seconds: 1), (_) => setState(() {}));
  }

  @override
  void dispose() {
    _tick?.cancel();
    super.dispose();
  }

  static String _clock(Duration d) {
    final m = d.inMinutes.remainder(60).toString().padLeft(2, '0');
    final s = d.inSeconds.remainder(60).toString().padLeft(2, '0');
    return d.inHours > 0 ? '${d.inHours}:$m:$s' : '$m:$s';
  }

  @override
  Widget build(BuildContext context) {
    final call = ref.watch(callControllerProvider);
    final controller = ref.read(callControllerProvider.notifier);
    final theme = Theme.of(context);
    final incoming = call.direction == CallDirection.incoming;
    final elapsed = call.startedAt == null
        ? Duration.zero
        : DateTime.now().difference(call.startedAt!);

    return Scaffold(
      body: SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            children: [
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Chip(
                    avatar: Icon(incoming ? Icons.call_received : Icons.call_made, size: 18),
                    label: Text(
                      incoming ? CallDirection.incoming.label : CallDirection.outgoing.label,
                    ),
                  ),
                  if (call.recording) const RecBadge(color: AcornColors.recording),
                ],
              ),
              const Spacer(),
              CircleAvatar(
                radius: 48,
                backgroundColor: theme.colorScheme.primaryContainer,
                child: Icon(Icons.person, size: 52, color: theme.colorScheme.onPrimaryContainer),
              ),
              const SizedBox(height: 16),
              Text(
                call.number ?? 'Unknown number',
                key: const Key('callNumber'),
                style: theme.textTheme.headlineSmall,
              ),
              const SizedBox(height: 8),
              Text(
                call.phase == CallPhase.active
                    ? _clock(elapsed)
                    : (incoming ? 'Ringing…' : 'Connecting…'),
                key: const Key('callStatus'),
                style: theme.textTheme.titleMedium?.copyWith(
                  color: theme.colorScheme.onSurfaceVariant,
                ),
              ),
              const SizedBox(height: 32),
              RecordingWaveform(active: call.recording, color: AcornColors.recording),
              const SizedBox(height: 12),
              Text(
                switch (call) {
                  _ when call.recording => 'This call is being recorded',
                  _ when call.incoming && call.recordPressed => 'Recording starts when you answer',
                  _ when call.incoming => 'Not recording. Tap Record to record this call.',
                  _ => 'Recording starts when the call connects',
                },
                key: const Key('recordingHint'),
                textAlign: TextAlign.center,
                style: theme.textTheme.bodyMedium,
              ),
              if (call.canStartRecording) ...[
                const SizedBox(height: 20),
                FilledButton.icon(
                  key: const Key('recordButton'),
                  style: FilledButton.styleFrom(
                    backgroundColor: AcornColors.recording,
                    foregroundColor: Colors.white,
                    minimumSize: const Size(200, 52),
                    shape: const StadiumBorder(),
                  ),
                  onPressed: controller.record,
                  icon: const Icon(Icons.fiber_manual_record),
                  label: const Text('Record call'),
                ),
              ],
              const Spacer(),
              if (controller.canEndCall)
                SizedBox(
                  width: 76,
                  height: 76,
                  child: FilledButton(
                    key: const Key('endCall'),
                    style: FilledButton.styleFrom(
                      backgroundColor: AcornColors.recording,
                      shape: const CircleBorder(),
                      padding: EdgeInsets.zero,
                    ),
                    onPressed: controller.endCall,
                    child: const Icon(Icons.call_end, size: 34, color: Colors.white),
                  ),
                )
              else
                Text('Use your phone app to end the call', style: theme.textTheme.bodySmall),
              const SizedBox(height: 16),
            ],
          ),
        ),
      ),
    );
  }
}
