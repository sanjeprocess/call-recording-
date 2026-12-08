import 'dart:io';

import 'package:call_sync_app/app/app.dart';
import 'package:call_sync_app/app/services.dart';
import 'package:call_sync_app/core/storage/vault.dart';
import 'package:call_sync_app/dev/phone_frame.dart';
import 'package:call_sync_app/features/auth/login_view.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import '../helpers.dart';

/// The laptop "phone view": the app must lay out exactly as on a 390 x 844 phone, even
/// though the Windows window is a different size, and taps must still land correctly.
void main() {
  late Directory dir;
  late MemoryVault vault;
  late AppServices s;

  setUp(() async {
    dir = await tempDir();
    vault = MemoryVault();
    s = await testServices(dir.path, vault: vault);
  });
  tearDown(() async {
    await s.dispose();
    await dir.delete(recursive: true);
  });

  Future<void> pumpOnLaptop(WidgetTester t) async {
    // A laptop window (logical px), smaller than the phone: the frame scales down.
    t.view.physicalSize = const Size(416, 800);
    t.view.devicePixelRatio = 1.0;
    addTearDown(t.view.reset);
    await t.pumpWidget(
      ProviderScope(
        overrides: [
          servicesProvider.overrideWithValue(s),
          appWrapperProvider.overrideWithValue((child) => PhoneFrame(child: child)),
        ],
        child: const CallSyncApp(),
      ),
    );
    await t.pump();
    await t.pump(const Duration(milliseconds: 300));
  }

  testWidgets('screens see a real phone size and safe areas', (t) async {
    await pumpOnLaptop(t);
    expect(find.byKey(const Key('phoneFrame')), findsOneWidget);
    final mq = MediaQuery.of(t.element(find.byType(LoginView)));
    expect(mq.size, PhoneFrame.screen);
    expect(mq.padding.top, PhoneFrame.statusBar);
    expect(mq.padding.bottom, PhoneFrame.homeBar);
    expect(find.byIcon(Icons.battery_full), findsOneWidget);
    expect(t.takeException(), isNull); // no overflow at phone size
    await t.pumpWidget(const SizedBox());
  });

  testWidgets('dialer and live call work inside the scaled phone', (t) async {
    await vault.write(VaultKeys.refreshToken, 'stored-refresh');
    await pumpOnLaptop(t);
    await t.tap(find.byKey(const Key('tabDialer')));
    await t.pump(const Duration(milliseconds: 300));
    for (final d in '0771234551'.split('')) {
      await t.tap(find.byKey(Key('key_$d')));
    }
    await t.pump();
    expect(find.text('0771234551'), findsOneWidget);
    await t.tap(find.byKey(const Key('callButton')));
    await t.pump();
    await t.pump(const Duration(seconds: 1));
    expect(find.text('REC'), findsOneWidget);
    expect(t.takeException(), isNull);
    await t.tap(find.byKey(const Key('endCall')));
    await t.pump();
    await t.pump(const Duration(milliseconds: 300));
    expect(find.text('Recorded calls'), findsOneWidget);
    await t.pumpWidget(const SizedBox());
    await t.runAsync(s.stopBackground);
  });
}
