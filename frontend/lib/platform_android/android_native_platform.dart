import 'package:flutter/services.dart';

import '../core/platform/native_platform.dart';

/// The real phone, through the Kotlin side in android/app/src/main/kotlin/.../MainActivity.kt.
///
///  - placeCall: ACTION_CALL through the phone's own dialer. Android 10+ does not let
///    ordinary apps capture call audio; the system dialer records the call (its
///    auto-record setting must be on), and the watcher picks the file up.
///  - callEvents: TelephonyManager call state (ringing / active / ended).
///  - recordings: recorder-folder watcher + call-log matching (PLAN phase 5; not yet
///    implemented, so this stream is empty for now).
class AndroidNativePlatform implements NativePlatform {
  static const _methods = MethodChannel('callsync/native');
  static const _calls = EventChannel('callsync/calls');

  @override
  Future<String> deviceModel() async =>
      (await _methods.invokeMethod<String>('deviceModel')) ?? 'Android phone';

  @override
  Future<void> placeCall(String number) =>
      _methods.invokeMethod<void>('placeCall', {'number': number});

  /// Marks the current incoming call to be kept: the recorder-folder watcher (PLAN phase 5)
  /// imports recordings of incoming calls only when Record was pressed.
  @override
  Future<void> startRecording() => _methods.invokeMethod<void>('keepRecording');

  @override
  bool get canEndCall => false;

  @override
  Future<void> endCall() async {}

  @override
  Stream<CallEvent> get callEvents => _calls.receiveBroadcastStream().map((dynamic e) {
    final m = Map<String, Object?>.from(e as Map);
    return CallEvent(
      phase: CallPhase.values.byName(m['phase']! as String),
      direction: m['direction'] == 'incoming' ? CallDirection.incoming : CallDirection.outgoing,
      number: m['number'] as String?,
      at: DateTime.fromMillisecondsSinceEpoch(m['at']! as int),
    );
  });

  @override
  Stream<CapturedRecording> get recordings => const Stream.empty();

  @override
  Future<PermissionState> permissions() async =>
      (await _methods.invokeMethod<bool>('hasPermissions') ?? false)
      ? PermissionState.granted
      : PermissionState.denied;

  @override
  Future<PermissionState> requestPermissions() async =>
      (await _methods.invokeMethod<bool>('requestPermissions') ?? false)
      ? PermissionState.granted
      : PermissionState.denied;
}
