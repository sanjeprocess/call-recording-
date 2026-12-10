// DEV ONLY. Must never be imported (directly or indirectly) from lib/main_prod.dart;
// tool/check_prod_build.dart enforces this.
import 'dart:async';
import 'dart:typed_data';

import 'package:flutter/foundation.dart' show kIsWeb;
import 'package:path/path.dart' as p;

import '../core/platform/native_platform.dart';
import '../core/storage/local_files.dart';

/// Windows test mode: simulates the phone so the whole app can be tried on a laptop.
///
///  - placeCall / simulateIncoming: ringing -> active, like a real call
///  - endCall: produces a recording "exactly like a real one": the bundled sample call
///    (or a file picked in Settings) copied to a temp file, with the call's number,
///    direction and duration. The capture pipeline then encrypts it into the cache.
class DesktopTestPlatform implements NativePlatform {
  DesktopTestPlatform({required this.tempDir, required this.loadSample});

  final String tempDir;

  /// Loads assets/dev/sample_call.m4a.
  final Future<Uint8List> Function() loadSample;

  /// Optional audio file chosen in Settings > Developer, used for the next calls.
  String? customAudioPath;

  final _calls = StreamController<CallEvent>.broadcast();
  final _recordings = StreamController<CapturedRecording>.broadcast();
  _Call? _active;

  @override
  Future<String> deviceModel() async => kIsWeb ? 'Browser test device' : 'Windows test device';

  @override
  bool get canEndCall => true;

  @override
  Stream<CallEvent> get callEvents => _calls.stream;

  @override
  Stream<CapturedRecording> get recordings => _recordings.stream;

  @override
  Future<void> placeCall(String number) => _start(number, CallDirection.outgoing, ringMs: 600);

  /// Settings > Developer > "Simulate incoming call".
  Future<void> simulateIncoming(String number) =>
      _start(number, CallDirection.incoming, ringMs: 1000);

  Future<void> _start(String number, CallDirection dir, {required int ringMs}) async {
    if (_active != null) throw StateError('a call is already in progress');
    final call = _Call(number, dir);
    _active = call;
    _calls.add(
      CallEvent(phase: CallPhase.ringing, direction: dir, number: number, at: DateTime.now()),
    );
    await Future<void>.delayed(Duration(milliseconds: ringMs));
    if (!identical(_active, call)) return; // ended while ringing
    call.answeredAt = DateTime.now();
    // Outgoing calls record automatically; incoming ones only after Record is pressed.
    if (dir == CallDirection.outgoing || call.recordPressed) call.recordFrom = call.answeredAt;
    _calls.add(
      CallEvent(phase: CallPhase.active, direction: dir, number: number, at: call.answeredAt!),
    );
  }

  @override
  Future<void> startRecording() async {
    final call = _active;
    if (call == null) return;
    call.recordPressed = true;
    if (call.answeredAt != null) call.recordFrom ??= DateTime.now();
  }

  @override
  Future<void> endCall() async {
    final call = _active;
    if (call == null) return;
    _active = null;
    final end = DateTime.now();
    _calls.add(
      CallEvent(phase: CallPhase.ended, direction: call.direction, number: call.number, at: end),
    );
    final from = call.recordFrom;
    if (from == null) return; // never connected, or an incoming call nobody chose to record
    final path = await _writeAudio();
    _recordings.add(
      CapturedRecording(
        path: path,
        mimeType: _mimeFor(path),
        direction: call.direction,
        startTime: from,
        durationSec: end.difference(from).inSeconds.clamp(1, 86400),
        phoneNumber: call.number,
      ),
    );
  }

  /// Always a temp COPY, so importing (which deletes the source) never touches the
  /// user's own file.
  Future<String> _writeAudio() async {
    await localFiles.createDir(tempDir);
    final custom = customAudioPath;
    final ext = custom == null ? '.m4a' : p.extension(custom).toLowerCase();
    final out = p.join(tempDir, 'sim-${DateTime.now().microsecondsSinceEpoch}$ext');
    if (custom != null) {
      await localFiles.copy(custom, out);
    } else {
      await localFiles.writeBytes(out, await loadSample());
    }
    return out;
  }

  static String _mimeFor(String path) => switch (p.extension(path).toLowerCase()) {
    '.mp3' => 'audio/mpeg',
    '.aac' => 'audio/aac',
    '.amr' => 'audio/amr',
    '.ogg' || '.opus' => 'audio/ogg',
    _ => 'audio/mp4',
  };

  /// Extensions the backend accepts (for the file picker).
  static const audioExtensions = ['m4a', 'mp4', 'mp3', 'aac', 'amr', 'ogg'];

  @override
  Future<PermissionState> permissions() async => PermissionState.notNeeded;

  @override
  Future<PermissionState> requestPermissions() async => PermissionState.notNeeded;

  // Simulated calls are always imported, so there is nothing to add by hand.
  @override
  Future<List<PhoneRecording>> phoneRecordings() async => const [];

  @override
  Future<bool> importPhoneRecording(int id) async => false;

  @override
  Future<RecordingCheck?> recordingCheck() async => null;

  /// Signed-in state as last reported (tests check it).
  bool? signedIn;

  @override
  Future<void> setSignedIn(bool signedIn) async => this.signedIn = signedIn;
}

class _Call {
  _Call(this.number, this.direction);
  final String number;
  final CallDirection direction;
  DateTime? answeredAt;

  /// Incoming calls: the user pressed Record.
  bool recordPressed = false;

  /// When recording started (null = not recorded).
  DateTime? recordFrom;
}
