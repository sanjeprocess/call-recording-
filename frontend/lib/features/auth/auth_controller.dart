import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../app/services.dart';
import '../../core/api/api_exception.dart';
import '../../core/api/session.dart';
import '../../core/constants.dart';

/// CONTROLLER state for sign-in.
sealed class AuthState {
  const AuthState();
}

class AuthRestoring extends AuthState {
  const AuthRestoring();
}

class SignedOut extends AuthState {
  const SignedOut({this.error, this.busy = false});
  final String? error;
  final bool busy;
}

/// New phone: the server returned DEVICE_PENDING_APPROVAL and issued no tokens.
class AwaitingApproval extends AuthState {
  const AwaitingApproval({
    required this.email,
    this.checking = false,
    this.lastChecked,
    this.cooldownUntil,
    this.error,
  });
  final String email;
  final bool checking;
  final DateTime? lastChecked;
  final DateTime? cooldownUntil;
  final String? error;
}

class SignedIn extends AuthState {
  const SignedIn(this.displayName);
  final String displayName;
}

/// Sign-in, device approval wait, sign-out and remote wipe.
///
/// While the approval screen is open, the password is held in memory only (this
/// object), never written to disk. Closing the app drops it; the user signs in again.
class AuthController extends Notifier<AuthState> {
  String? _pendingPassword;
  Timer? _retryTimer;
  StreamSubscription<SessionEvent>? _sessionEvents;

  AppServices get _s => ref.read(servicesProvider);

  @override
  AuthState build() {
    _sessionEvents = _s.session.events.listen(_onSessionEvent);
    ref.onDispose(() {
      _retryTimer?.cancel();
      _sessionEvents?.cancel();
    });
    unawaited(_restore());
    return const AuthRestoring();
  }

  Future<void> _restore() async {
    final ok = await _s.restoreSession();
    if (!ref.mounted) return;
    if (ok) {
      _enterSignedIn(await _s.vault.read(_nameKey) ?? '');
    } else {
      state = const SignedOut();
    }
  }

  static const _nameKey = 'display_name';

  void _enterSignedIn(String name) {
    _clearPending();
    state = SignedIn(name);
    _s.sync.enabled = true;
    _s.startBackground();
    unawaited(_s.sync.runOnce());
  }

  void _clearPending() {
    _pendingPassword = null;
    _retryTimer?.cancel();
    _retryTimer = null;
  }

  Future<void> login(String email, String password) async {
    final cleanEmail = email.trim().toLowerCase();
    if (cleanEmail.isEmpty || password.isEmpty) {
      state = const SignedOut(error: 'Enter your email and password');
      return;
    }
    state = const SignedOut(busy: true);
    await _attempt(cleanEmail, password, fromApproval: false);
  }

  Future<void> _attempt(String email, String password, {required bool fromApproval}) async {
    try {
      final r = await _s.authApi.login(
        email: email,
        password: password,
        deviceId: _s.deviceId,
        deviceModel: _s.deviceModel,
      );
      await _s.session.save(r.tokens);
      await _s.vault.write(_nameKey, r.displayName);
      if (!ref.mounted) return;
      _enterSignedIn(r.displayName);
    } on ApiException catch (e) {
      if (!ref.mounted) return;
      if (e.code == 'DEVICE_PENDING_APPROVAL') {
        _pendingPassword = password;
        _retryTimer ??= Timer.periodic(kApprovalRetryInterval, (_) => unawaited(_retry()));
        final prev = state;
        state = AwaitingApproval(
          email: email,
          lastChecked: DateTime.now(),
          cooldownUntil: prev is AwaitingApproval ? prev.cooldownUntil : null,
        );
        return;
      }
      if (e.code == 'DEVICE_REVOKED') {
        await _s.wipe();
        if (!ref.mounted) return;
        _clearPending();
        state = const SignedOut(
          error: 'This phone was removed by an administrator. Its recordings were erased.',
        );
        return;
      }
      final message = switch (e) {
        _ when e.isNetwork => 'Cannot reach the server. Check your connection.',
        _ when e.status == 429 => 'Too many attempts. Wait a minute and try again.',
        _ when e.status == 401 => 'Email or password is incorrect.',
        _ => 'Sign-in failed (${e.status ?? 'network'}).',
      };
      if (fromApproval && e.isNetwork) {
        final prev = state;
        if (prev is AwaitingApproval) {
          state = AwaitingApproval(
            email: prev.email,
            lastChecked: DateTime.now(),
            cooldownUntil: prev.cooldownUntil,
            error: message,
          );
        }
        return;
      }
      _clearPending();
      state = SignedOut(error: message);
    }
  }

  Future<void> _retry() async {
    final s = state;
    final pw = _pendingPassword;
    if (s is! AwaitingApproval || pw == null || s.checking) return;
    state = AwaitingApproval(
      email: s.email,
      checking: true,
      lastChecked: s.lastChecked,
      cooldownUntil: s.cooldownUntil,
    );
    await _attempt(s.email, pw, fromApproval: true);
  }

  /// "Check again" button; disabled for a few seconds after each tap.
  Future<void> checkAgain() async {
    final s = state;
    if (s is! AwaitingApproval) return;
    final now = DateTime.now();
    if (s.cooldownUntil != null && now.isBefore(s.cooldownUntil!)) return;
    state = AwaitingApproval(
      email: s.email,
      lastChecked: s.lastChecked,
      cooldownUntil: now.add(kCheckAgainCooldown),
    );
    await _retry();
  }

  void cancelApproval() {
    _clearPending();
    state = const SignedOut();
  }

  Future<void> logout() async {
    _s.sync.enabled = false;
    try {
      await _s.authApi.logout();
    } on ApiException {
      // Signing out locally is what matters; the server session expires anyway.
    }
    await _s.session.clear();
    if (!ref.mounted) return;
    state = const SignedOut();
  }

  Future<void> _onSessionEvent(SessionEvent e) async {
    if (e == SessionEvent.revoked) {
      await _s.wipe();
      if (!ref.mounted) return;
      state = const SignedOut(
        error: 'This phone was removed by an administrator. Its recordings were erased.',
      );
    } else if (state is SignedIn) {
      _s.sync.enabled = false;
      state = const SignedOut(error: 'Your session expired. Please sign in again.');
    }
  }
}

final authControllerProvider = NotifierProvider<AuthController, AuthState>(AuthController.new);
