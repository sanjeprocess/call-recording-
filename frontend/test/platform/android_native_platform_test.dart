import 'package:call_sync_app/core/platform/native_platform.dart';
import 'package:call_sync_app/platform_android/android_native_platform.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  const channel = MethodChannel('callsync/native-test');
  final messenger = TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;

  late List<Object?> nextBatch;
  late int collectCalls;

  setUp(() {
    collectCalls = 0;
    nextBatch = [];
    messenger.setMockMethodCallHandler(channel, (call) async {
      if (call.method == 'collectRecordings') {
        collectCalls++;
        final b = nextBatch;
        nextBatch = [];
        return b;
      }
      return null;
    });
  });
  tearDown(() => messenger.setMockMethodCallHandler(channel, null));

  test('recordings found by the phone become CapturedRecordings', () async {
    final platform = AndroidNativePlatform(methods: channel);
    final got = <CapturedRecording>[];
    final sub = platform.recordings.listen(got.add);
    nextBatch = [
      {
        'path': '/data/user/0/app/cache/capture/a.m4a',
        'mimeType': 'audio/mp4',
        'direction': 'incoming',
        'startMs': DateTime(2026, 12, 8, 10).millisecondsSinceEpoch,
        'durationSec': 75,
        'number': '0771234551',
      },
    ];
    await platform.collect();
    await Future<void>.delayed(Duration.zero); // stream events arrive one tick later
    expect(collectCalls, greaterThanOrEqualTo(1));
    expect(got, hasLength(1));
    final r = got.single;
    expect(r.direction, CallDirection.incoming);
    expect(r.mimeType, 'audio/mp4');
    expect(r.phoneNumber, '0771234551');
    expect(r.durationSec, 75);
    expect(r.startTime, DateTime(2026, 12, 8, 10));
    expect(
      r.deleteSourceAfterImport,
      isTrue,
      reason: 'the plaintext copy is removed after encrypting',
    );
    await sub.cancel();
  });

  test('nothing is collected while nobody listens', () async {
    final platform = AndroidNativePlatform(methods: channel);
    await platform.collect();
    await Future<void>.delayed(Duration.zero); // stream events arrive one tick later
    expect(collectCalls, 0);
  });

  test('a native error does not break later collections', () async {
    var fail = true;
    messenger.setMockMethodCallHandler(channel, (call) async {
      if (fail) throw PlatformException(code: 'X');
      return [
        {
          'path': '/x.mp3',
          'mimeType': 'audio/mpeg',
          'direction': 'outgoing',
          'startMs': 0,
          'durationSec': 3,
          'number': null,
        },
      ];
    });
    final platform = AndroidNativePlatform(methods: channel);
    final got = <CapturedRecording>[];
    final sub = platform.recordings.listen(got.add);
    await platform.collect();
    await Future<void>.delayed(Duration.zero); // stream events arrive one tick later
    expect(got, isEmpty);
    fail = false;
    await platform.collect();
    await Future<void>.delayed(Duration.zero); // stream events arrive one tick later
    expect(got.single.direction, CallDirection.outgoing);
    expect(got.single.phoneNumber, isNull);
    await sub.cancel();
  });
}
