import 'dart:async';
import 'dart:io';

import 'package:call_sync_app/app/app.dart';
import 'package:call_sync_app/app/services.dart';
import 'package:call_sync_app/core/storage/vault.dart';
import 'package:call_sync_app/features/dialer/waveform.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import '../helpers.dart';

void main() {
  late Directory dir;
  late FakeAuthApi api;
  late MemoryVault vault;
  late AppServices s;

  setUp(() async {
    dir = await tempDir();
    api = FakeAuthApi();
    vault = MemoryVault();
    s = await testServices(dir.path, auth: api, vault: vault);
  });
  tearDown(() async {
    await s.dispose();
    await dir.delete(recursive: true);
  });

  /// Unmount and stop background timers before the test ends (fake time).
  Future<void> stop(WidgetTester t) async {
    await t.pumpWidget(const SizedBox());
    await t.runAsync(s.stopBackground);
  }

  Future<void> pumpApp(WidgetTester t) async {
    t.view.physicalSize = const Size(1080, 2200);
    t.view.devicePixelRatio = 2.5;
    addTearDown(t.view.reset);
    await t.pumpWidget(
      ProviderScope(overrides: [servicesProvider.overrideWithValue(s)], child: const CallSyncApp()),
    );
    await t.pump();
    await t.pump(const Duration(milliseconds: 100));
  }

  testWidgets('login validates input, then shows the approval screen for a new phone', (t) async {
    await pumpApp(t);
    expect(find.text('Sign in with your work account'), findsOneWidget);
    // Signed out: the phone is told to ignore calls.
    expect(testPlatformOf(s).signedIn, isFalse);

    await t.tap(find.byKey(const Key('signIn')));
    await t.pump();
    expect(find.text('Enter your email'), findsOneWidget);
    expect(find.text('Enter your password'), findsOneWidget);

    api.next = 'pending';
    await t.enterText(find.byKey(const Key('email')), 'agent@example.com');
    await t.enterText(find.byKey(const Key('password')), 'pw-1234567890');
    await t.tap(find.byKey(const Key('signIn')));
    await t.pump();
    await t.pump(const Duration(milliseconds: 300));
    expect(find.text('Awaiting approval'), findsOneWidget);
    expect(find.byKey(const Key('checkAgain')), findsOneWidget);

    api.next = 'ok';
    await t.tap(find.byKey(const Key('checkAgain')));
    await t.pump();
    await t.pump(const Duration(milliseconds: 300));
    expect(find.text('Recorded calls'), findsOneWidget);
    expect(find.text('No recorded calls yet'), findsOneWidget);
    expect(testPlatformOf(s).signedIn, isTrue);

    // Sign out: calls are ignored again.
    await t.tap(find.byKey(const Key('tabSettings')));
    await t.pump();
    await t.tap(find.text('Sign out'));
    await t.pump();
    await t.pump(const Duration(milliseconds: 300));
    expect(find.text('Sign in with your work account'), findsOneWidget);
    expect(testPlatformOf(s).signedIn, isFalse);
    await stop(t);
  });

  testWidgets('wrong password shows a clear error', (t) async {
    await pumpApp(t);
    api.next = 'wrong';
    await t.enterText(find.byKey(const Key('email')), 'agent@example.com');
    await t.enterText(find.byKey(const Key('password')), 'nope');
    await t.tap(find.byKey(const Key('signIn')));
    await t.pump();
    await t.pump(const Duration(milliseconds: 300));
    expect(find.text('Email or password is incorrect.'), findsOneWidget);
  });

  testWidgets('dial a number -> live call screen with REC and waveform -> end', (t) async {
    await vault.write(VaultKeys.refreshToken, 'stored-refresh');
    await pumpApp(t);
    await t.pump(const Duration(milliseconds: 300));
    expect(find.text('Recorded calls'), findsOneWidget);

    await t.tap(find.byKey(const Key('tabDialer')));
    await t.pump(const Duration(milliseconds: 300));
    final call = find.byKey(const Key('callButton'));
    expect(t.widget<FilledButton>(call).onPressed, isNull, reason: 'no number yet');
    for (final d in '0771234551'.split('')) {
      await t.tap(find.byKey(Key('key_$d')));
    }
    await t.pump();
    expect(find.text('0771234551'), findsOneWidget);
    expect(t.widget<FilledButton>(call).onPressed, isNotNull);

    await t.tap(call);
    await t.pump();
    await t.pump(const Duration(milliseconds: 100));
    expect(find.text('Connecting…'), findsOneWidget);
    expect(find.text('Agency call'), findsOneWidget);

    await t.pump(const Duration(seconds: 2)); // ringing -> active
    expect(find.text('REC'), findsOneWidget);
    expect(find.text('This call is being recorded'), findsOneWidget);
    expect(t.widget<RecordingWaveform>(find.byType(RecordingWaveform)).active, isTrue);

    await t.tap(find.byKey(const Key('endCall')));
    await t.pump();
    await t.pump(const Duration(milliseconds: 300));
    expect(find.text('REC'), findsNothing);
    // Back on the Calls tab, where the new recording appears.
    expect(find.text('Recorded calls'), findsOneWidget);
    // The dialer starts empty for the next call (no leftover digits).
    await t.tap(find.byKey(const Key('tabDialer')));
    await t.pump(const Duration(milliseconds: 300));
    expect(find.text('Enter number'), findsOneWidget);
    await stop(t);
  });

  testWidgets('an incoming call opens the call screen; it records only after Record', (t) async {
    await vault.write(VaultKeys.refreshToken, 'stored-refresh');
    await pumpApp(t);
    await t.pump(const Duration(milliseconds: 300));
    final platform = testPlatformOf(s);
    platform.simulateIncoming('0112345678');
    await t.pump();
    await t.pump(const Duration(milliseconds: 100));
    expect(find.text('Customer call'), findsOneWidget);
    expect(find.text('Ringing…'), findsOneWidget);
    // Not recording yet: the Record button is offered.
    expect(find.byKey(const Key('recordButton')), findsOneWidget);
    expect(find.text('Not recording. Tap Record to record this call.'), findsOneWidget);
    await t.pump(const Duration(seconds: 3)); // answered
    expect(find.text('REC'), findsNothing);
    expect(t.widget<RecordingWaveform>(find.byType(RecordingWaveform)).active, isFalse);

    await t.tap(find.byKey(const Key('recordButton')));
    await t.pump();
    expect(find.text('REC'), findsOneWidget);
    expect(find.text('This call is being recorded'), findsOneWidget);
    expect(find.byKey(const Key('recordButton')), findsNothing);
    expect(t.widget<RecordingWaveform>(find.byType(RecordingWaveform)).active, isTrue);
    // Ends the call at once; writing the recording (real file IO) is not awaited here.
    unawaited(platform.endCall());
    await t.pump();
    await t.pump(const Duration(milliseconds: 300));
    expect(find.text('Recorded calls'), findsOneWidget);
    await stop(t);
  });
}
