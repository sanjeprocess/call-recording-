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

  test('phone recordings can be listed and added by hand', () async {
    final saved = DateTime(2026, 12, 9, 11, 30);
    messenger.setMockMethodCallHandler(channel, (call) async {
      switch (call.method) {
        case 'phoneRecordings':
          return [
            {
              'id': 42,
              'addedMs': saved.millisecondsSinceEpoch,
              'durationSec': 61,
              'number': '0771234551',
            },
          ];
        case 'importPhoneRecording':
          expect(call.arguments, {'id': 42});
          return {
            'path': '/data/user/0/app/cache/capture/b.aac',
            'mimeType': 'audio/aac',
            'direction': 'outgoing',
            'startMs': saved.millisecondsSinceEpoch,
            'durationSec': 61,
            'number': '0771234551',
          };
      }
      return null;
    });
    final platform = AndroidNativePlatform(methods: channel);
    final got = <CapturedRecording>[];
    final sub = platform.recordings.listen(got.add);

    final list = await platform.phoneRecordings();
    expect(list.single.id, 42);
    expect(list.single.savedAt, saved);
    expect(list.single.durationSec, 61);
    expect(list.single.phoneNumber, '0771234551');

    expect(await platform.importPhoneRecording(42), isTrue);
    await Future<void>.delayed(Duration.zero); // stream events arrive one tick later
    expect(got.single.mimeType, 'audio/aac');
    expect(got.single.direction, CallDirection.outgoing);
    expect(got.single.deleteSourceAfterImport, isTrue);
    await sub.cancel();
  });

  test('a recording that is gone is reported, not imported', () async {
    messenger.setMockMethodCallHandler(channel, (call) async => null);
    final platform = AndroidNativePlatform(methods: channel);
    expect(await platform.importPhoneRecording(7), isFalse);
    expect(await platform.recordingCheck(), isNull);
  });

  test('the recording check maps permissions and events', () async {
    messenger.setMockMethodCallHandler(channel, (call) async {
      return {
        'phoneState': true,
        'callLog': false,
        'audioFiles': true,
        'overlay': false,
        'battery': false,
        'notifications': false,
        'recorderFiles': 4,
        'waiting': 1,
        'events': ['09/12 11:30:00  call RINGING', '09/12 11:31:00  Record pressed'],
      };
    });
    final c = (await AndroidNativePlatform(methods: channel).recordingCheck())!;
    expect(c.phoneState, isTrue);
    expect(c.callLog, isFalse);
    expect(c.overlay, isFalse);
    expect(c.battery, isFalse);
    expect(c.notifications, isFalse);
    expect(c.recorderFiles, 4);
    expect(c.waiting, 1);
    expect(c.events, hasLength(2));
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
