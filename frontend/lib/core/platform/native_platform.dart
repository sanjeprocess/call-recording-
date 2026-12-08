/// The ONLY boundary between shared Dart code and the phone.
///
///  - AndroidNativePlatform (lib/platform_android/): the real phone. Places calls through
///    the system dialer, reports call state, and watches the call-recorder folder.
///  - DesktopTestPlatform (lib/dev/, dev builds only): simulates all of it on Windows.
///
/// Everything else (encryption, local cache, sync, UI) is shared code.
library;

enum CallDirection { incoming, outgoing }

/// How the call agency names the two kinds of calls.
extension CallKind on CallDirection {
  /// Incoming = a customer calling; outgoing = a call placed from the app by the agency.
  String get label => this == CallDirection.incoming ? 'Customer call' : 'Agency call';
}

enum CallPhase { ringing, active, ended }

/// A live call, for the in-call "Recording" screen.
class CallEvent {
  const CallEvent({required this.phase, required this.direction, this.number, required this.at});

  final CallPhase phase;
  final CallDirection direction;
  final String? number;
  final DateTime at;
}

/// A finished call recording found on the device, still PLAINTEXT. The capture service
/// encrypts it into the local cache immediately and then deletes [path] if
/// [deleteSourceAfterImport] is set.
class CapturedRecording {
  const CapturedRecording({
    required this.path,
    required this.mimeType,
    required this.direction,
    required this.startTime,
    required this.durationSec,
    this.phoneNumber,
    this.contactName,
    this.deleteSourceAfterImport = true,
  });

  final String path;
  final String mimeType;
  final CallDirection direction;
  final DateTime startTime;
  final int durationSec;
  final String? phoneNumber;
  final String? contactName;
  final bool deleteSourceAfterImport;
}

enum PermissionState { granted, denied, notNeeded }

abstract interface class NativePlatform {
  /// Human-readable name used as the backend `deviceModel`.
  Future<String> deviceModel();

  /// Start an outgoing call to [number] through the phone's dialer, which records it.
  Future<void> placeCall(String number);

  /// Incoming calls are recorded only when the user presses Record (outgoing calls are
  /// always recorded). Pressing it while ringing records from the moment it is answered.
  Future<void> startRecording();

  /// End the current call, if the platform can (only the simulated one can).
  Future<void> endCall();

  /// Whether [endCall] works on this platform.
  bool get canEndCall;

  /// Live call state (ringing / active / ended).
  Stream<CallEvent> get callEvents;

  /// Recordings found after calls end.
  Stream<CapturedRecording> get recordings;

  Future<PermissionState> permissions();
  Future<PermissionState> requestPermissions();
}
