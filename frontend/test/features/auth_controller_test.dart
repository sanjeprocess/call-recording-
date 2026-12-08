import 'dart:io';

import 'package:call_sync_app/app/services.dart';
import 'package:call_sync_app/core/api/session.dart';
import 'package:call_sync_app/core/storage/vault.dart';
import 'package:call_sync_app/features/auth/auth_controller.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../helpers.dart';

void main() {
  late Directory dir;
  late FakeAuthApi api;
  late MemoryVault vault;
  late AppServices s;
  late ProviderContainer c;

  Future<void> settle() async {
    for (var i = 0; i < 5; i++) {
      await Future<void>.delayed(Duration.zero);
    }
  }

  setUp(() async {
    dir = await tempDir();
    api = FakeAuthApi();
    vault = MemoryVault();
    s = await testServices(dir.path, auth: api, vault: vault);
    c = ProviderContainer(overrides: [servicesProvider.overrideWithValue(s)]);
    c.read(authControllerProvider);
    await settle();
  });
  tearDown(() async {
    c.dispose();
    await s.dispose();
    await dir.delete(recursive: true);
  });

  AuthController ctrl() => c.read(authControllerProvider.notifier);
  AuthState state() => c.read(authControllerProvider);

  test('starts signed out when no session is stored', () {
    expect(state(), isA<SignedOut>());
  });

  test('signs in, stores only the refresh token, and starts syncing', () async {
    await ctrl().login(' Agent@Example.com ', 'pw-123456789');
    expect(state(), isA<SignedIn>());
    expect((state() as SignedIn).displayName, 'Agent A');
    expect(vault.values[VaultKeys.refreshToken], 'refresh-1');
    expect(vault.values.values, isNot(contains('pw-123456789')));
    expect(s.session.accessToken, 'access-1');
    expect(s.sync.enabled, isTrue);
  });

  test('new phone: awaiting approval keeps the password in memory only, then signs in', () async {
    api.next = 'pending';
    await ctrl().login('agent@example.com', 'secret-pass-1');
    expect(state(), isA<AwaitingApproval>());
    expect(vault.values.values, isNot(contains('secret-pass-1')));

    // "Check again" while still pending: stays on the approval screen.
    await ctrl().checkAgain();
    expect(state(), isA<AwaitingApproval>());
    expect(api.logins, 2);
    // A second tap inside the cooldown does nothing.
    await ctrl().checkAgain();
    expect(api.logins, 2);

    // The admin approves; the next check signs in with the same device id.
    api.next = 'ok';
    final s1 = state() as AwaitingApproval;
    c.read(authControllerProvider.notifier).state = AwaitingApproval(email: s1.email);
    await ctrl().checkAgain();
    expect(state(), isA<SignedIn>());
    expect(api.deviceIds.toSet(), hasLength(1));
  });

  test('cancel on the approval screen forgets the password', () async {
    api.next = 'pending';
    await ctrl().login('agent@example.com', 'pw');
    ctrl().cancelApproval();
    expect(state(), isA<SignedOut>());
    api.next = 'ok';
    await ctrl().checkAgain(); // nothing to retry with
    expect(state(), isA<SignedOut>());
  });

  test('wrong password and no network give friendly messages', () async {
    api.next = 'wrong';
    await ctrl().login('a@b.com', 'x');
    expect((state() as SignedOut).error, 'Email or password is incorrect.');
    api.next = 'network';
    await ctrl().login('a@b.com', 'x');
    expect((state() as SignedOut).error, contains('Cannot reach the server'));
  });

  test('a revoked phone is wiped and gets a new device id', () async {
    final before = s.deviceId;
    api.next = 'revoked';
    await ctrl().login('a@b.com', 'x');
    expect((state() as SignedOut).error, contains('removed by an administrator'));
    expect(s.deviceId, isNot(before));
  });

  test('a revoked-session event while signed in wipes and signs out', () async {
    await ctrl().login('a@b.com', 'x');
    s.session.emit(SessionEvent.revoked);
    // The wipe is async (database + files); wait for the state change.
    for (var i = 0; i < 200 && state() is! SignedOut; i++) {
      await Future<void>.delayed(const Duration(milliseconds: 10));
    }
    expect(state(), isA<SignedOut>());
    expect(vault.values[VaultKeys.refreshToken], isNull);
  });

  test('restores a stored session on start', () async {
    await ctrl().login('a@b.com', 'x');
    final c2 = ProviderContainer(overrides: [servicesProvider.overrideWithValue(s)]);
    c2.read(authControllerProvider);
    await settle();
    expect(c2.read(authControllerProvider), isA<SignedIn>());
    c2.dispose();
  });
}
