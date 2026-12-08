import 'dart:async';
import 'dart:typed_data';

import 'package:audioplayers/audioplayers.dart';

/// Plays a recording from memory (the decrypted audio is never written to disk).
abstract interface class Playback {
  Future<void> playBytes(Uint8List bytes, String mimeType);
  Future<void> pause();
  Future<void> resume();
  Future<void> seek(Duration to);
  Stream<Duration> get position;
  Stream<Duration> get duration;
  Stream<bool> get playing;
  Future<void> dispose();
}

class AudioPlayersPlayback implements Playback {
  final AudioPlayer _p = AudioPlayer();

  @override
  Future<void> playBytes(Uint8List bytes, String mimeType) =>
      _p.play(BytesSource(bytes, mimeType: mimeType));

  @override
  Future<void> pause() => _p.pause();

  @override
  Future<void> resume() => _p.resume();

  @override
  Future<void> seek(Duration to) => _p.seek(to);

  @override
  Stream<Duration> get position => _p.onPositionChanged;

  @override
  Stream<Duration> get duration => _p.onDurationChanged;

  @override
  Stream<bool> get playing => _p.onPlayerStateChanged.map((s) => s == PlayerState.playing);

  @override
  Future<void> dispose() => _p.dispose();
}
