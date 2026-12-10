import 'dart:async';

import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';

import '../core/platform/native_platform.dart';

/// The real phone, through the Kotlin side in android/app/src/main/kotlin/.../:
///
///  - placeCall: ACTION_CALL through the phone's own dialer. Android 10+ does not let
///    ordinary apps capture call audio; the phone's call recorder records the call (its
///    auto-record setting must be on).
///  - CallReceiver + CallOverlay: a floating Record button over the phone's call screen,
///    even when this app is closed. Calls placed from the app are kept automatically.
///  - callEvents: call state (ringing / active / ended) while the app is running.
///  - recordings: after a kept call ends, RecordingFinder finds the recorder's file and
///    copies it into the app's private cache; CaptureService encrypts it and deletes the copy.
class AndroidNativePlatform with WidgetsBindingObserver implements NativePlatform {
  AndroidNativePlatform({MethodChannel? methods, EventChannel? calls})
    : _methods = methods ?? const MethodChannel('callsync/native'),
      _calls = calls ?? const EventChannel('callsync/calls') {
    WidgetsBinding.instance.addObserver(this);
  }

  final MethodChannel _methods;
  final EventChannel _calls;

  /// The recorder may still be writing the file when the call ends, so look a few times.
  static const collectDelays = [
    Duration.zero,
    Duration(seconds: 3),
    Duration(seconds: 10),
    Duration(seconds: 30),
    Duration(seconds: 90),
  ];

  late final StreamController<CapturedRecording> _found =
      StreamController<CapturedRecording>.broadcast(onListen: collectSoon);
  final List<Timer> _timers = [];
  bool _collecting = false;

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) collectSoon();
  }

  /// Look for new recordings now and a few more times over the next minutes.
  void collectSoon() {
    for (final t in _timers) {
      t.cancel();
    }
    _timers
      ..clear()
      ..addAll(collectDelays.map((d) => Timer(d, () => unawaited(collect()))));
  }

  /// One pass: every recording found is added to [recordings].
  Future<void> collect() async {
    if (_collecting || !_found.hasListener) return;
    _collecting = true;
    try {
      final list = await _methods.invokeListMethod<Object?>('collectRecordings') ?? const [];
      for (final item in list) {
        _found.add(_captured(Map<String, Object?>.from(item! as Map)));
      }
    } catch (_) {
      // Try again on the next call, resume or app start (never crash the timer).
    } finally {
      _collecting = false;
    }
  }

  static CapturedRecording _captured(Map<String, Object?> m) => CapturedRecording(
    path: m['path']! as String,
    mimeType: m['mimeType']! as String,
    direction: m['direction'] == 'incoming' ? CallDirection.incoming : CallDirection.outgoing,
    startTime: DateTime.fromMillisecondsSinceEpoch(m['startMs']! as int),
    durationSec: m['durationSec']! as int,
    phoneNumber: m['number'] as String?,
  );

  @override
  Future<List<PhoneRecording>> phoneRecordings() async {
    final list = await _methods.invokeListMethod<Object?>('phoneRecordings') ?? const [];
    return list.map((item) {
      final m = Map<String, Object?>.from(item! as Map);
      return PhoneRecording(
        id: m['id']! as int,
        savedAt: DateTime.fromMillisecondsSinceEpoch(m['addedMs']! as int),
        durationSec: m['durationSec']! as int,
        phoneNumber: m['number'] as String?,
      );
    }).toList();
  }

  @override
  Future<bool> importPhoneRecording(int id) async {
    final m = await _methods.invokeMapMethod<String, Object?>('importPhoneRecording', {'id': id});
    if (m == null) return false;
    _found.add(_captured(m));
    return true;
  }

  @override
  Future<RecordingCheck?> recordingCheck() async {
    final m = await _methods.invokeMapMethod<String, Object?>('recordingCheck');
    if (m == null || m.isEmpty) return null;
    return RecordingCheck(
      phoneState: m['phoneState'] == true,
      callLog: m['callLog'] == true,
      audioFiles: m['audioFiles'] == true,
      overlay: m['overlay'] == true,
      battery: m['battery'] == true,
      notifications: m['notifications'] != false,
      recorderFiles: (m['recorderFiles'] as int?) ?? 0,
      waiting: (m['waiting'] as int?) ?? 0,
      events: [for (final e in (m['events'] as List?) ?? const []) e.toString()],
    );
  }

  @override
  Future<void> setSignedIn(bool signedIn) =>
      _methods.invokeMethod<void>('setSignedIn', {'on': signedIn});

  @override
  Future<String> deviceModel() async =>
      (await _methods.invokeMethod<String>('deviceModel')) ?? 'Android phone';

  @override
  Future<void> placeCall(String number) =>
      _methods.invokeMethod<void>('placeCall', {'number': number});

  /// Marks the current call to be kept (same as the floating Record button).
  @override
  Future<void> startRecording() => _methods.invokeMethod<void>('keepRecording');

  @override
  bool get canEndCall => false;

  @override
  Future<void> endCall() async {}

  @override
  Stream<CallEvent> get callEvents => _calls.receiveBroadcastStream().map((dynamic e) {
    final m = Map<String, Object?>.from(e as Map);
    final phase = CallPhase.values.byName(m['phase']! as String);
    if (phase == CallPhase.ended) collectSoon();
    return CallEvent(
      phase: phase,
      direction: m['direction'] == 'incoming' ? CallDirection.incoming : CallDirection.outgoing,
      number: m['number'] as String?,
      at: DateTime.fromMillisecondsSinceEpoch(m['at']! as int),
    );
  });

  @override
  Stream<CapturedRecording> get recordings => _found.stream;

  @override
  Future<PermissionState> permissions() async =>
      (await _methods.invokeMethod<bool>('hasPermissions') ?? false)
      ? PermissionState.granted
      : PermissionState.denied;

  /// Android's permission prompts, then the "Display over other apps" settings page.
  @override
  Future<PermissionState> requestPermissions() async =>
      (await _methods.invokeMethod<bool>('requestPermissions') ?? false)
      ? PermissionState.granted
      : PermissionState.denied;
}
