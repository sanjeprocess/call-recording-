import 'dart:io';
import 'dart:typed_data';

import 'package:call_sync_app/app/app.dart';
import 'package:call_sync_app/app/services.dart';
import 'package:call_sync_app/core/api/backend_api.dart';
import 'package:call_sync_app/core/platform/native_platform.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import '../helpers.dart';

void main() {
  late Directory dir;
  late FakeMyRecordingsApi mine;
  const id = '0b6c2d0e-6a59-4c1a-9a43-2f1d8c1f7a10';

  setUp(() async {
    dir = await tempDir();
    mine = FakeMyRecordingsApi();
    FakePlayback.created.clear();
  });
  tearDown(() => dir.delete(recursive: true));

  Future<AppServices> signedIn(WidgetTester t) async {
    final s = await t.runAsync(() => testServices(dir.path, mine: mine));
    t.view.physicalSize = const Size(1080, 2400);
    t.view.devicePixelRatio = 2.5;
    addTearDown(t.view.reset);
    await t.pumpWidget(
      ProviderScope(
        overrides: [servicesProvider.overrideWithValue(s!)],
        child: const CallSyncApp(),
      ),
    );
    await t.pump();
    await t.pump(const Duration(milliseconds: 300));
    await t.enterText(find.byKey(const Key('email')), 'agent@example.com');
    await t.enterText(find.byKey(const Key('password')), 'pw-1234567890');
    await t.tap(find.byKey(const Key('signIn')));
    await t.pump();
    await t.pump(const Duration(milliseconds: 500));
    return s;
  }

  Future<void> finish(WidgetTester t, AppServices s) async {
    await t.pumpWidget(const SizedBox());
    await t.runAsync(s.dispose);
  }

  testWidgets('shows my recordings from the server and plays one', (t) async {
    final audio = Uint8List.fromList(List.generate(500, (i) => i % 256));
    mine.items.add(
      ServerRecording(
        id: id,
        direction: CallDirection.incoming,
        phoneMasked: '07******51',
        startTime: DateTime(2026, 12, 1, 10, 30),
        durationSec: 75,
        mimeType: 'audio/mp4',
        fileSize: audio.length,
      ),
    );
    mine.audioById[id] = audio;

    final s = await signedIn(t);
    expect(find.byKey(const Key('srv_$id')), findsOneWidget);
    expect(find.text('07******51'), findsOneWidget);
    expect(find.textContaining('Customer call'), findsOneWidget);
    expect(mine.audioCalls, 0, reason: 'audio is fetched only when Play is pressed');

    await t.tap(find.byKey(const Key('srv_$id')));
    await t.pump();
    await t.pump(const Duration(milliseconds: 400));
    await t.tap(find.byKey(const Key('playRecording')));
    await t.pump();
    await t.pump(const Duration(milliseconds: 100));

    expect(mine.audioCalls, 1);
    final player = FakePlayback.created.single;
    expect(player.played, audio);
    expect(player.mimeType, 'audio/mp4');
    expect(find.byIcon(Icons.pause_rounded), findsOneWidget);
    expect(find.text('0:00 / 0:42'), findsOneWidget);

    // Closing the sheet releases the audio from memory.
    await t.tapAt(const Offset(10, 10));
    await t.pump();
    await t.pump(const Duration(milliseconds: 400));
    expect(player.disposed, isTrue);
    await finish(t, s);
  });

  testWidgets('an expired recording says so', (t) async {
    mine.items.add(
      const ServerRecording(
        id: id,
        direction: CallDirection.outgoing,
        phoneMasked: '07******51',
        durationSec: 5,
        mimeType: 'audio/mp4',
        fileSize: 10,
      ),
    );
    final s = await signedIn(t);
    expect(find.textContaining('Agency call'), findsOneWidget);
    await t.tap(find.byKey(const Key('srv_$id')));
    await t.pump();
    await t.pump(const Duration(milliseconds: 400));
    await t.tap(find.byKey(const Key('playRecording')));
    await t.pump();
    await t.pump(const Duration(milliseconds: 100));
    expect(find.textContaining('Could not load the recording'), findsOneWidget);
    expect(FakePlayback.created, isEmpty);
    await finish(t, s);
  });
}
