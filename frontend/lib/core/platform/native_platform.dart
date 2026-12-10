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

/// A call recording the phone's own recorder saved that the app has not imported yet
/// (e.g. Record was not pressed). The user can add it by hand.
class PhoneRecording {
  const PhoneRecording({
    required this.id,
    required this.savedAt,
    required this.durationSec,
    this.phoneNumber,
  });

  final int id;
  final DateTime savedAt;
  final int durationSec;
  final String? phoneNumber;
}

/// What the app can see, for the "Recording check" screen. [events] never contain
/// numbers, paths or audio.
class RecordingCheck {
  const RecordingCheck({
    required this.phoneState,
    required this.callLog,
    required this.audioFiles,
    required this.overlay,
    this.battery = true,
    this.notifications = true,
    required this.recorderFiles,
    required this.waiting,
    required this.events,
  });

  final bool phoneState;
  final bool callLog;
  final bool audioFiles;
  final bool overlay;

  /// Allowed to run in the background without battery limits (so calls are not missed).
  final bool battery;

  /// Allowed to post the call pop-ups ("Recording this call", "No recording found").
  final bool notifications;

  /// Call recordings the phone saved in the last 7 days.
  final int recorderFiles;

  /// Kept calls still waiting for their recorder file.
  final int waiting;
  final List<String> events;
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

  /// The phone recorder's recent call recordings not imported yet, newest first.
  Future<List<PhoneRecording>> phoneRecordings();

  /// Imports one of [phoneRecordings]; it then arrives on [recordings] like any other.
  /// False if it is gone or was already imported.
  Future<bool> importPhoneRecording(int id);

  /// Permissions and recent call events, or null where the platform has none.
  Future<RecordingCheck?> recordingCheck();

  /// Signed in or out. Signed out, the phone ignores calls: no Record button, no pop-ups,
  /// nothing kept, and the background service stops.
  Future<void> setSignedIn(bool signedIn);
}
