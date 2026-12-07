import 'dart:async';

import '../storage/vault.dart';

class TokenPair {
  const TokenPair(this.accessToken, this.refreshToken);
  final String accessToken;
  final String refreshToken;

  static TokenPair fromJson(Map<String, dynamic> j) =>
      TokenPair(j['accessToken'] as String, j['refreshToken'] as String);
}

enum SessionEvent { lost, revoked }

/// Tokens: the access token lives in memory only; the rotating refresh token in the vault.
class Session {
  Session(this._vault);

  final Vault _vault;
  String? accessToken;
  final StreamController<SessionEvent> _events = StreamController.broadcast();

  /// `lost`: log in again. `revoked`: wipe everything, then log in again.
  Stream<SessionEvent> get events => _events.stream;

  Future<String?> refreshToken() => _vault.read(VaultKeys.refreshToken);

  Future<void> save(TokenPair p) async {
    accessToken = p.accessToken;
    await _vault.write(VaultKeys.refreshToken, p.refreshToken);
  }

  Future<void> clear() async {
    accessToken = null;
    await _vault.delete(VaultKeys.refreshToken);
  }

  void emit(SessionEvent e) => _events.add(e);
}
