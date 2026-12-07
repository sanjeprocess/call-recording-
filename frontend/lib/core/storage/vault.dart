import 'dart:convert';
import 'dart:math';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';

/// Small secrets: refresh token, device id, database key, file key.
/// Android: Keystore-backed. Windows: DPAPI. Never logged.
abstract interface class Vault {
  Future<String?> read(String key);
  Future<void> write(String key, String value);
  Future<void> delete(String key);
  Future<void> deleteAll();
}

class VaultKeys {
  static const refreshToken = 'refresh_token';
  static const deviceId = 'device_id';
  static const dbKey = 'db_key';
  static const fileKey = 'file_key';
}

class SecureVault implements Vault {
  const SecureVault();
  static const _s = FlutterSecureStorage();

  @override
  Future<String?> read(String key) => _s.read(key: key);
  @override
  Future<void> write(String key, String value) => _s.write(key: key, value: value);
  @override
  Future<void> delete(String key) => _s.delete(key: key);
  @override
  Future<void> deleteAll() => _s.deleteAll();
}

/// For tests.
class MemoryVault implements Vault {
  final Map<String, String> values = {};
  @override
  Future<String?> read(String key) async => values[key];
  @override
  Future<void> write(String key, String value) async => values[key] = value;
  @override
  Future<void> delete(String key) async => values.remove(key);
  @override
  Future<void> deleteAll() async => values.clear();
}

/// Read a random secret of [length] bytes, creating it on first use.
Future<List<int>> secretBytes(Vault vault, String name, {int length = 32}) async {
  final existing = await vault.read(name);
  if (existing != null) return base64Decode(existing);
  final rng = Random.secure();
  final bytes = List<int>.generate(length, (_) => rng.nextInt(256));
  await vault.write(name, base64Encode(bytes));
  return bytes;
}
