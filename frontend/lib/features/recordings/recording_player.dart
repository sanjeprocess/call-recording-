import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../app/services.dart';
import '../../core/api/api_exception.dart';
import '../../core/audio/playback.dart';

/// VIEW: plays one of MY recordings from the server. The audio is fetched into memory only
/// when Play is pressed, never saved on the phone, and released when the sheet closes.
class RecordingPlayer extends ConsumerStatefulWidget {
  const RecordingPlayer({required this.id, required this.mimeType, super.key});
  final String id;
  final String mimeType;

  @override
  ConsumerState<RecordingPlayer> createState() => _RecordingPlayerState();
}

class _RecordingPlayerState extends ConsumerState<RecordingPlayer> {
  Playback? _player;
  final _subs = <StreamSubscription<Object?>>[];
  bool _loading = false;
  bool _playing = false;
  String? _error;
  Duration _pos = Duration.zero;
  Duration _len = Duration.zero;

  Future<void> _toggle() async {
    final p = _player;
    if (p != null) {
      _playing ? await p.pause() : await p.resume();
      return;
    }
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final s = ref.read(servicesProvider);
      final bytes = await s.myRecordingsApi.audio(widget.id);
      if (!mounted) return;
      final player = _player = s.newPlayback();
      _subs
        ..add(player.position.listen((d) => setState(() => _pos = d)))
        ..add(player.duration.listen((d) => setState(() => _len = d)))
        ..add(player.playing.listen((v) => setState(() => _playing = v)));
      await player.playBytes(bytes, widget.mimeType);
    } on ApiException catch (e) {
      _error = e.status == 410
          ? 'This recording has expired and was deleted.'
          : 'Could not load the recording. Check your connection and try again.';
    } catch (_) {
      _error = 'This recording could not be played.';
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  void dispose() {
    for (final s in _subs) {
      unawaited(s.cancel());
    }
    unawaited(_player?.dispose());
    super.dispose();
  }

  String _fmt(Duration d) => '${d.inMinutes}:${(d.inSeconds % 60).toString().padLeft(2, '0')}';

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final max = _len.inMilliseconds.toDouble();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(
          children: [
            IconButton.filled(
              key: const Key('playRecording'),
              iconSize: 32,
              tooltip: _playing ? 'Pause' : 'Play',
              onPressed: _loading ? null : _toggle,
              icon: _loading
                  ? const SizedBox.square(
                      dimension: 24,
                      child: CircularProgressIndicator(strokeWidth: 2.5),
                    )
                  : Icon(_playing ? Icons.pause_rounded : Icons.play_arrow_rounded),
            ),
            Expanded(
              child: Slider(
                value: max <= 0 ? 0 : _pos.inMilliseconds.clamp(0, max).toDouble(),
                max: max <= 0 ? 1 : max,
                onChanged: max <= 0 || _player == null
                    ? null
                    : (v) => _player!.seek(Duration(milliseconds: v.round())),
              ),
            ),
            Text('${_fmt(_pos)} / ${_fmt(_len)}', style: theme.textTheme.bodySmall),
          ],
        ),
        if (_error != null)
          Padding(
            padding: const EdgeInsets.only(top: 4),
            child: Text(_error!, style: TextStyle(color: theme.colorScheme.error)),
          ),
      ],
    );
  }
}
