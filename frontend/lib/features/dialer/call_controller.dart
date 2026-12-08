import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../app/services.dart';
import '../../core/platform/native_platform.dart';
import '../../core/util/ids.dart';

/// CONTROLLER state for the live call screen.
class CallUiState {
  const CallUiState({
    this.phase,
    this.direction,
    this.number,
    this.startedAt,
    this.error,
    this.recordPressed = false,
  });

  /// null = no call.
  final CallPhase? phase;
  final CallDirection? direction;
  final String? number;
  final DateTime? startedAt;
  final String? error;

  /// Incoming calls only: the user pressed Record.
  final bool recordPressed;

  bool get inCall => phase == CallPhase.ringing || phase == CallPhase.active;
  bool get incoming => direction == CallDirection.incoming;

  /// Outgoing calls record automatically; incoming calls once Record is pressed.
  bool get recording => phase == CallPhase.active && (!incoming || recordPressed);

  /// Show the Record button: an incoming call that isn't being recorded yet.
  bool get canStartRecording => inCall && incoming && !recordPressed;
}

/// Places calls and follows call state from the platform (incoming and outgoing).
class CallController extends Notifier<CallUiState> {
  StreamSubscription<CallEvent>? _sub;

  NativePlatform get _platform => ref.read(servicesProvider).platform;

  @override
  CallUiState build() {
    _sub = _platform.callEvents.listen(_onEvent);
    ref.onDispose(() => _sub?.cancel());
    return const CallUiState();
  }

  void _onEvent(CallEvent e) {
    state = switch (e.phase) {
      CallPhase.ended => const CallUiState(),
      _ => CallUiState(
        phase: e.phase,
        direction: e.direction,
        number: e.number ?? state.number,
        startedAt: e.phase == CallPhase.active
            ? (state.phase == CallPhase.active ? state.startedAt : e.at)
            : null,
        recordPressed: state.recordPressed,
      ),
    };
  }

  /// Returns an error message, or null when the call was started.
  Future<String?> call(String input) async {
    final number = normalizePhone(input);
    if (number == null) return 'Enter a valid phone number';
    if (state.inCall) return 'A call is already in progress';
    try {
      await _platform.placeCall(number);
      return null;
    } catch (e) {
      return 'Could not start the call';
    }
  }

  /// Record button on an incoming call.
  Future<void> record() async {
    if (!state.canStartRecording) return;
    state = CallUiState(
      phase: state.phase,
      direction: state.direction,
      number: state.number,
      startedAt: state.startedAt,
      recordPressed: true,
    );
    await _platform.startRecording();
  }

  bool get canEndCall => _platform.canEndCall;

  Future<void> endCall() => _platform.endCall();
}

final callControllerProvider = NotifierProvider<CallController, CallUiState>(CallController.new);

/// The number typed on the dialer keypad.
class DialerController extends Notifier<String> {
  @override
  String build() => '';

  void press(String key) {
    if (state.length >= 20) return;
    if (key == '+' && state.isNotEmpty) return;
    state = state + key;
  }

  void backspace() {
    if (state.isNotEmpty) state = state.substring(0, state.length - 1);
  }

  void clear() => state = '';

  void set(String value) => state = value.replaceAll(RegExp(r'[^0-9+]'), '');

  bool get valid => normalizePhone(state) != null;
}

final dialerControllerProvider = NotifierProvider<DialerController, String>(DialerController.new);
