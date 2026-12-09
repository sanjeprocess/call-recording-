import 'dart:io';
import 'dart:typed_data';

import 'package:call_sync_app/app/app.dart';
import 'package:call_sync_app/app/services.dart';
import 'package:call_sync_app/core/platform/native_platform.dart';
import 'package:call_sync_app/core/storage/vault.dart';
import 'package:call_sync_app/dev/desktop_test_platform.dart';
import 'package:call_sync_app/features/auth/auth_controller.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import '../helpers.dart';

/// A phone whose permissions start denied (like a fresh Android install).
class _DeniedPhone extends DesktopTestPlatform {
  _DeniedPhone(String dir) : super(tempDir: '$dir/sim', loadSample: () async => Uint8List(1));
  PermissionState state = PermissionState.denied;
  int requests = 0;

  @override
  Future<PermissionState> permissions() async => state;

  @override
  Future<PermissionState> requestPermissions() async {
    requests++;
    return state = PermissionState.granted;
  }
}

void main() {
  late Directory dir;
  late FakeAuthApi api;
  late FakeProfileApi profile;
  late MemoryVault vault;

  setUp(() async {
    dir = await tempDir();
    api = FakeAuthApi();
    profile = FakeProfileApi();
    vault = MemoryVault();
  });
  tearDown(() => dir.delete(recursive: true));

  group('controller', () {
    late AppServices s;
    late ProviderContainer c;
    setUp(() async {
      s = await testServices(dir.path, auth: api, profile: profile, vault: vault);
      c = ProviderContainer(overrides: [servicesProvider.overrideWithValue(s)]);
      c.read(authControllerProvider);
      await Future<void>.delayed(Duration.zero);
    });
    tearDown(() async {
      c.dispose();
      await s.dispose();
    });

    test('sign-up creates the account, uploads the photo and signs in', () async {
      final photo = Uint8List.fromList([1, 2, 3]);
      final err = await c
          .read(authControllerProvider.notifier)
          .signup(
            name: 'Nimal',
            email: ' Nimal@Example.com ',
            password: 'a-long-password',
            phoneNumbers: ['0771234551', '0719998887'],
            avatarPng: photo,
          );
      expect(err, isNull);
      expect(c.read(authControllerProvider), isA<SignedIn>());
      expect(api.signups['nimal@example.com'], ['0771234551', '0719998887']);
      expect(profile.avatarPng, photo);
      expect(vault.values.values, isNot(contains('a-long-password')));
    });

    test('a taken email gives a clear message', () async {
      api.signups['taken@example.com'] = ['0771234551'];
      final err = await c
          .read(authControllerProvider.notifier)
          .signup(
            name: 'X',
            email: 'taken@example.com',
            password: 'a-long-password',
            phoneNumbers: ['0771234551'],
          );
      expect(err, contains('already exists'));
      expect(c.read(authControllerProvider), isA<SignedOut>());
    });

    test('with approval on, the photo is uploaded once the phone is approved', () async {
      api.next = 'pending';
      final photo = Uint8List.fromList([9, 9]);
      await c
          .read(authControllerProvider.notifier)
          .signup(
            name: 'Y',
            email: 'y@example.com',
            password: 'a-long-password',
            phoneNumbers: ['0771234551'],
            avatarPng: photo,
          );
      expect(c.read(authControllerProvider), isA<AwaitingApproval>());
      expect(profile.avatarPng, isNull);
      api.next = 'ok';
      await c.read(authControllerProvider.notifier).checkAgain();
      expect(c.read(authControllerProvider), isA<SignedIn>());
      expect(profile.avatarPng, photo);
    });
  });

  group('screens', () {
    Future<AppServices> pump(WidgetTester t, {NativePlatform? platform}) async {
      final s = await t.runAsync(
        () => testServices(
          dir.path,
          auth: api,
          profile: profile,
          vault: vault,
          platform: platform as DesktopTestPlatform?,
        ),
      );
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
      return s;
    }

    Future<void> finish(WidgetTester t, AppServices s) async {
      await t.pumpWidget(const SizedBox());
      await t.runAsync(s.dispose);
    }

    testWidgets('create an account with two phone numbers', (t) async {
      final s = await pump(t);
      await t.ensureVisible(find.byKey(const Key('goSignUp')));
      await t.pump();
      await t.tap(find.byKey(const Key('goSignUp')));
      await t.pump();
      await t.pump(const Duration(milliseconds: 400));
      expect(find.text('Create account'), findsWidgets);

      await t.tap(find.byKey(const Key('createAccount')));
      await t.pump();
      expect(find.text('Enter your name'), findsOneWidget);
      expect(find.text('Enter a valid phone number'), findsOneWidget);

      await t.enterText(find.byKey(const Key('signupName')), 'Nimal Perera');
      await t.enterText(find.byKey(const Key('signupEmail')), 'nimal@example.com');
      await t.enterText(find.byKey(const Key('signupPassword')), 'a-long-password');
      await t.enterText(find.byKey(const Key('signupConfirm')), 'a-long-password');
      await t.enterText(find.byKey(const Key('signupPhone0')), '077 123 4551');
      await t.ensureVisible(find.byKey(const Key('addPhone')));
      await t.tap(find.byKey(const Key('addPhone')));
      await t.pump();
      await t.enterText(find.byKey(const Key('signupPhone1')), '+94719998887');
      await t.ensureVisible(find.byKey(const Key('createAccount')));
      await t.tap(find.byKey(const Key('createAccount')));
      await t.pump();
      await t.pump(const Duration(milliseconds: 500));

      expect(api.signups['nimal@example.com'], ['0771234551', '+94719998887']);
      expect(find.text('Recorded calls'), findsOneWidget);
      await finish(t, s);
    });

    testWidgets('first sign-in asks for phone permissions once', (t) async {
      final phone = _DeniedPhone(dir.path);
      final s = await pump(t, platform: phone);
      await t.enterText(find.byKey(const Key('email')), 'agent@example.com');
      await t.enterText(find.byKey(const Key('password')), 'pw-1234567890');
      await t.tap(find.byKey(const Key('signIn')));
      await t.pump();
      await t.pump(const Duration(milliseconds: 500));
      expect(find.text('Allow phone access'), findsOneWidget);
      expect(find.text('Customer calls'), findsOneWidget);

      await t.tap(find.byKey(const Key('allowPermissions')));
      await t.pump();
      await t.pump(const Duration(milliseconds: 500));
      expect(phone.requests, 1);
      expect(find.text('Recorded calls'), findsOneWidget);
      expect(vault.values['permissions_asked_v3'], isNotNull);
      await finish(t, s);
    });
  });
}
